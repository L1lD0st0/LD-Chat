<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import type { Room, RemoteParticipant } from 'livekit-client';
  import { RoomEvent, Track } from 'livekit-client';
  import { mediaStore } from '$lib/stores/media';
  import { spaceStore } from '$lib/stores/spaces';
  import { uiStore } from '$lib/stores/ui';
  import { channelNameFor } from '$lib/utils/channel';
  import Icon from '../ui/Icon.svelte';
  import ParticipantGrid, { type ScreenShareEntry } from './ParticipantGrid.svelte';
  import E2eeCallBadge from './E2eeCallBadge.svelte';
  import DevicePopover from './DevicePopover.svelte';
  import AudioProcessingControls from './AudioProcessingControls.svelte';
  import ScreenShareQualityPopover from './ScreenShareQualityPopover.svelte';
  import SoundboardPopover from './SoundboardPopover.svelte';
  import WatchTogether from './WatchTogether.svelte';
  import { initSoundboard } from '$lib/stores/soundboard';
  import {
    loadScreenShareQuality,
    saveScreenShareQuality,
    type ScreenShareQuality,
  } from '$lib/utils/screenShareQuality';
  import { callStore } from '$lib/stores/call';
  import { settingsApi } from '$lib/api/tauri';

  let { hideTopbar = false }: { hideTopbar?: boolean } = $props();

  const media = $derived($mediaStore);
  const spaces = $derived($spaceStore);
  const ui = $derived($uiStore);

  const resolvedChannelName = $derived(
    (function() {
      const name = channelNameFor(spaces.channelsBySpace, spaces.dmChannels, ui.activeSpaceId, media.channelId);
      if (name && name.length === 36 && name.includes('-')) return 'Ses Kanalı';
      return name || 'Ses Kanalı';
    })()
  );

  let containerEl = $state<HTMLDivElement | null>(null);
  let room = $state<Room | null>(null);
  let remotes = $state<RemoteParticipant[]>([]);
  let screenQuality = $state<ScreenShareQuality>(loadScreenShareQuality());
  let audioPopOpen = $state(false);
  let masterVolume = $state(Math.round(mediaStore.getMasterVolume() * 100));
  let deviceMenu = $state<'mic' | 'output' | 'camera' | 'screen' | 'soundboard' | null>(null);
  let watchOpen = $state(false);
  let deviceIds = $state<{ input: string | null; output: string | null; video: string | null }>({
    input: null,
    output: null,
    video: null,
  });

  // Discord-style focus & fullscreen stage state
  let focusedTileId = $state<string | null>(null);
  let hideOthers = $state(false);
  let isNativeFullscreen = $state(false);
  let isCssFullscreen = $state(false);
  let fsChromeVisible = $state(true);
  let fsIdleTimer: ReturnType<typeof setTimeout> | null = null;

  const isFullscreen = $derived(isNativeFullscreen || isCssFullscreen);

  // Track revision counter bumped on LiveKit room events so derived screenShares stays reactive.
  let trackRevCounter = 0;
  let trackRev = $state(0);
  let wiredRoom: Room | null = null;

  function syncParticipantsAndTracks() {
    const r = mediaStore.getRoom();
    if (r !== wiredRoom) {
      room = r;
    }
    if (!r) {
      remotes = [];
      trackRev = ++trackRevCounter;
      return;
    }
    remotes = Array.from(r.remoteParticipants.values());
    trackRev = ++trackRevCounter;
  }

  $effect(() => {
    void media.connectionState;
    void media.participants;
    void media.isScreenSharing;
    void media.isCameraOn;

    const currentRoom = mediaStore.getRoom();
    if (currentRoom !== wiredRoom) {
      wiredRoom = currentRoom;
      room = currentRoom;
    }

    syncParticipantsAndTracks();
  });

  $effect(() => {
    const r = room;
    if (!r) return;

    const onRoomUpdate = () => {
      syncParticipantsAndTracks();
    };

    r.on(RoomEvent.ParticipantConnected, onRoomUpdate);
    r.on(RoomEvent.ParticipantDisconnected, onRoomUpdate);
    r.on(RoomEvent.TrackPublished, onRoomUpdate);
    r.on(RoomEvent.TrackUnpublished, onRoomUpdate);
    r.on(RoomEvent.TrackSubscribed, onRoomUpdate);
    r.on(RoomEvent.TrackUnsubscribed, onRoomUpdate);
    r.on(RoomEvent.TrackMuted, onRoomUpdate);
    r.on(RoomEvent.TrackUnmuted, onRoomUpdate);
    r.on(RoomEvent.LocalTrackPublished, onRoomUpdate);
    r.on(RoomEvent.LocalTrackUnpublished, onRoomUpdate);
    r.on(RoomEvent.ConnectionStateChanged, onRoomUpdate);

    return () => {
      r.off(RoomEvent.ParticipantConnected, onRoomUpdate);
      r.off(RoomEvent.ParticipantDisconnected, onRoomUpdate);
      r.off(RoomEvent.TrackPublished, onRoomUpdate);
      r.off(RoomEvent.TrackUnpublished, onRoomUpdate);
      r.off(RoomEvent.TrackSubscribed, onRoomUpdate);
      r.off(RoomEvent.TrackUnsubscribed, onRoomUpdate);
      r.off(RoomEvent.TrackMuted, onRoomUpdate);
      r.off(RoomEvent.TrackUnmuted, onRoomUpdate);
      r.off(RoomEvent.LocalTrackPublished, onRoomUpdate);
      r.off(RoomEvent.LocalTrackUnpublished, onRoomUpdate);
      r.off(RoomEvent.ConnectionStateChanged, onRoomUpdate);
    };
  });

  const activeScreenShares = $derived.by((): ScreenShareEntry[] => {
    void trackRev;
    const list: ScreenShareEntry[] = [];

    if (media.isScreenSharing && room?.localParticipant) {
      list.push({
        tileId: 's:local',
        participant: room.localParticipant,
        isLocal: true,
        identity: room.localParticipant.identity || 'local',
      });
    }

    for (const p of remotes) {
      const pub = p.getTrackPublication(Track.Source.ScreenShare);
      if (pub && pub.isSubscribed && !pub.isMuted && pub.track) {
        const identity = p.identity || p.sid;
        list.push({
          tileId: `s:${identity}`,
          participant: p,
          isLocal: false,
          identity,
        });
      }
    }

    return list;
  });

  const participantCount = $derived(Math.max(1, remotes.length + 1));

  const validTileIds = $derived.by(() => {
    const ids = new Set<string>();
    ids.add('p:local');
    for (const p of remotes) {
      ids.add(`p:${p.identity || p.sid}`);
    }
    for (const s of activeScreenShares) {
      ids.add(s.tileId);
    }
    return ids;
  });

  const isFocused = $derived(focusedTileId !== null && validTileIds.has(focusedTileId));
  const otherTileCount = $derived(isFocused ? Math.max(0, validTileIds.size - 1) : 0);

  $effect(() => {
    if (focusedTileId !== null && !validTileIds.has(focusedTileId)) {
      focusedTileId = null;
      hideOthers = false;
    }
  });

  function clearFsIdleTimer() {
    if (fsIdleTimer) {
      clearTimeout(fsIdleTimer);
      fsIdleTimer = null;
    }
  }

  function bumpFullscreenChrome() {
    if (!isFullscreen) {
      fsChromeVisible = true;
      clearFsIdleTimer();
      return;
    }
    fsChromeVisible = true;
    clearFsIdleTimer();
    fsIdleTimer = setTimeout(() => {
      // Keep the dock/chrome up while a device/menu popover is still open, no
      // matter which dock button it belongs to.
      if (isFullscreen && !audioPopOpen && !deviceMenu) {
        fsChromeVisible = false;
      }
    }, 2600);
  }

  $effect(() => {
    const popoverOpen = !!(deviceMenu || audioPopOpen);
    if (!isFullscreen) {
      clearFsIdleTimer();
      fsChromeVisible = true;
      return;
    }
    if (popoverOpen) {
      // Opening a popover cancels the idle countdown; closing it restarts it.
      clearFsIdleTimer();
      fsChromeVisible = true;
      return;
    }
    bumpFullscreenChrome();
  });

  function focusTile(tileId: string) {
    focusedTileId = tileId;
  }

  function exitFocus() {
    focusedTileId = null;
    hideOthers = false;
  }

  function toggleHideOthers() {
    if (!isFocused) return;
    hideOthers = !hideOthers;
  }

  export async function toggleFullscreen() {
    if (!containerEl) return;
    if (isNativeFullscreen || isCssFullscreen) {
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      isCssFullscreen = false;
      return;
    }

    try {
      if (typeof containerEl.requestFullscreen === 'function') {
        await containerEl.requestFullscreen();
        if (document.fullscreenElement !== containerEl) {
          isCssFullscreen = true;
        }
      } else {
        isCssFullscreen = true;
      }
    } catch {
      isCssFullscreen = true;
    }
  }

  function applyMasterVolume(val: number) {
    masterVolume = val;
    mediaStore.setMasterVolume(val / 100);
  }

  onMount(() => {
    syncParticipantsAndTracks();
    void loadDeviceIds();
    // Receiving soundboard sounds must work even if the popover was never opened.
    initSoundboard();

    const onFullscreenChange = () => {
      isNativeFullscreen = !!containerEl && document.fullscreenElement === containerEl;
      if (isNativeFullscreen) {
        isCssFullscreen = false;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'f' || e.key === 'F') {
        if (e.ctrlKey || e.metaKey || e.altKey || $uiStore.openModal) return;
        const el = e.target as HTMLElement | null;
        const tag = el?.tagName?.toLowerCase();
        if (el?.isContentEditable || (tag && ['input', 'textarea', 'select'].includes(tag))) return;
        e.preventDefault();
        void toggleFullscreen();
        return;
      }
      if (e.key === 'Escape') {
        if (audioPopOpen) { audioPopOpen = false; return; }
        if (deviceMenu) { deviceMenu = null; return; }
        if (watchOpen) { watchOpen = false; return; }
        if (document.fullscreenElement) { void document.exitFullscreen().catch(() => {}); return; }
        if (isCssFullscreen) {
          e.preventDefault();
          isCssFullscreen = false;
        }
      }
    };

    const onPointerDown = (e: MouseEvent) => {
      if (!deviceMenu) return;
      const target = e.target as Element | null;
      if (!target) return;
      if (target.closest('[data-popover-root]')) return;
      if (target.closest('.ld-dock-anchor')) return;
      deviceMenu = null;
    };

    const onSettingsUpdated = () => { void loadDeviceIds(); };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('veilanon:settings-updated', onSettingsUpdated);
    document.addEventListener('mousedown', onPointerDown, true);

    return () => {
      clearFsIdleTimer();
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('veilanon:settings-updated', onSettingsUpdated);
      document.removeEventListener('mousedown', onPointerDown, true);
    };
  });

  async function loadDeviceIds() {
    try {
      const s = await settingsApi.get();
      deviceIds = {
        input: s.inputDeviceId ?? null,
        output: s.outputDeviceId ?? null,
        video: s.videoDeviceId ?? null,
      };
      const outVol = (s as { outputVolume?: number }).outputVolume;
      if (outVol !== undefined) {
        const clampedVol = Math.min(100, Math.max(0, Math.round(outVol)));
        masterVolume = clampedVol;
        mediaStore.setMasterVolume(clampedVol / 100);
      }
    } catch { /* defaults */ }
  }

  async function pickDevice(kind: 'audioinput' | 'audiooutput' | 'videoinput', deviceId: string) {
    deviceIds = {
      input: kind === 'audioinput' ? deviceId : deviceIds.input,
      output: kind === 'audiooutput' ? deviceId : deviceIds.output,
      video: kind === 'videoinput' ? deviceId : deviceIds.video,
    };
    // Persist FIRST: mediaStore.switchActiveDevice re-reads settings through
    // loadAudioOpts(), so switching before the save made it read the old device
    // and could unmute/enable fallback capture with the previous constraints.
    try {
      const s = await settingsApi.get();
      const patch =
        kind === 'audioinput'
          ? { inputDeviceId: deviceId }
          : kind === 'audiooutput'
            ? { outputDeviceId: deviceId }
            : { videoDeviceId: deviceId };
      await settingsApi.update({ ...s, ...patch });
      window.dispatchEvent(new CustomEvent('veilanon:settings-updated'));
    } catch { /* persistence best effort */ }
    try {
      await mediaStore.switchActiveDevice(kind, deviceId);
    } catch { /* best effort */ }
  }

  async function updateScreenQuality(next: ScreenShareQuality) {
    screenQuality = next;
    // Persist even when not currently sharing: the next share must start with
    // this preset instead of silently keeping the previous one.
    saveScreenShareQuality(next);
    if (media.isScreenSharing) await mediaStore.applyScreenShareQuality(next);
  }

  async function toggleScreenShareDirect() {
    if (media.isScreenSharing) {
      await mediaStore.stopScreenShare();
    } else {
      await mediaStore.startScreenShare();
    }
  }

  function toggleDeviceMenu(menu: 'mic' | 'output' | 'camera' | 'screen' | 'soundboard') {
    deviceMenu = deviceMenu === menu ? null : menu;
  }

  onDestroy(() => {
    clearFsIdleTimer();
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="veil-video-call"
  class:is-fullscreen={isFullscreen}
  class:css-fullscreen={isCssFullscreen}
  class:is-focused={isFocused}
  class:fs-chrome-hidden={isFullscreen && !fsChromeVisible}
  bind:this={containerEl}
  onmousemove={bumpFullscreenChrome}
  onmousedown={bumpFullscreenChrome}
  role="region"
  aria-label="Görüntülü görüşme"
>
  <!-- Top Bar (Shown in DM/floating stage or fullscreen; hidden inside voice channels where ChatView provides the single 48px header) -->
  {#if (!hideTopbar || isFullscreen) && !(isFullscreen && isFocused)}
    <header class="veil-vc-topbar">
      <div class="veil-vc-topbar-left">
        <span class="veil-vc-room">
          <Icon name="volume" size={14} />
          <span class="veil-vc-room-title">{resolvedChannelName}</span>
          <span class="veil-vc-count">• {participantCount} kişi</span>
          {#if activeScreenShares.length > 0}
            <span class="veil-vc-live-count">• {activeScreenShares.length} yayın</span>
          {/if}
        </span>
        <E2eeCallBadge />
      </div>

      <div class="veil-vc-topbar-right">
        {#if isFocused}
          {#if otherTileCount > 0}
            <button
              type="button"
              class="veil-topbar-pill-btn"
              class:active={hideOthers}
              onclick={toggleHideOthers}
              title={hideOthers ? 'Diğer Katılımcıları Göster' : 'Diğer Katılımcıları Gizle'}
              aria-label={hideOthers ? 'Diğer katılımcıları göster' : 'Diğer katılımcıları gizle'}
              aria-pressed={hideOthers}
            >
              <Icon name={hideOthers ? 'eye' : 'eye-off'} size={13} />
              <span>{hideOthers ? `Katılımcıları Göster (${otherTileCount})` : 'Diğerlerini Gizle'}</span>
            </button>
          {/if}

          <button
            type="button"
            class="veil-topbar-pill-btn"
            onclick={exitFocus}
            title="Odaktan Çık (Eşit Görünüm)"
            aria-label="Odaktan çık"
          >
            <Icon name="grid" size={13} />
            <span>Odaktan Çık</span>
          </button>
        {/if}

      </div>
    </header>
  {/if}

  <!-- Main Unified Discord Call & Stream Stage -->
  <main class="veil-vc-content">
    {#if watchOpen}
      <WatchTogether onclose={() => (watchOpen = false)} />
    {/if}
    <div class="veil-vc-grid">
      <ParticipantGrid
        participants={remotes}
        localParticipant={room?.localParticipant ?? null}
        screenShares={activeScreenShares}
        {room}
        focusedTileId={isFocused ? focusedTileId : null}
        {hideOthers}
        {isFullscreen}
        onFocusTile={focusTile}
        onExitFocus={exitFocus}
        onToggleHideOthers={toggleHideOthers}
        onToggleFullscreen={toggleFullscreen}
      />
    </div>
  </main>


  <!-- Floating Matte Controls Dock -->
  <div class="veil-vc-dock-wrap">
    <div class="ld-voice-dock" role="toolbar" aria-label="Arama kontrolleri">
      <!-- Mic split (toggle + device picker) -->
      <div class="ld-dock-split">
        <button
          type="button"
          class="ld-dock-btn"
          class:muted={media.isMuted}
          class:speaking={media.isSpeaking && !media.isMuted}
          onclick={() => mediaStore.toggleMute()}
          title={media.isMuted ? 'Mikrofonu Aç' : 'Mikrofonu Kapat'}
          aria-label={media.isMuted ? 'Mikrofonu aç' : 'Mikrofonu kapat'}
          aria-pressed={!media.isMuted}
        >
          <Icon name={media.isMuted ? 'mic-off' : 'mic'} size={18} />
        </button>
        <div class="ld-dock-anchor">
          <button
            type="button"
            class="ld-dock-arrow"
            class:active={deviceMenu === 'mic'}
            title="Mikrofon cihazı seç"
            aria-label="Mikrofon cihazı seç"
            onclick={() => toggleDeviceMenu('mic')}
          >
            <Icon name={deviceMenu === 'mic' ? 'chevron-down' : 'chevron-up'} size={12} />
          </button>
          <DevicePopover
            open={deviceMenu === 'mic'}
            kind="audioinput"
            currentDeviceId={deviceIds.input}
            onselect={(id) => void pickDevice('audioinput', id)}
            onclose={() => (deviceMenu = null)}
          />
        </div>
      </div>

      <!-- Deafen Toggle -->
      <div class="ld-dock-split">
        <button
          type="button"
          class="ld-dock-btn"
          class:muted={media.isDeafened}
          onclick={() => mediaStore.toggleDeafen()}
          title={media.isDeafened ? 'Kulaklığı Aç' : 'Kulaklığı Kapat'}
          aria-label={media.isDeafened ? 'Kulaklığı aç' : 'Kulaklığı kapat'}
          aria-pressed={!media.isDeafened}
        >
          <Icon name={media.isDeafened ? 'volume-x' : 'volume'} size={18} />
        </button>
        <div class="ld-dock-anchor">
          <button
            type="button"
            class="ld-dock-arrow"
            class:active={deviceMenu === 'output'}
            title="Çıkış cihazı seç"
            aria-label="Çıkış cihazı seç"
            onclick={() => toggleDeviceMenu('output')}
          >
            <Icon name={deviceMenu === 'output' ? 'chevron-down' : 'chevron-up'} size={12} />
          </button>
          <DevicePopover
            open={deviceMenu === 'output'}
            kind="audiooutput"
            currentDeviceId={deviceIds.output}
            onselect={(id) => void pickDevice('audiooutput', id)}
            onclose={() => (deviceMenu = null)}
          />
        </div>
      </div>

      <!-- Camera split (toggle + device picker) -->
      <div class="ld-dock-split">
        <button
          type="button"
          class="ld-dock-btn"
          class:feature-on={media.isCameraOn}
          class:muted={!media.isCameraOn}
          onclick={() => mediaStore.toggleCamera()}
          title={media.isCameraOn ? 'Kamerayı Kapat' : 'Kamerayı Aç'}
          aria-label="Kamerayı aç/kapat"
          aria-pressed={media.isCameraOn}
        >
          <Icon name={media.isCameraOn ? 'camera' : 'camera-off'} size={18} />
        </button>
        <div class="ld-dock-anchor">
          <button
            type="button"
            class="ld-dock-arrow"
            class:active={deviceMenu === 'camera'}
            title="Kamera cihazı seç"
            aria-label="Kamera cihazı seç"
            onclick={() => toggleDeviceMenu('camera')}
          >
            <Icon name={deviceMenu === 'camera' ? 'chevron-down' : 'chevron-up'} size={12} />
          </button>
          <DevicePopover
            open={deviceMenu === 'camera'}
            kind="videoinput"
            currentDeviceId={deviceIds.video}
            onselect={(id) => void pickDevice('videoinput', id)}
            onclose={() => (deviceMenu = null)}
          />
        </div>
      </div>

      <!-- Screen split (one-click share + quality popover) -->
      <div class="ld-dock-split">
        <button
          type="button"
          class="ld-dock-btn"
          class:feature-on={media.isScreenSharing}
          onclick={() => void toggleScreenShareDirect()}
          title={media.isScreenSharing ? 'Ekran Paylaşımını Durdur' : 'Ekran Paylaş'}
          aria-label="Ekran paylaşımını aç/kapat"
          aria-pressed={media.isScreenSharing}
        >
          <Icon name="monitor" size={18} />
        </button>
        <div class="ld-dock-anchor">
          <button
            type="button"
            class="ld-dock-arrow"
            class:active={deviceMenu === 'screen'}
            title="Yayın kalitesi"
            aria-label="Yayın kalitesi seçenekleri"
            onclick={() => toggleDeviceMenu('screen')}
          >
            <Icon name={deviceMenu === 'screen' ? 'chevron-down' : 'chevron-up'} size={12} />
          </button>
          <ScreenShareQualityPopover
            open={deviceMenu === 'screen'}
            quality={screenQuality}
            onchange={(q) => void updateScreenQuality(q)}
          />
        </div>
      </div>

      <!-- Soundboard -->
      <div class="ld-dock-anchor ld-dock-anchor-bare">
        <button
          type="button"
          class="ld-dock-btn"
          data-soundboard-trigger
          class:feature-on={deviceMenu === 'soundboard'}
          disabled={!media.isInCall}
          onclick={() => toggleDeviceMenu('soundboard')}
          title={media.isInCall ? 'Ses Tahtası' : 'Ses tahtası için aramaya katıl'}
          aria-label="Ses tahtası"
          aria-expanded={deviceMenu === 'soundboard'}
        >
          <Icon name="music" size={18} />
        </button>
        <SoundboardPopover
          open={deviceMenu === 'soundboard'}
          align="center"
          onclose={() => (deviceMenu = null)}
        />
      </div>

      <!-- Watch Together -->
      <button
        type="button"
        class="ld-dock-btn"
        class:feature-on={watchOpen}
        disabled={!media.isInCall}
        onclick={() => (watchOpen = !watchOpen)}
        title="Birlikte İzle"
        aria-label="Birlikte izle"
        aria-pressed={watchOpen}
      >
        <Icon name="film" size={18} />
      </button>

      <!-- Master Volume Popover -->
      <div class="veil-vc-popover-wrap">
        <button
          type="button"
          class="ld-dock-btn"
          class:feature-on={audioPopOpen}
          onclick={() => (audioPopOpen = !audioPopOpen)}
          title="Ses Düzeyi & Ayarları"
          aria-label="Ses düzeyi ve ayarları"
        >
          <Icon name="sliders" size={17} />
        </button>

        {#if audioPopOpen}
          <div class="veil-audio-pop-backdrop" onclick={() => (audioPopOpen = false)} aria-hidden="true"></div>
          <div class="veil-audio-pop" role="dialog" aria-label="Genel ses düzeyi">
            <div class="veil-audio-pop-header">
              <span class="veil-audio-pop-title">Genel Ses Düzeyi</span>
              <span class="veil-audio-pop-val">%{masterVolume}</span>
            </div>
            <div class="veil-audio-pop-row">
              <Icon name={masterVolume === 0 ? 'volume-x' : 'volume'} size={15} />
              <input
                type="range"
                min="0"
                max="100"
                value={masterVolume}
                oninput={(e) => applyMasterVolume(Number((e.target as HTMLInputElement).value))}
                class="veil-slider"
                aria-label="Genel ses düzeyi"
              />
            </div>
            <div class="veil-audio-pop-processing">
              <AudioProcessingControls open={audioPopOpen} inline />
            </div>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              style="width:100%; font-size: var(--text-xs); margin-top:4px;"
              onclick={() => { audioPopOpen = false; uiStore.openModal('settings', { tab: 'audio-video' }); }}
            >
              <Icon name="settings" size={13} />
              Gelişmiş Ses Ayarları
            </button>
          </div>
        {/if}
      </div>

      <!-- Contextual Hide/Show Others button -->
      {#if isFocused && otherTileCount > 0}
        <button
          type="button"
          class="ld-dock-btn"
          class:feature-on={hideOthers}
          onclick={toggleHideOthers}
          title={hideOthers ? 'Diğer Katılımcıları Göster' : 'Diğer Katılımcıları Gizle'}
          aria-label={hideOthers ? 'Diğer katılımcıları göster' : 'Diğer katılımcıları gizle'}
          aria-pressed={hideOthers}
        >
          <Icon name={hideOthers ? 'eye' : 'eye-off'} size={17} />
        </button>
      {/if}


      <span class="ld-dock-divider" aria-hidden="true"></span>

      <!-- Single true-fullscreen control -->
      <button
        type="button"
        class="ld-dock-btn"
        onclick={() => void toggleFullscreen()}
        title={isFullscreen ? 'Tam Ekrandan Çık (F)' : 'Tam Ekran (F)'}
        aria-label={isFullscreen ? 'Tam ekrandan çık' : 'Tam ekran'}
      >
        <Icon name={isFullscreen ? 'minimize-2' : 'maximize-2'} size={17} />
      </button>

      <!-- Disconnect / End Call Button (sole solid red button) -->
      <button
        type="button"
        class="ld-dock-btn end-call"
        onclick={() => callStore.end()}
        title="Aramayı Bitir"
        aria-label="Sesli aramadan ayrıl"
      >
        <Icon name="phone-off" size={18} />
      </button>
    </div>
  </div>

</div>

<style>
  .ld-dock-split {
    display: inline-flex;
    align-items: stretch;
    background: #1c212b;
    border: 1px solid #252b36;
    border-radius: 10px;
    overflow: visible;
  }
  .ld-dock-split .ld-dock-btn {
    border: 0;
    border-radius: 10px 0 0 10px;
    background: transparent;
  }
  .ld-dock-split .ld-dock-btn:hover {
    background: #252b38;
  }
  .ld-dock-anchor {
    position: relative;
    display: flex;
    align-items: stretch;
    border-left: 1px solid #2a3040;
  }
  .ld-dock-anchor-bare {
    border-left: 0;
  }
  .ld-dock-arrow {
    width: 20px;
    min-height: 30px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: 0 10px 10px 0;
    background: transparent;
    color: #9ca3af;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  .ld-dock-arrow:hover,
  .ld-dock-arrow.active {
    background: #252b38;
    color: #10b981;
  }

  .veil-vc-dock-wrap {
    z-index: var(--z-popover);
  }
  .veil-audio-pop-processing {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid #1e232d;
  }

  .veil-video-call {
    display: flex;
    flex-direction: column;
    height: 100%;
    width: 100%;
    min-height: 0;
    min-width: 0;
    background: #0b0d11;
    position: relative;
    overflow: hidden;
  }

  .veil-video-call.css-fullscreen {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100vh;
    z-index: var(--z-modal);
  }

  .veil-vc-topbar {
    height: 48px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 0 16px;
    border-bottom: 1px solid #191d26;
    background: #0b0d11;
    flex-shrink: 0;
    z-index: var(--z-dock);
    transition: opacity 0.2s ease, transform 0.2s ease;
  }

  .veil-video-call.is-fullscreen .veil-vc-topbar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    background: linear-gradient(to bottom, rgba(11, 13, 17, 0.9) 0%, rgba(11, 13, 17, 0.35) 75%, transparent 100%);
    border-bottom: none;
  }

  .veil-video-call.is-fullscreen.fs-chrome-hidden .veil-vc-topbar {
    opacity: 0;
    pointer-events: none;
    transform: translateY(-6px);
  }

  .veil-video-call.is-fullscreen:not(.fs-chrome-hidden) :global(.veil-focus-overlay),
  .veil-video-call.is-fullscreen:not(.fs-chrome-hidden) :global(.veil-screen-overlay) {
    opacity: 1;
  }

  .veil-video-call.is-fullscreen.fs-chrome-hidden :global(.veil-focus-overlay),
  .veil-video-call.is-fullscreen.fs-chrome-hidden :global(.veil-screen-overlay),
  .veil-video-call.is-fullscreen.fs-chrome-hidden :global(.veil-reveal-others-pill) {
    opacity: 0 !important;
    pointer-events: none !important;
  }

  .veil-video-call.is-fullscreen.fs-chrome-hidden .veil-vc-content {
    cursor: none;
  }

  .veil-vc-topbar-left {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  .veil-vc-topbar-right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .veil-vc-room {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 13.5px;
    font-weight: 600;
    color: #f3f4f6;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .veil-vc-count {
    color: #6b7280;
    font-weight: 500;
    font-size: 12px;
  }

  .veil-vc-live-count {
    color: #f87171;
    font-weight: 600;
    font-size: 12px;
  }

  .veil-topbar-pill-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 10px;
    border-radius: 6px;
    border: 1px solid #222732;
    background: #14181f;
    color: #9ca3af;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
    white-space: nowrap;
  }

  .veil-topbar-pill-btn:hover {
    color: #f3f4f6;
    border-color: #323946;
    background: #1a1f28;
  }

  .veil-topbar-pill-btn.active {
    background: #f3f4f6;
    border-color: #f3f4f6;
    color: #0b0d11;
  }

  .veil-vc-content {
    flex: 1;
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    width: 100%;
    height: auto;
    position: relative;
    overflow: hidden;
  }

  .veil-video-call.is-fullscreen .veil-vc-grid { padding-bottom: 88px; }
  .veil-vc-grid {
    flex: 1;
    min-height: 0;
    min-width: 0;
    display: flex;
    width: 100%;
  }

  .veil-vc-dock-wrap {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 6px 16px 16px;
    z-index: var(--z-popover);
    transition: opacity 0.2s ease, transform 0.2s ease;
  }

  .veil-video-call.is-fullscreen .veil-vc-dock-wrap {
    position: absolute;
    bottom: 16px;
    left: 0;
    right: 0;
    margin: 0 auto;
    width: fit-content;
    max-width: calc(100vw - 24px);
    padding: 0;
  }

  .veil-video-call.is-fullscreen.fs-chrome-hidden .veil-vc-dock-wrap {
    opacity: 0;
    pointer-events: none;
  }

  /* Centered Matte Floating Control Capsule */
  .ld-voice-dock {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    background: #14181f;
    border: 1px solid #252b36;
    border-radius: 16px;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.48);
  }

  .ld-dock-btn {
    width: 40px;
    height: 40px;
    border-radius: 10px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: #1d222b;
    color: #e5e7eb;
    border: 1px solid #282f3c;
    cursor: pointer;
    transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }

  .ld-dock-btn:hover {
    background: #262c38;
    border-color: #343d4e;
    color: #ffffff;
  }

  .ld-dock-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .ld-dock-btn.speaking {
    border-color: #10b981;
  }

  /* Active feature (camera on, screen share on): crisp high-contrast light pill */
  .ld-dock-btn.feature-on {
    background: #f3f4f6;
    color: #0b0d11;
    border-color: #f3f4f6;
  }

  .ld-dock-btn.feature-on:hover {
    background: #ffffff;
    border-color: #ffffff;
    color: #0b0d11;
  }

  /* Muted / disabled: matte dark crimson tint */
  .ld-dock-btn.muted {
    background: #2a1619;
    color: #f87171;
    border-color: #452026;
  }

  .ld-dock-btn.muted:hover {
    background: #351b1f;
    border-color: #592830;
    color: #fca5a5;
  }

  .ld-dock-divider {
    width: 1px;
    height: 24px;
    background: #252b36;
    margin: 0 2px;
    flex-shrink: 0;
  }

  /* Sole solid red button: End Call */
  .ld-dock-btn.end-call {
    background: #dc2626;
    border-color: #dc2626;
    color: #ffffff;
  }

  .ld-dock-btn.end-call:hover {
    background: #b91c1c;
    border-color: #b91c1c;
    color: #ffffff;
  }

  .veil-vc-popover-wrap {
    position: relative;
    display: inline-flex;
  }

  .veil-audio-pop-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
  }

  .veil-audio-pop {
    position: absolute;
    bottom: 54px;
    left: 50%;
    transform: translateX(-50%);
    width: 240px;
    background: #14181f;
    border: 1px solid #252b36;
    border-radius: 12px;
    padding: 12px 14px;
    box-shadow: 0 16px 36px rgba(0, 0, 0, 0.6);
    z-index: var(--z-modal);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .veil-audio-pop-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .veil-audio-pop-title {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #6b7280;
  }

  .veil-audio-pop-val {
    font-family: var(--font-mono);
    font-size: 11.5px;
    font-weight: 600;
    color: #f3f4f6;
    font-variant-numeric: tabular-nums;
  }

  .veil-audio-pop-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: #9ca3af;
  }

  .veil-audio-pop-row .veil-slider {
    flex: 1;
    height: 4px;
    accent-color: #10b981;
    border-radius: 9999px;
    cursor: pointer;
  }

  @media (max-width: 720px) {
    .veil-topbar-pill-btn span {
      display: none;
    }
    .ld-voice-dock {
      gap: 6px;
      padding: 6px 10px;
    }
    .ld-dock-btn {
      width: 36px;
      height: 36px;
    }
  }
</style>
