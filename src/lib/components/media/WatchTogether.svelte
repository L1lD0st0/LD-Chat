<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import Icon from '$lib/components/ui/Icon.svelte';
  import { mediaStore } from '\$lib/stores/media';
  import { authStore } from '\$lib/stores/auth';
  import { get } from 'svelte/store';
  import { toastStore } from '$lib/stores/notifications';
  import { copyText } from '$lib/utils/clipboard';

  interface Props { onclose?: () => void }
  let { onclose }: Props = $props();

  interface WatchMedia { streamUrl: string; audioUrl?: string | null; title: string; isLive: boolean; duration?: number; webpageUrl: string }
  interface WatchSync {
    type: 'WATCH_START' | 'WATCH_PLAY' | 'WATCH_PAUSE' | 'WATCH_SEEK' | 'WATCH_RATE' | 'WATCH_STOP' | 'WATCH_SYNC_STATE' | 'yt_sync';
    sessionId?: string;
    url?: string;
    title?: string;
    isPlaying?: boolean;
    playing?: boolean;
    positionSec?: number;
    currentTime?: number;
    playbackRate?: number;
    updatedAtMs?: number;
    sentAt?: number;
    hostUserId?: string;
    videoId?: string;
  }

  const media = $derived($mediaStore);
  const inCall = $derived(media.isInCall);

  let urlInput = $state('');
  let sourceUrl = $state('');
  let streamUrl = $state('');
  let title = $state('');
  let isLive = $state(false);
  let loading = $state(false);
  let error = $state('');
  let videoEl = $state<HTMLVideoElement | null>(null);
  let audioEl: HTMLAudioElement | null = null;
  let dualAudioUrl: string | null = null;
  let youtubeId = $state<string | null>(null);
  let playerModeYoutube = $state(false);
  let ytFrame = $state<HTMLIFrameElement | null>(null);
  let ytPlaying = $state(false);
  let ytTime = $state(0);
  let ytReady = false;
  let pendingYtSync: WatchSync | null = null;
  const YT_RE = /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/;
  let volume = $state(Number(localStorage.getItem('ldchat_watch_volume') ?? '0.8'));
  let rate = $state(1);
  let synced = $state(false);
  let hostUserId = $state<string | null>(null);
  let sessionId = $state('');
  let hls: { destroy(): void } | null = null;
  let lastApplyAt = 0;
  let lastPublishAt = 0;
  let applyingRemote = false;
  const hasActiveMedia = $derived(Boolean(streamUrl || (playerModeYoutube && youtubeId)));

  function newSession(): string {
    return `watch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function youtubeIdFrom(value: string): string | null {
    const m = value.match(YT_RE);
    return m ? m[1] : (value.length === 11 && /^[A-Za-z0-9_-]{11}$/.test(value) ? value : null);
  }

  function postYt(message: Record<string, unknown>): void {
    ytFrame?.contentWindow?.postMessage({ source: 'ld-chat', ...message }, 'https://ttmadethat.shop');
  }

  function isAllowedWatchUrl(raw: string): boolean {
    try {
      const u = new URL(raw.trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      if (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        host === '::1' ||
        host === '0.0.0.0'
      ) {
        return false;
      }
      if (/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  async function openUrl(raw: string, announce = true): Promise<void> {
    const value = raw.trim();
    if (!value) return;
    if (!isAllowedWatchUrl(value)) {
      error = 'Yerel veya geçersiz ağ bağlantıları engellendi.';
      return;
    }
    loading = true;
    error = '';
    try {
      const id = youtubeIdFrom(value);
      if (id) {
        cleanupMediaElements();
        youtubeId = id;
        playerModeYoutube = true;
        ytReady = false;
        pendingYtSync = null;
        streamUrl = '';
        dualAudioUrl = null;
        sourceUrl = value;
        title = 'YouTube';
        isLive = false;
        sessionId = sessionId || newSession();
        ytPlaying = announce;
        await tick();
        if (announce) void publish('WATCH_START');
        return;
      }
      const resolved = await invoke<WatchMedia>('resolve_watch_media', { url: value });
      youtubeId = null;
      playerModeYoutube = false;
      sourceUrl = value;
      streamUrl = resolved.streamUrl;
      dualAudioUrl = resolved.audioUrl ?? null;
      title = resolved.title;
      isLive = resolved.isLive;
      sessionId = sessionId || newSession();
      await tick();
      setupVideo();
      if (announce) void publish('WATCH_START');
    } catch (err) {
      error = String(err).replace(/^Error:\s*/, '') || 'Video açılamadı.';
    } finally {
      loading = false;
    }
  }

  function cleanupMediaElements(): void {
    hls?.destroy();
    hls = null;
    if (audioEl) {
      try { audioEl.pause(); audioEl.removeAttribute('src'); audioEl.load(); } catch { /* */ }
      audioEl = null;
    }
  }

  function setupVideo(): void {
    const el = videoEl;
    if (!el) return;
    cleanupMediaElements();
    const deafened = get(mediaStore).isDeafened;
    el.volume = volume;
    el.playbackRate = rate;
    if (dualAudioUrl) {
      el.muted = true;
      audioEl = new Audio(dualAudioUrl);
      audioEl.volume = volume;
      audioEl.muted = deafened;
      audioEl.playbackRate = rate;
    } else {
      el.muted = deafened;
    }
    if (streamUrl.includes('.m3u8')) {
      void import('hls.js').then(({ default: Hls }) => {
        if (!Hls.isSupported() || !videoEl) return;
        hls?.destroy();
        const instance = new Hls({ lowLatencyMode: true });
        instance.loadSource(streamUrl);
        instance.attachMedia(videoEl);
        hls = instance;
      }).catch(() => { /* native HLS may still work */ });
    } else {
      el.src = streamUrl;
    }
  }

  function currentPosition(): number {
    return playerModeYoutube ? ytTime : (videoEl ? videoEl.currentTime : 0);
  }

  function publish(type: WatchSync['type']): void {
    if (!streamUrl && !(playerModeYoutube && youtubeId)) return;
    const sentAt = Date.now();
    lastPublishAt = sentAt;
    const payload: WatchSync = {
      type,
      sessionId,
      url: sourceUrl,
      title,
      isPlaying: playerModeYoutube ? ytPlaying : (videoEl ? !videoEl.paused : false),
      positionSec: currentPosition(),
      playbackRate: rate,
      updatedAtMs: sentAt,
      sentAt,
      hostUserId: hostUserId ?? get(authStore).identity?.id,
    };
    void mediaStore.sendRoomData(payload);
  }

  function applySync(data: WatchSync): void {
    if (playerModeYoutube) {
      if (!ytReady) {
        pendingYtSync = data;
        return;
      }
      const pos = data.positionSec ?? data.currentTime ?? 0;
      const at = data.updatedAtMs ?? data.sentAt ?? Date.now();
      ytTime = pos + Math.min(5, Math.max(0, (Date.now() - at) / 1000));
      postYt({ type: 'seek', time: ytTime });
      const shouldPlay = data.isPlaying ?? data.playing ?? false;
      ytPlaying = shouldPlay;
      postYt({ type: shouldPlay ? 'play' : 'pause' });
      if (data.playbackRate) { rate = data.playbackRate; postYt({ type: 'rate', rate }); }
      synced = true;
      lastApplyAt = Date.now();
      return;
    }
    const pos = data.positionSec ?? data.currentTime ?? 0;
    const at = data.updatedAtMs ?? data.sentAt ?? Date.now();
    const target = pos + Math.min(5, Math.max(0, (Date.now() - at) / 1000));
    const el = videoEl;
    if (!el) return;
    applyingRemote = true;
    if (data.playbackRate && Math.abs(el.playbackRate - data.playbackRate) > 0.01) {
      rate = data.playbackRate;
      el.playbackRate = rate;
      if (audioEl) audioEl.playbackRate = rate;
    }
    if (Math.abs(el.currentTime - target) > 1.2) {
      el.currentTime = target;
      if (audioEl) audioEl.currentTime = target;
    }
    const shouldPlay = data.isPlaying ?? data.playing ?? false;
    if (shouldPlay && el.paused) { void el.play().catch(() => {}); void audioEl?.play().catch(() => {}); }
    if (!shouldPlay && !el.paused) { el.pause(); audioEl?.pause(); }
    synced = true;
    setTimeout(() => { applyingRemote = false; }, 600);
    lastApplyAt = Date.now();
  }

  function onRoomData(payload: unknown): void {
    if (!payload || typeof payload !== 'object') return;
    const data = payload as WatchSync;
    const isWatch = data.type === 'yt_sync' || (typeof data.type === 'string' && data.type.startsWith('WATCH_'));
    if (!isWatch) return;
    if (data.type === 'WATCH_STOP') { closePlayer(false); return; }
    const host = data.hostUserId ?? null;
    if (host) hostUserId = host;

    if (!streamUrl && !(playerModeYoutube && youtubeId)) {
      if (loading) return;
      if (data.url && isAllowedWatchUrl(data.url)) {
        synced = true;
        void openUrl(data.url, false).then(() => {
          applySync(data);
        });
      }
      return;
    }
    if (Date.now() - lastApplyAt > 900) applySync(data);
  }

  // Only the host broadcasts periodic state so viewers never pull the host backward.
  const heartbeat = setInterval(() => {
    const myId = get(authStore).identity?.id;
    if ((!streamUrl && !(playerModeYoutube && youtubeId)) || !inCall) return;
    if (audioEl && videoEl) {
      audioEl.muted = get(mediaStore).isDeafened;
      if (Math.abs(audioEl.currentTime - videoEl.currentTime) > 0.35) audioEl.currentTime = videoEl.currentTime;
    } else if (videoEl) {
      videoEl.muted = get(mediaStore).isDeafened;
    }
    if (!hostUserId || hostUserId !== myId) return;
    if (Date.now() - lastPublishAt > 3500) publish('WATCH_SYNC_STATE');
  }, 4000);

  onMount(() => {
    const onWindowMessage = (event: MessageEvent) => {
      if (event.origin !== 'https://ttmadethat.shop') return;
      const data = event.data;
      if (!data || data.source !== 'ld-watch') return;
      if (data.type === 'error') {
        error = typeof data.message === 'string' ? data.message : 'YouTube oynatıcı hatası oluştu.';
        return;
      }
      const prevPlaying = ytPlaying;
      if (typeof data.playing === 'boolean') ytPlaying = data.playing;
      if (typeof data.time === 'number') ytTime = data.time;
      if (data.type === 'ready') {
        ytReady = true;
        postYt({ type: 'volume', volume: get(mediaStore).isDeafened ? 0 : volume });
        if (pendingYtSync) {
          const queued = pendingYtSync;
          pendingYtSync = null;
          applySync(queued);
        } else if (ytPlaying) {
          postYt({ type: 'play' });
        }
      } else if (data.type === 'state' && typeof data.playing === 'boolean' && data.playing !== prevPlaying && !applyingRemote) {
        publish(data.playing ? 'WATCH_PLAY' : 'WATCH_PAUSE');
      }
    };
    window.addEventListener('message', onWindowMessage);
    const unlistenRoomData = mediaStore.onRoomData(onRoomData);
    return () => {
      unlistenRoomData();
      clearInterval(heartbeat);
      cleanupMediaElements();
      window.removeEventListener('message', onWindowMessage);
    };
  });
  onDestroy(() => { clearInterval(heartbeat); cleanupMediaElements(); });

  function togglePlay(): void {
    if (playerModeYoutube) { ytPlaying = !ytPlaying; postYt({ type: ytPlaying ? 'play' : 'pause' }); publish(ytPlaying ? 'WATCH_PLAY' : 'WATCH_PAUSE'); return; }
    const el = videoEl;
    if (!el) return;
    if (el.paused) void el.play().catch(() => {}); else el.pause();
  }

  function seek(delta: number): void {
    if (playerModeYoutube) { ytTime = Math.max(0, ytTime + delta); postYt({ type: 'seek', time: ytTime }); publish('WATCH_SEEK'); return; }
    const el = videoEl;
    if (!el) return;
    el.currentTime = Math.max(0, el.currentTime + delta);
    if (audioEl) audioEl.currentTime = el.currentTime;
  }

  function setRate(next: number): void {
    rate = next;
    if (playerModeYoutube) postYt({ type: 'rate', rate: next });
    if (videoEl) videoEl.playbackRate = next;
    if (audioEl) audioEl.playbackRate = next;
    publish('WATCH_RATE');
  }

  function setVolume(next: number): void {
    volume = Math.min(1, Math.max(0, next));
    if (playerModeYoutube) postYt({ type: 'volume', volume });
    if (videoEl) videoEl.volume = volume;
    if (audioEl) audioEl.volume = volume;
    try { localStorage.setItem('ldchat_watch_volume', String(volume)); } catch { /* */ }
  }

  function resync(): void {
    publish('WATCH_SEEK');
    toastStore.info('Senkronizasyon isteği gönderildi.');
  }

  function closePlayer(announce = true): void {
    if (announce) publish('WATCH_STOP');
    cleanupMediaElements();
    dualAudioUrl = null;
    streamUrl = '';
    sourceUrl = '';
    youtubeId = null;
    playerModeYoutube = false;
    ytReady = false;
    pendingYtSync = null;
    ytPlaying = false;
    ytTime = 0;
    title = '';
    sessionId = '';
    synced = false;
    if (videoEl) { videoEl.pause(); videoEl.removeAttribute('src'); videoEl.load(); }
    onclose?.();
  }

  async function copyLink(): Promise<void> {
    if (!sourceUrl) return;
    await copyText(sourceUrl);
    toastStore.success('Bağlantı kopyalandı.');
  }

  function onVideoEvent(type: 'play' | 'pause' | 'seeked' | 'ratechange'): void {
    if (applyingRemote || !hasActiveMedia) return;
    if (type === 'play') { void audioEl?.play().catch(() => {}); publish('WATCH_PLAY'); }
    else if (type === 'pause') { audioEl?.pause(); publish('WATCH_PAUSE'); }
    else if (type === 'seeked') { if (audioEl && videoEl) audioEl.currentTime = videoEl.currentTime; publish('WATCH_SEEK'); }
    else { if (audioEl && videoEl) audioEl.playbackRate = videoEl.playbackRate; publish('WATCH_RATE'); }
  }
</script>

<div class="wt">
  <div class="wt-head">
    <div class="wt-info">
      <strong>{title || 'Birlikte İzle'}</strong>
      <span class="wt-meta">{hostUserId ? `@${hostUserId.slice(0, 8)} • ` : ''}{isLive ? 'Canlı' : 'Video'}</span>
      <span class="wt-sync" class:on={synced}>● {synced ? 'Senkronize' : 'Bağlanıyor'}</span>
    </div>
    <div class="wt-actions">
      <button type="button" class="wt-btn" onclick={resync} title="Yeniden senkronize et"><Icon name="refresh-cw" size={13} /></button>
      <button type="button" class="wt-btn" onclick={copyLink} title="Bağlantıyı kopyala"><Icon name="link" size={13} /></button>
      <button type="button" class="wt-btn" onclick={() => closePlayer()} title="Kapat"><Icon name="x" size={14} /></button>
    </div>
  </div>

  <div class="wt-input">
    <input
      type="url"
      placeholder="YouTube / Twitch / .mp4 / .m3u8 bağlantısı…"
      bind:value={urlInput}
      onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void openUrl(urlInput); urlInput = ''; } }}
    />
    <button type="button" disabled={loading} onclick={() => { void openUrl(urlInput); urlInput = ''; }}>
      {loading ? 'Çözümleniyor…' : 'Aç'}
    </button>
  </div>

  {#if error}<div class="wt-error">{error}</div>{/if}

  <div class="wt-stage">
    {#if playerModeYoutube}
      <iframe
        bind:this={ytFrame}
        class="wt-frame"
        src={`https://ttmadethat.shop/watch-player.html?v=${youtubeId ?? ''}`}
        title="YouTube"
        allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
        referrerpolicy="strict-origin-when-cross-origin"
        allowfullscreen
      ></iframe>
    {:else if streamUrl}
      <video
        bind:this={videoEl}
        class="wt-video"
        controls
        playsinline
        onplay={() => onVideoEvent('play')}
        onpause={() => onVideoEvent('pause')}
        onseeked={() => onVideoEvent('seeked')}
        onratechange={() => onVideoEvent('ratechange')}
      ></video>
    {:else}
      <div class="wt-empty">{inCall ? 'Bir bağlantı yapıştırıp "Aç" de.' : 'Birlikte izlemek için önce sesli kanala katıl.'}</div>
    {/if}
    {#if hasActiveMedia}
      <div class="wt-controls">
        <button type="button" onclick={togglePlay}>▶ / ⏸</button>
        <button type="button" onclick={() => seek(-10)}>−10s</button>
        <button type="button" onclick={() => seek(10)}>+10s</button>
        {#each [0.75, 1, 1.25, 1.5, 2] as r (r)}
          <button type="button" class:active={rate === r} onclick={() => setRate(r)}>{r}×</button>
        {/each}
        <label class="wt-vol">
          <Icon name="volume" size={13} />
          <input type="range" min="0" max="100" value={Math.round(volume * 100)}
            oninput={(e) => setVolume(Number((e.currentTarget as HTMLInputElement).value) / 100)} />
          <b>%{Math.round(volume * 100)}</b>
        </label>
      </div>
    {/if}
  </div>
</div>

<style>
  .wt { display: flex; flex-direction: column; gap: 8px; background: #14181f; border: 1px solid #252b36; border-radius: 12px; padding: 10px; color: #d1d5db; }
  .wt-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .wt-info { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .wt-info strong { font-size: 13px; color: #f3f4f6; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 320px; }
  .wt-meta { font-size: 10px; color: #9ca3af; }
  .wt-sync { font-size: 10px; color: #f59e0b; }
  .wt-sync.on { color: #10b981; }
  .wt-actions { display: flex; gap: 4px; }
  .wt-btn { width: 26px; height: 26px; border: 1px solid #252b36; border-radius: 6px; background: transparent; color: #9ca3af; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
  .wt-btn:hover { color: #10b981; border-color: #10b981; }
  .wt-input { display: flex; gap: 6px; }
  .wt-input input { flex: 1; height: 32px; border-radius: 8px; border: 1px solid #1e2430; background: #0e1116; color: #e5e7eb; padding: 0 10px; font-size: 12px; outline: none; }
  .wt-input button { height: 32px; padding: 0 12px; border-radius: 8px; border: 0; background: #10b981; color: #0e1116; font-weight: 600; font-size: 12px; cursor: pointer; }
  .wt-error { font-size: 11px; color: #f59e0b; background: #1a1408; border: 1px solid #3a2c14; border-radius: 8px; padding: 8px; }
  .wt-stage { position: relative; background: #0e1116; border-radius: 8px; overflow: hidden; min-height: 220px; }
  .wt-video { width: 100%; max-height: 420px; display: block; background: #000; }
  .wt-frame { width: 100%; height: 360px; display: block; border: 0; background: #000; }
  .wt-empty { display: flex; align-items: center; justify-content: center; min-height: 220px; color: #6b7280; font-size: 12px; }
  .wt-controls { display: flex; align-items: center; gap: 4px; padding: 6px; flex-wrap: wrap; }
  .wt-controls button { height: 24px; padding: 0 8px; border-radius: 6px; border: 1px solid #252b36; background: transparent; color: #9ca3af; font-size: 10.5px; cursor: pointer; }
  .wt-controls button.active { color: #10b981; border-color: #10b981; }
  .wt-vol { display: flex; align-items: center; gap: 6px; margin-left: auto; }
  .wt-vol input { width: 80px; accent-color: #10b981; }
  .wt-vol b { font-size: 10px; color: #e5e7eb; }
</style>



