<script lang="ts">
  import { onDestroy } from 'svelte';
  import { ParticipantEvent, RoomEvent, Track } from 'livekit-client';
  import type { Participant, Room, Track as TrackType } from 'livekit-client';
  import { mediaStore } from '$lib/stores/media';
  import Icon from '../ui/Icon.svelte';

  let {
    participant = null as Participant | null,
    room = null as Room | null,
    isLocal = false,
    compact = false,
    focused = false,
    isStageFullscreen = false,
    hideOthers = false,
    otherCount = 0,
    onSelect,
    onDoubleClick,
    onExitFocus,
    onToggleHideOthers,
    onToggleFullscreen,
  }: {
    participant?: Participant | null;
    room?: Room | null;
    isLocal?: boolean;
    compact?: boolean;
    focused?: boolean;
    isStageFullscreen?: boolean;
    hideOthers?: boolean;
    otherCount?: number;
    onSelect?: () => void;
    onDoubleClick?: () => void;
    onExitFocus?: () => void;
    onToggleHideOthers?: () => void;
    onToggleFullscreen?: () => void;
  } = $props();

  let containerEl = $state<HTMLDivElement | null>(null);
  let videoEl = $state<HTMLVideoElement | null>(null);
  // Track identity guard: attach only when the real track SID changes, so
  // speaking/volume/participant updates never detach→re-attach (black frame).
  let attachedSid: string | null = null;
  let attachedTrackRef: TrackType | null = null;
  let isSharingActive = $state(false);
  let hasScreenAudio = $state(false);
  let streamVolume = $state(100);
  let lastNonZeroVolume = $state(100);
  let localNativeFullscreen = $state(false);
  let localCssFullscreen = $state(false);
  let objectFit = $state<'contain' | 'cover'>('contain');

  const isFullscreenActive = $derived(
    onToggleFullscreen ? isStageFullscreen : (localNativeFullscreen || localCssFullscreen)
  );

  const sharerName = $derived(
    isLocal ? 'Sen' : (participant?.name ?? participant?.identity ?? 'Kullanıcı')
  );

  const stageTitle = $derived(
    isLocal ? 'Ekranını paylaşıyorsun' : `${sharerName} ekranını paylaşıyor`
  );

  let clickTimer: ReturnType<typeof setTimeout> | null = null;
  function clearClickTimer() {
    if (clickTimer) {
      clearTimeout(clickTimer);
      clickTimer = null;
    }
  }

  onDestroy(() => {
    clearClickTimer();
  });

  $effect(() => {
    if (!isLocal && participant?.sid) {
      const saved = Math.round(mediaStore.getScreenShareVolume(participant.sid) * 100);
      streamVolume = saved;
      if (saved > 0) lastNonZeroVolume = saved;
    }
  });

  function onStreamVolumeChange(val: number) {
    streamVolume = val;
    if (val > 0) lastNonZeroVolume = val;
    if (!isLocal && participant?.sid) {
      mediaStore.setScreenShareVolume(participant.sid, val / 100);
    }
  }

  function toggleStreamAudioMute() {
    if (streamVolume > 0) {
      lastNonZeroVolume = streamVolume;
      onStreamVolumeChange(0);
    } else {
      onStreamVolumeChange(lastNonZeroVolume || 100);
    }
  }

  $effect(() => {
    const el = videoEl;
    const p = participant;
    const currentRoom = room;
    if (!el || !p) {
      isSharingActive = false;
      hasScreenAudio = false;
      return;
    }
    const tryAttach = () => {
      const pub = p.getTrackPublication(Track.Source.ScreenShare);
      const track = pub?.track ?? null;
      const canAttach = Boolean(
        track &&
        (isLocal ? true : (pub?.isSubscribed || !pub?.isMuted)) &&
        track.kind === Track.Kind.Video
      );
      isSharingActive = canAttach;

      // Track whether remote participant is publishing ScreenShareAudio
      // (audio playback is centrally attached in mediaStore — never double-attach here)
      const audioPub = p.getTrackPublication(Track.Source.ScreenShareAudio);
      hasScreenAudio = Boolean(!isLocal && audioPub?.track && audioPub.isSubscribed && !audioPub.isMuted);

      if (canAttach && track) {
        const sid = track.sid ?? track.mediaStreamTrack?.id ?? null;
        const alreadyAttached = attachedSid !== null && attachedSid === sid && attachedTrackRef === track;
        if (!alreadyAttached) {
          if (attachedTrackRef) {
            try { attachedTrackRef.detach(el); } catch { /* best effort */ }
          }
          attachedSid = sid;
          attachedTrackRef = track;
          try {
            track.attach(el);
          } catch {
            if (track.mediaStreamTrack) {
              el.srcObject = new MediaStream([track.mediaStreamTrack]);
            }
          }
        }
        // Video-only element: keep muted unconditionally so autoplay never blocks;
        // Track.Source.ScreenShareAudio plays via the single <audio> element in mediaStore.
        el.muted = true;
        el.autoplay = true;
        el.playsInline = true;
        if (el.paused) {
          void el.play().catch(() => {});
        }
      } else if (attachedTrackRef) {
        try { attachedTrackRef.detach(el); } catch { /* best effort */ }
        el.srcObject = null;
        attachedTrackRef = null;
        attachedSid = null;
      }
    };

    tryAttach();

    const pHasEvents = typeof p.on === 'function' && typeof p.off === 'function';
    if (pHasEvents) {
      p.on(ParticipantEvent.TrackSubscribed, tryAttach);
      p.on(ParticipantEvent.TrackUnsubscribed, tryAttach);
      p.on(ParticipantEvent.TrackMuted, tryAttach);
      p.on(ParticipantEvent.TrackUnmuted, tryAttach);
      p.on(ParticipantEvent.LocalTrackPublished, tryAttach);
      p.on(ParticipantEvent.LocalTrackUnpublished, tryAttach);
    }

    const rHasEvents = currentRoom && typeof currentRoom.on === 'function' && typeof currentRoom.off === 'function';
    if (rHasEvents) {
      currentRoom.on(RoomEvent.TrackSubscribed, tryAttach);
      currentRoom.on(RoomEvent.TrackUnsubscribed, tryAttach);
      currentRoom.on(RoomEvent.LocalTrackPublished, tryAttach);
      currentRoom.on(RoomEvent.LocalTrackUnpublished, tryAttach);
    }

    const onFullscreenChange = () => {
      localNativeFullscreen = !!containerEl && document.fullscreenElement === containerEl;
    };
    if (!onToggleFullscreen) {
      document.addEventListener('fullscreenchange', onFullscreenChange);
    }

    return () => {
      if (pHasEvents) {
        p.off(ParticipantEvent.TrackSubscribed, tryAttach);
        p.off(ParticipantEvent.TrackUnsubscribed, tryAttach);
        p.off(ParticipantEvent.TrackMuted, tryAttach);
        p.off(ParticipantEvent.TrackUnmuted, tryAttach);
        p.off(ParticipantEvent.LocalTrackPublished, tryAttach);
        p.off(ParticipantEvent.LocalTrackUnpublished, tryAttach);
      }
      if (rHasEvents) {
        currentRoom.off(RoomEvent.TrackSubscribed, tryAttach);
        currentRoom.off(RoomEvent.TrackUnsubscribed, tryAttach);
        currentRoom.off(RoomEvent.LocalTrackPublished, tryAttach);
        currentRoom.off(RoomEvent.LocalTrackUnpublished, tryAttach);
      }
      if (!onToggleFullscreen) {
        document.removeEventListener('fullscreenchange', onFullscreenChange);
      }
      // Do NOT detach here: this effect re-runs on UI state changes and
      // detaching would flash a black frame. Real teardown happens onDestroy.
    };
  });

  onDestroy(() => {
    if (attachedTrackRef && videoEl) {
      try { attachedTrackRef.detach(videoEl); } catch { /* best effort */ }
    }
    attachedTrackRef = null;
    attachedSid = null;
  });

  async function handleToggleFullscreen() {
    if (onToggleFullscreen) {
      onToggleFullscreen();
      return;
    }
    if (!containerEl) return;
    if (localNativeFullscreen || localCssFullscreen) {
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      localCssFullscreen = false;
      return;
    }
    try {
      if (typeof containerEl.requestFullscreen === 'function') {
        await containerEl.requestFullscreen();
        if (document.fullscreenElement !== containerEl) {
          localCssFullscreen = true;
        }
      } else {
        localCssFullscreen = true;
      }
    } catch {
      localCssFullscreen = true;
    }
  }

  function toggleFit() {
    objectFit = objectFit === 'contain' ? 'cover' : 'contain';
  }

  function isInteractiveTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el) return false;
    return !!el.closest('button, input, a, .veil-screen-actions');
  }

  function handleSurfaceClick(e: MouseEvent) {
    if (isInteractiveTarget(e.target)) return;
    const clickHandler = focused ? onExitFocus : onSelect;
    if (!clickHandler) return;

    if (focused && (onDoubleClick || onToggleFullscreen)) {
      clearClickTimer();
      clickTimer = setTimeout(() => {
        clickTimer = null;
        clickHandler();
      }, 210);
    } else {
      clickHandler();
    }
  }

  function handleSurfaceDblClick(e: MouseEvent) {
    if (isInteractiveTarget(e.target)) return;
    if (!focused) return;
    clearClickTimer();
    if (onDoubleClick) {
      onDoubleClick();
    } else {
      void handleToggleFullscreen();
    }
  }

  function handleSurfaceKeydown(e: KeyboardEvent) {
    if (isInteractiveTarget(e.target)) return;
    const handler = focused ? onExitFocus : onSelect;
    if (!handler) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handler();
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  class="veil-screen-share"
  class:compact
  class:focused
  class:clickable={Boolean(focused ? onExitFocus : onSelect)}
  class:css-fullscreen={!onToggleFullscreen && localCssFullscreen}
  bind:this={containerEl}
  onclick={handleSurfaceClick}
  ondblclick={handleSurfaceDblClick}
  onkeydown={handleSurfaceKeydown}
  role={(focused ? onExitFocus : onSelect) ? 'button' : 'region'}
  tabindex={(focused ? onExitFocus : onSelect) ? 0 : undefined}
  aria-label={focused ? `${stageTitle} (odakta — çıkmak için tıkla, tam ekran için çift tıkla)` : `${stageTitle} — odaklamak için tıkla`}
>
  <video
    class="veil-screen-video"
    class:hidden={!isSharingActive}
    style:object-fit={focused ? objectFit : 'contain'}
    bind:this={videoEl}
    aria-label="Paylaşılan ekran"
    muted
    autoplay
    playsinline
  ></video>

  {#if isSharingActive}
    {#if focused}
      <!-- Focused primary stage overlay -->
      <div class="veil-screen-overlay">
        <div class="veil-screen-label">
          <span class="veil-live-pill">CANLI</span>
          <Icon name="monitor" size={13} />
          <span class="veil-screen-label-text">{stageTitle}</span>
        </div>

        <div class="veil-screen-actions">
          {#if !isLocal && hasScreenAudio}
            <div class="veil-screen-audio-ctrl" title="Yayın Sesi">
              <button
                type="button"
                class="veil-screen-btn"
                onclick={(e) => { e.stopPropagation(); toggleStreamAudioMute(); }}
                title={streamVolume === 0 ? 'Yayın Sesini Aç' : 'Yayın Sesini Kapat'}
                aria-label={streamVolume === 0 ? 'Yayın sesini aç' : 'Yayın sesini kapat'}
              >
                <Icon name={streamVolume === 0 ? 'volume-x' : 'volume'} size={14} />
              </button>
              <input
                type="range"
                min="0"
                max="100"
                value={streamVolume}
                onclick={(e) => e.stopPropagation()}
                oninput={(e) => onStreamVolumeChange(Number((e.target as HTMLInputElement).value))}
                class="veil-screen-vol-slider"
                aria-label="Yayın ses düzeyi"
              />
            </div>
          {/if}

          <button
            type="button"
            class="veil-screen-btn"
            onclick={(e) => { e.stopPropagation(); toggleFit(); }}
            title={objectFit === 'contain' ? 'Ekranı Doldur' : 'Orijinal Boyuta Sığdır'}
            aria-label="Boyutlandırma modunu değiştir"
          >
            <Icon name={objectFit === 'contain' ? 'maximize' : 'minimize'} size={14} />
          </button>

          {#if onToggleHideOthers && otherCount > 0}
            <button
              type="button"
              class="veil-screen-pill-btn"
              class:active={hideOthers}
              onclick={(e) => { e.stopPropagation(); onToggleHideOthers(); }}
              title={hideOthers ? 'Diğer Katılımcıları Göster' : 'Diğer Katılımcıları Gizle'}
              aria-label={hideOthers ? 'Diğer katılımcıları göster' : 'Diğer katılımcıları gizle'}
              aria-pressed={hideOthers}
            >
              <Icon name={hideOthers ? 'eye' : 'eye-off'} size={13} />
              <span>{hideOthers ? `Katılımcıları Göster (${otherCount})` : 'Diğerlerini Gizle'}</span>
            </button>
          {/if}

          {#if onExitFocus}
            <button
              type="button"
              class="veil-screen-pill-btn"
              onclick={(e) => { e.stopPropagation(); onExitFocus(); }}
              title="Odaktan Çık (Eşit Görünüm)"
              aria-label="Odaktan çık"
            >
              <Icon name="grid" size={13} />
              <span>Odaktan Çık</span>
            </button>
          {/if}

          <button
            type="button"
            class="veil-screen-btn"
            onclick={(e) => { e.stopPropagation(); void handleToggleFullscreen(); }}
            title={isFullscreenActive ? 'Tam Ekrandan Çık' : 'Tam Ekran Yap'}
            aria-label={isFullscreenActive ? 'Tam ekrandan çık' : 'Tam ekran yap'}
          >
            <Icon name={isFullscreenActive ? 'minimize-2' : 'maximize-2'} size={14} />
          </button>
        </div>
      </div>
    {:else}
      <!-- Grid / Filmstrip stream tile badges & hover cue -->
      {#if !compact}
        <div class="veil-screen-grid-top">
          {#if !isLocal && hasScreenAudio}
            <button
              type="button"
              class="veil-screen-mini-audio"
              onclick={(e) => { e.stopPropagation(); toggleStreamAudioMute(); }}
              title={streamVolume === 0 ? 'Yayın Sesini Aç' : 'Yayın Sesini Kapat'}
              aria-label={streamVolume === 0 ? 'Yayın sesini aç' : 'Yayın sesini kapat'}
            >
              <Icon name={streamVolume === 0 ? 'volume-x' : 'volume'} size={13} />
            </button>
          {/if}
          <div class="veil-screen-focus-hint" aria-hidden="true">
            <Icon name="maximize-2" size={12} />
            <span>İzle</span>
          </div>
        </div>
      {/if}

      <div class="veil-screen-tile-meta">
        <span class="veil-live-pill" class:compact>CANLI</span>
        <span class="veil-screen-tile-name">
          {isLocal ? 'Senin Yayının' : `${sharerName} · Yayın`}
        </span>
      </div>
    {/if}
  {:else}
    <div class="veil-screen-empty">
      <div class="veil-screen-empty-icon" aria-hidden="true">
        <Icon name="monitor" size={compact ? 22 : 34} />
      </div>
      {#if !compact}
        <p>Ekran paylaşımı başlatılıyor…</p>
      {/if}
    </div>
  {/if}
</div>

<style>
  .veil-screen-share {
    position: relative;
    flex: 1;
    width: 100%;
    height: 100%;
    min-height: 0;
    min-width: 0;
    background: #07090f;
    border-radius: var(--radius-xl, 14px);
    border: 2px solid rgba(255, 255, 255, 0.08);
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    user-select: none;
    transition: border-color 0.16s ease;
  }

  .veil-screen-share.compact {
    border-radius: var(--radius-lg, 10px);
  }

  .veil-screen-share.clickable {
    cursor: pointer;
  }

  .veil-screen-share.clickable:not(.focused):hover {
    border-color: color-mix(in srgb, var(--veil-brand, #7c3aed) 75%, white);
  }

  .veil-screen-share.clickable:focus-visible {
    outline: 2px solid var(--veil-brand, #7c3aed);
    outline-offset: 2px;
  }

  .veil-screen-share.css-fullscreen {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100vh;
    z-index: 9999;
    border-radius: 0;
    border: none;
  }

  .veil-screen-video {
    width: 100%;
    height: 100%;
    background: #000;
    display: block;
  }

  .veil-screen-video.hidden {
    display: none;
  }

  .veil-screen-overlay {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 12px 14px;
    background: linear-gradient(to bottom, rgba(0, 0, 0, 0.78) 0%, rgba(0, 0, 0, 0.25) 68%, transparent 100%);
    pointer-events: none;
    z-index: 10;
    opacity: 0;
    transition: opacity 0.18s ease;
  }

  .veil-screen-share:hover .veil-screen-overlay,
  .veil-screen-share:focus-within .veil-screen-overlay {
    opacity: 1;
  }

  .veil-screen-label {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 5px 11px;
    background: rgba(10, 12, 20, 0.82);
    color: #fff;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: var(--radius-full, 9999px);
    font-size: var(--text-xs, 12px);
    font-weight: 600;
    backdrop-filter: blur(10px);
    pointer-events: auto;
    min-width: 0;
  }

  .veil-screen-label-text {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .veil-live-pill {
    display: inline-flex;
    align-items: center;
    padding: 2px 6px;
    border-radius: 4px;
    background: #ef4444;
    color: #fff;
    font-size: 9px;
    font-weight: 800;
    letter-spacing: 0.06em;
    line-height: 1.1;
    flex-shrink: 0;
  }

  .veil-live-pill.compact {
    font-size: 8px;
    padding: 1px 4px;
  }

  .veil-screen-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    pointer-events: auto;
    flex-wrap: wrap;
    justify-content: flex-end;
  }

  .veil-screen-audio-ctrl {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px 0 0;
    background: rgba(10, 12, 20, 0.82);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: var(--radius-md, 8px);
    backdrop-filter: blur(10px);
  }

  .veil-screen-audio-ctrl .veil-screen-btn {
    border: none;
    background: transparent;
    backdrop-filter: none;
  }

  .veil-screen-vol-slider {
    width: 72px;
    height: 4px;
    accent-color: var(--veil-brand, #7c3aed);
    cursor: pointer;
  }

  .veil-screen-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    background: rgba(10, 12, 20, 0.82);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: var(--radius-md, 8px);
    color: #f1f5f9;
    cursor: pointer;
    backdrop-filter: blur(10px);
    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }

  .veil-screen-btn:hover {
    background: var(--veil-brand, #7c3aed);
    color: #fff;
    border-color: var(--veil-brand, #7c3aed);
  }

  .veil-screen-pill-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 11px;
    background: rgba(10, 12, 20, 0.82);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: var(--radius-md, 8px);
    color: #f1f5f9;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    backdrop-filter: blur(10px);
    transition: background 0.15s ease, border-color 0.15s ease;
    white-space: nowrap;
  }

  .veil-screen-pill-btn:hover {
    background: rgba(255, 255, 255, 0.16);
    border-color: rgba(255, 255, 255, 0.28);
  }

  .veil-screen-pill-btn.active {
    background: var(--veil-brand, #7c3aed);
    border-color: var(--veil-brand, #7c3aed);
    color: #fff;
  }

  .veil-screen-grid-top {
    position: absolute;
    top: 8px;
    right: 8px;
    z-index: 8;
    display: flex;
    align-items: center;
    gap: 6px;
    opacity: 0;
    transition: opacity 0.15s ease;
  }

  .veil-screen-share:hover .veil-screen-grid-top,
  .veil-screen-share:focus-within .veil-screen-grid-top {
    opacity: 1;
  }

  .veil-screen-mini-audio {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border-radius: var(--radius-full, 9999px);
    background: rgba(8, 10, 16, 0.78);
    border: 1px solid rgba(255, 255, 255, 0.16);
    color: #fff;
    cursor: pointer;
  }

  .veil-screen-mini-audio:hover {
    background: var(--veil-brand, #7c3aed);
    border-color: var(--veil-brand, #7c3aed);
  }

  .veil-screen-focus-hint {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 9px;
    border-radius: var(--radius-full, 9999px);
    background: rgba(8, 10, 16, 0.78);
    border: 1px solid rgba(255, 255, 255, 0.16);
    color: #fff;
    font-size: 11px;
    font-weight: 600;
    pointer-events: none;
  }

  .veil-screen-tile-meta {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 10px 7px;
    background: linear-gradient(to top, rgba(0, 0, 0, 0.86) 0%, rgba(0, 0, 0, 0.35) 65%, transparent 100%);
    color: #fff;
    font-size: var(--text-xs, 12px);
    font-weight: 600;
    z-index: 8;
    pointer-events: none;
  }

  .veil-screen-share.compact .veil-screen-tile-meta {
    padding: 4px 6px;
    font-size: 10.5px;
    gap: 5px;
  }

  .veil-screen-tile-name {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.85);
    min-width: 0;
  }

  .veil-screen-empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    color: var(--veil-text-muted, #94a3b8);
    width: 100%;
    font-size: var(--text-xs, 12px);
  }

  .veil-screen-empty p {
    margin: 0;
  }

  .veil-screen-empty-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--veil-brand, #7c3aed);
  }
</style>
