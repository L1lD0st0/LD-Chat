<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Icon from '$lib/components/ui/Icon.svelte';
  import { mediaStore } from '$lib/stores/media';

  interface Props {
    onclose?: () => void;
  }

  let { onclose }: Props = $props();

  interface YtSync {
    type: 'yt_sync';
    videoId: string;
    playing: boolean;
    currentTime: number;
    sentAt: number;
  }

  interface YtPlayerLike {
    getCurrentTime(): number;
    getPlayerState(): number;
    playVideo(): void;
    pauseVideo(): void;
    seekTo(seconds: number, allowSeekAhead: boolean): void;
    destroy?(): void;
  }

  type YtPlayerCtor = new (el: Element | string, opts: Record<string, unknown>) => YtPlayerLike;

  const media = $derived($mediaStore);
  const inCall = $derived(media.isInCall);
  const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;

  let urlInput = $state('');
  let videoId = $state<string | null>(null);
  let title = $state('');
  let error = $state('');
  let frameEl = $state<HTMLIFrameElement | null>(null);
  let player: YtPlayerLike | null = null;

  let lastSent = { videoId: '', playing: false, time: 0, at: 0 };
  let suppressIncomingUntil = 0;
  let suppressSendingUntil = 0;
  let pendingApply: { playing: boolean; time: number; at: number } | null = null;

  // Best-effort mirror of the player when the IFrame API is unavailable.
  let lastInfoTime = 0;
  let lastInfoPlaying = false;
  let lastInfoAt = 0;

  let apiPromise: Promise<YtPlayerCtor | null> | null = null;
  let destroyed = false;

  const embedUrl = $derived(
    videoId
      ? `https://www.youtube.com/embed/${videoId}?enablejsapi=1&autoplay=1`
      : '',
  );

  function extractVideoId(raw: string): string | null {
    const value = raw.trim();
    if (!value) return null;
    if (YT_ID_RE.test(value)) return value;
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    } catch {
      return null;
    }
    const host = url.hostname.replace(/^www\./i, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      return id && YT_ID_RE.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const fromQuery = url.searchParams.get('v');
      if (fromQuery && YT_ID_RE.test(fromQuery)) return fromQuery;
      const parts = url.pathname.split('/').filter(Boolean);
      if (['shorts', 'embed', 'live', 'v'].includes(parts[0] ?? '')) {
        const id = parts[1];
        return id && YT_ID_RE.test(id) ? id : null;
      }
    }
    return null;
  }

  async function fetchTitle(id: string): Promise<void> {
    try {
      const res = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`,
      );
      if (!res.ok) return;
      const json = (await res.json()) as { title?: unknown };
      if (videoId === id && typeof json.title === 'string' && json.title.trim()) {
        title = json.title.trim();
      }
    } catch {
      // offline / blocked: keep the video id as the title
    }
  }

  function openFromInput() {
    const id = extractVideoId(urlInput);
    if (!id) {
      error = 'Geçerli bir YouTube bağlantısı yapıştır.';
      return;
    }
    error = '';
    urlInput = '';
    void startVideo(id, true);
  }

  async function startVideo(id: string, announce: boolean): Promise<void> {
    pendingApply = null;
    player?.destroy?.();
    player = null;
    videoId = id;
    title = id;
    await tick();
    void fetchTitle(id);
    if (announce) {
      await publishSync(true, 0);
    }
  }

  function resetVideo() {
    player?.destroy?.();
    player = null;
    videoId = null;
    title = '';
    lastSent = { videoId: '', playing: false, time: 0, at: 0 };
    pendingApply = null;
  }

  function postCommand(func: string, args: unknown[] = []): void {
    const win = frameEl?.contentWindow;
    if (!win) return;
    try {
      win.postMessage(JSON.stringify({ event: 'command', func, args }), '*');
    } catch {
      // iframe may be gone
    }
  }

  async function publishSync(playing: boolean, time: number): Promise<void> {
    const id = videoId;
    if (!id) return;
    const sentAt = Date.now();
    const payload: YtSync = {
      type: 'yt_sync',
      videoId: id,
      playing,
      currentTime: Math.max(0, Math.round(time * 100) / 100),
      sentAt,
    };
    lastSent = { videoId: id, playing, time: payload.currentTime, at: sentAt };
    suppressIncomingUntil = sentAt + 500;
    suppressSendingUntil = sentAt + 900;
    await mediaStore.sendRoomData(payload);
  }

  function applyPlayback(playing: boolean, target: number): void {
    const current = player;
    if (current) {
      try {
        const state = current.getPlayerState();
        const time = current.getCurrentTime();
        if ((state === 1) !== playing) {
          if (playing) current.playVideo();
          else current.pauseVideo();
        }
        if (Math.abs(target - time) > 1.5) {
          current.seekTo(target, true);
        }
      } catch {
        // player may still be loading
      }
    } else {
      postCommand(playing ? 'playVideo' : 'pauseVideo');
      postCommand('seekTo', [target]);
    }
    suppressSendingUntil = Date.now() + 1500;
  }

  async function applyRemoteVideo(id: string, playing: boolean, target: number): Promise<void> {
    pendingApply = { playing, time: target, at: Date.now() };
    player?.destroy?.();
    player = null;
    videoId = id;
    title = id;
    await tick();
    void fetchTitle(id);
    // Give the new embed time to bootstrap before commanding it.
    setTimeout(() => {
      if (videoId !== id) return;
      const pending = pendingApply;
      if (!pending) return;
      if (player) {
        applyPlayback(pending.playing, pending.time + (Date.now() - pending.at) / 1000);
        pendingApply = null;
      } else {
        postCommand(pending.playing ? 'playVideo' : 'pauseVideo');
        postCommand('seekTo', [pending.time + (Date.now() - pending.at) / 1000]);
      }
    }, 1200);
  }

  function onRoomData(payload: unknown): void {
    if (!payload || typeof payload !== 'object') return;
    const data = payload as Partial<YtSync>;
    if (data.type !== 'yt_sync') return;
    if (typeof data.videoId !== 'string' || !YT_ID_RE.test(data.videoId)) return;
    if (typeof data.playing !== 'boolean') return;
    if (typeof data.currentTime !== 'number' || !Number.isFinite(data.currentTime)) return;
    if (typeof data.sentAt !== 'number' || !Number.isFinite(data.sentAt)) return;

    const now = Date.now();
    if (now < suppressIncomingUntil) return;
    const travel = Math.min(60, Math.max(0, (now - data.sentAt) / 1000));
    const target = Math.max(0, data.currentTime + travel);

    if (data.videoId !== videoId) {
      void applyRemoteVideo(data.videoId, data.playing, target);
      return;
    }
    applyPlayback(data.playing, target);
  }

  function loadYouTubeApi(): Promise<YtPlayerCtor | null> {
    if (typeof window === 'undefined') return Promise.resolve(null);
    const w = window as unknown as {
      YT?: { Player?: YtPlayerCtor };
      onYouTubeIframeAPIReady?: () => void;
    };
    if (w.YT?.Player) return Promise.resolve(w.YT.Player);
    if (apiPromise) return apiPromise;

    apiPromise = new Promise<YtPlayerCtor | null>((resolve) => {
      let settled = false;
      const finish = (ctor: YtPlayerCtor | null) => {
        if (settled) return;
        settled = true;
        resolve(ctor);
      };
      const previous = w.onYouTubeIframeAPIReady;
      w.onYouTubeIframeAPIReady = () => {
        previous?.();
        finish(w.YT?.Player ?? null);
      };
      if (!document.getElementById('ldchat-yt-api')) {
        const script = document.createElement('script');
        script.id = 'ldchat-yt-api';
        script.src = 'https://www.youtube.com/iframe_api';
        script.onerror = () => finish(null);
        document.head.appendChild(script);
      }
      setTimeout(() => finish(w.YT?.Player ?? null), 7000);
    });
    return apiPromise;
  }

  async function ensurePlayer(id: string): Promise<void> {
    if (player || !frameEl) return;
    const Ctor = await loadYouTubeApi();
    const el = frameEl;
    if (destroyed || !Ctor || videoId !== id || !el) return;
    try {
      player = new Ctor(el, {
        videoId: id,
        playerVars: { enablejsapi: 1, autoplay: 1, origin: window.location.origin },
        events: {
          onReady: () => {
            const pending = pendingApply;
            if (pending) {
              applyPlayback(pending.playing, pending.time + (Date.now() - pending.at) / 1000);
              pendingApply = null;
            }
          },
          onStateChange: () => {
            if (Date.now() < suppressSendingUntil) return;
            sendCurrent();
          },
        },
      });
    } catch {
      player = null;
    }
  }

  function sendCurrent(): void {
    const id = videoId;
    if (!id) return;
    if (player) {
      // Buffering (3) keeps the last intent so a stalled load never reads as "paused".
      try {
        const state = player.getPlayerState();
        const playing = state === 1 ? true : state === 3 ? lastSent.playing : false;
        void publishSync(playing, player.getCurrentTime());
      } catch {
        // player not ready
      }
      return;
    }
    if (Date.now() - lastInfoAt < 3000) {
      void publishSync(lastInfoPlaying, lastInfoTime);
    }
  }

  function pollOnce(): void {
    const id = videoId;
    if (!id || !inCall) return;
    if (Date.now() < suppressSendingUntil) return;
    let playing: boolean | null = null;
    let time = 0;
    if (player) {
      try {
        const state = player.getPlayerState();
        playing = state === 1 ? true : state === 3 ? lastSent.playing : false;
        time = player.getCurrentTime();
      } catch {
        playing = null;
      }
    } else if (Date.now() - lastInfoAt < 3000) {
      playing = lastInfoPlaying;
      time = lastInfoTime;
    }
    if (playing === null) return;
    const expected = lastSent.time + (lastSent.playing ? (Date.now() - lastSent.at) / 1000 : 0);
    const stateChanged = playing !== lastSent.playing;
    if (stateChanged || Math.abs(time - expected) > 2) {
      void publishSync(playing, time);
    }
  }

  function onWindowMessage(event: MessageEvent): void {
    if (typeof event.origin !== 'string' || !/youtube\.com$/i.test(event.origin)) return;
    let data: unknown = event.data;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch {
        return;
      }
    }
    if (!data || typeof data !== 'object') return;
    const message = data as { event?: unknown; info?: unknown };
    if (message.event === 'infoDelivery' && message.info && typeof message.info === 'object') {
      const info = message.info as { currentTime?: unknown; playerState?: unknown };
      if (typeof info.currentTime === 'number' && Number.isFinite(info.currentTime)) {
        lastInfoTime = info.currentTime;
        lastInfoAt = Date.now();
      }
      if (typeof info.playerState === 'number') {
        lastInfoPlaying = info.playerState === 1;
      }
    }
  }

  $effect(() => {
    const id = videoId;
    if (!id || !frameEl) return;
    void ensurePlayer(id);
  });

  onMount(() => {
    const unsubscribe = mediaStore.onRoomData((payload) => onRoomData(payload));
    const poll = setInterval(pollOnce, 1000);
    window.addEventListener('message', onWindowMessage);
    return () => {
      destroyed = true;
      unsubscribe();
      clearInterval(poll);
      window.removeEventListener('message', onWindowMessage);
      player?.destroy?.();
      player = null;
    };
  });
</script>

<section class="wt-panel" aria-label="Birlikte İzle">
  <header class="wt-head">
    <span class="wt-title">
      <Icon name="film" size={14} />
      <span>Birlikte İzle</span>
    </span>
    <div class="wt-head-actions">
      {#if videoId}
        <button
          type="button"
          class="wt-icon-btn"
          title="Bağlantıyı değiştir"
          aria-label="Bağlantıyı değiştir"
          onclick={resetVideo}
        >
          <Icon name="link" size={13} />
        </button>
      {/if}
      {#if onclose}
        <button type="button" class="wt-icon-btn" title="Kapat" aria-label="Kapat" onclick={onclose}>
          <Icon name="x" size={14} />
        </button>
      {/if}
    </div>
  </header>

  {#if !videoId}
    <div class="wt-open-row">
      <input
        type="url"
        class="wt-input"
        placeholder="YouTube bağlantısı yapıştır…"
        aria-label="YouTube bağlantısı"
        bind:value={urlInput}
        disabled={!inCall}
        onkeydown={(e) => {
          if (e.key === 'Enter') openFromInput();
        }}
      />
      <button type="button" class="wt-open-btn" disabled={!inCall} onclick={openFromInput}>Aç</button>
    </div>
    {#if error}
      <p class="wt-error">{error}</p>
    {:else if !inCall}
      <p class="wt-hint">Birlikte izlemek için önce sesli kanala katıl.</p>
    {:else}
      <p class="wt-hint">Video tüm katılımcılarda eşzamanlı açılır.</p>
    {/if}
  {:else}
    <div class="wt-video-meta">
      <span class="wt-video-title" title={title}>{title || videoId}</span>
      <span class="wt-video-id">{videoId}</span>
    </div>
    <div class="wt-frame">
      {#key videoId}
        <iframe
          bind:this={frameEl}
          class="wt-iframe"
          src={embedUrl}
          title="YouTube — {title || videoId}"
          frameborder="0"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowfullscreen
        ></iframe>
      {/key}
    </div>
  {/if}
</section>

<style>
  .wt-panel {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 10px 12px 0;
    padding: 10px;
    background: #14181f;
    border: 1px solid #252b36;
    border-radius: 12px;
    box-sizing: border-box;
  }
  .wt-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .wt-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: #9ca3af;
  }
  .wt-head-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .wt-icon-btn {
    width: 24px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: #9ca3af;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  .wt-icon-btn:hover {
    background: #1e2430;
    color: #f3f4f6;
  }

  .wt-open-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .wt-input {
    flex: 1;
    min-width: 0;
    height: 32px;
    padding: 0 10px;
    background: #0e1116;
    border: 1px solid #252b36;
    border-radius: 8px;
    color: #e5e7eb;
    font-size: 12.5px;
    outline: none;
  }
  .wt-input:focus {
    border-color: rgba(16, 185, 129, 0.55);
  }
  .wt-input:disabled {
    opacity: 0.5;
  }
  .wt-open-btn {
    height: 32px;
    padding: 0 14px;
    border: 1px solid #10b981;
    border-radius: 8px;
    background: rgba(16, 185, 129, 0.16);
    color: #10b981;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .wt-open-btn:hover:not(:disabled) {
    background: rgba(16, 185, 129, 0.26);
  }
  .wt-open-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .wt-hint,
  .wt-error {
    margin: 0;
    font-size: 11.5px;
    color: #6b7280;
  }
  .wt-error {
    color: #f87171;
  }

  .wt-video-meta {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
  }
  .wt-video-title {
    flex: 1;
    min-width: 0;
    font-size: 12.5px;
    font-weight: 600;
    color: #e5e7eb;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .wt-video-id {
    font-family: var(--font-mono, monospace);
    font-size: 10.5px;
    color: #6b7280;
    flex-shrink: 0;
  }

  .wt-frame {
    position: relative;
    width: 100%;
    height: min(32vh, 260px);
    background: #0e1116;
    border: 1px solid #252b36;
    border-radius: 10px;
    overflow: hidden;
  }
  .wt-iframe {
    width: 100%;
    height: 100%;
    border: 0;
    display: block;
  }
</style>
