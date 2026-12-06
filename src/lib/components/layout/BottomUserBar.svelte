<script lang="ts">
  import { onMount } from 'svelte';
  import { authStore } from '$lib/stores/auth';
  import { uiStore } from '$lib/stores/ui';
  import { mediaStore } from '$lib/stores/media';
  import { callStore } from '$lib/stores/call';
  import { spaceStore } from '$lib/stores/spaces';
  import { settingsApi } from '$lib/api/tauri';
  import UserStatusMenu from '../ui/UserStatusMenu.svelte';
  import Icon from '$lib/components/ui/Icon.svelte';
  import DevicePopover from '$lib/components/media/DevicePopover.svelte';
  import AudioProcessingControls from '$lib/components/media/AudioProcessingControls.svelte';
  import ScreenShareQualityPopover from '$lib/components/media/ScreenShareQualityPopover.svelte';
  import SoundboardPopover from '$lib/components/media/SoundboardPopover.svelte';
  import { loadScreenShareQuality, type ScreenShareQuality } from '$lib/utils/screenShareQuality';

  type MenuKind = 'mic' | 'output' | 'camera' | 'noise' | 'screen' | 'soundboard' | null;

  const auth = $derived($authStore);
  const ui = $derived($uiStore);
  const media = $derived($mediaStore);
  const spaces = $derived($spaceStore);

  let openMenu = $state<MenuKind>(null);
  let screenQuality = $state<ScreenShareQuality>(loadScreenShareQuality());
  let deviceIds = $state<{ input: string | null; output: string | null; video: string | null }>({
    input: null,
    output: null,
    video: null,
  });

  const noiseOn = $derived(media.activeNoiseSuppression !== 'off');

  const channelName = $derived(
    (function() {
      if (!media.channelId) return 'Ses Kanalı';
      const ch = Object.values(spaces.channelsBySpace).flat().find(c => c.id === media.channelId)
        ?? spaces.dmChannels.find(c => c.id === media.channelId);
      if (ch?.name && ch.name.length === 36 && ch.name.includes('-')) return 'Ses Kanalı';
      return ch?.name ?? 'Ses Kanalı';
    })()
  );

  const pingLabel = $derived(
    media.connectionState === 'reconnecting'
      ? 'yeniden bağlanıyor…'
      : media.connectionState === 'connecting'
        ? 'bağlanıyor…'
        : `${media.latencyMs ?? 20} ms`
  );

  onMount(() => {
    void loadDevices();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') openMenu = null;
    };
    const onPointerDown = (e: MouseEvent) => {
      if (!openMenu) return;
      const target = e.target as Element | null;
      if (!target) return;
      // Clicks inside a popover or on its split-button must never be swallowed.
      if (target.closest('[data-popover-root]')) return;
      if (target.closest('.split-anchor') || target.closest('.sound-anchor')) return;
      openMenu = null;
    };
    const onSettingsUpdated = () => { void loadDevices(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('veilanon:settings-updated', onSettingsUpdated);
    document.addEventListener('mousedown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('veilanon:settings-updated', onSettingsUpdated);
      document.removeEventListener('mousedown', onPointerDown, true);
    };
  });

  async function loadDevices() {
    try {
      const s = await settingsApi.get();
      deviceIds = {
        input: s.inputDeviceId ?? null,
        output: s.outputDeviceId ?? null,
        video: s.videoDeviceId ?? null,
      };
    } catch { /* defaults */ }
  }

  async function pickDevice(kind: 'audioinput' | 'audiooutput' | 'videoinput', deviceId: string) {
    deviceIds = {
      input: kind === 'audioinput' ? deviceId : deviceIds.input,
      output: kind === 'audiooutput' ? deviceId : deviceIds.output,
      video: kind === 'videoinput' ? deviceId : deviceIds.video,
    };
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
    } catch { /* persistence is best effort */ }
    try {
      await mediaStore.switchActiveDevice(kind, deviceId);
    } catch { /* live switch is best effort */ }
  }

  function toggleMenu(menu: Exclude<MenuKind, null>) {
    openMenu = openMenu === menu ? null : menu;
  }

  function navigateToCallChannel() {
    if (!media.channelId) return;
    const dm = spaces.dmChannels.find(d => d.id === media.channelId);
    if (dm) {
      uiStore.navigateDm(dm.id);
    } else {
      for (const spaceId in spaces.channelsBySpace) {
        const ch = spaces.channelsBySpace[spaceId].find(c => c.id === media.channelId);
        if (ch) {
          uiStore.navigate(spaceId, ch.id);
          return;
        }
      }
    }
  }

  async function updateScreenQuality(next: ScreenShareQuality) {
    screenQuality = next;
    await mediaStore.applyScreenShareQuality(next);
  }

  async function toggleScreenShare() {
    try {
      if (media.isScreenSharing) await mediaStore.stopScreenShare();
      else await mediaStore.startScreenShare();
    } catch { /* media store already surfaces the failure */ }
  }
</script>


<div class="veil-bottom-bar" role="region" aria-label="Kullanıcı ve ses paneli">
  <div class="veil-dock-card">
    {#if media.isInCall && media.channelId}
      <!-- 1. Bağlantı durumu -->
      <div class="veil-dock-top">
        <button
          type="button"
          class="veil-dock-conn"
          onclick={navigateToCallChannel}
          title="Görüşme odasına git"
        >
          <span class="veil-dock-conn-icon" aria-hidden="true">
            <Icon name="activity" size={18} />
          </span>
          <span class="veil-dock-conn-text">
            <span class="veil-dock-conn-title">Ses Bağlantısı Kuruldu</span>
            <span class="veil-dock-conn-sub">{channelName} • {pingLabel}</span>
          </span>
        </button>

        <div class="veil-dock-top-actions">
          <button
            type="button"
            class="veil-dock-icon-btn"
            title="Ses ve gürültü engelleme ayarları"
            aria-label="Ses ayarları"
            onclick={() => uiStore.openModal('settings', { tab: 'audio-video' })}
          >
            <Icon name="sliders" size={18} />
          </button>
          <button
            type="button"
            class="veil-dock-icon-btn danger"
            title="Bağlantıyı Kes"
            aria-label="Ses kanalından ayrıl"
            onclick={() => {
              if (mediaStore.getCallPeerId()) void callStore.end();
              else void mediaStore.leaveVoice();
            }}
          >
            <Icon name="phone-off" size={18} />
          </button>
        </div>
      </div>

      <!-- 2. Hızlı aksiyonlar -->
      <div class="veil-dock-actions">
        <div class="split-capsule">
          <button
            type="button"
            class="veil-dock-action"
            class:on={media.isCameraOn}
            title={media.isCameraOn ? 'Kamerayı kapat' : 'Kamerayı aç'}
            aria-pressed={media.isCameraOn}
            onclick={() => mediaStore.toggleCamera()}
          >
            <Icon name={media.isCameraOn ? 'video-off' : 'video'} size={19} />
            <span>Kamera</span>
          </button>
          <div class="split-anchor split-anchor-end">
            <button
              type="button"
              class="split-arrow"
              class:active={openMenu === 'camera'}
              title="Kamera cihazı seç"
              aria-label="Kamera cihazı seç"
              onclick={() => toggleMenu('camera')}
            >
              <Icon name={openMenu === 'camera' ? 'chevron-down' : 'chevron-up'} size={14} />
            </button>
            <DevicePopover
              open={openMenu === 'camera'}
              kind="videoinput"
              currentDeviceId={deviceIds.video}
              onselect={(id) => void pickDevice('videoinput', id)}
              onclose={() => (openMenu = null)}
            />
          </div>
        </div>

        <div class="split-capsule">
          <button
            type="button"
            class="veil-dock-action"
            class:on={media.isScreenSharing}
            title={media.isScreenSharing ? 'Yayını durdur' : 'Ekran paylaş'}
            aria-pressed={media.isScreenSharing}
            onclick={toggleScreenShare}
          >
            <Icon name="monitor" size={19} />
            <span>Ekran</span>
          </button>
          <div class="split-anchor split-anchor-end">
            <button
              type="button"
              class="split-arrow"
              class:active={openMenu === 'screen'}
              title="Yayın kalitesi"
              aria-label="Yayın kalitesi seçenekleri"
              onclick={() => toggleMenu('screen')}
            >
              <Icon name={openMenu === 'screen' ? 'chevron-down' : 'chevron-up'} size={14} />
            </button>
            <ScreenShareQualityPopover
              open={openMenu === 'screen'}
              quality={screenQuality}
              onchange={(q) => void updateScreenQuality(q)}
            />
          </div>
        </div>

        <div class="split-anchor sound-anchor">
          <button
            type="button"
            class="veil-dock-action"
            class:on={noiseOn}
            title="Gürültü engelleme ve ses işleme"
            onclick={() => toggleMenu('noise')}
          >
            <Icon name="mic" size={19} />
            <span>Gürültü</span>
          </button>
          <AudioProcessingControls open={openMenu === 'noise'} />
        </div>

        <div class="split-anchor sound-anchor">
          <button
            type="button"
            class="veil-dock-action"
            data-soundboard-trigger
            class:on={openMenu === 'soundboard'}
            disabled={!media.isInCall}
            title={media.isInCall ? 'Ses tahtası' : 'Ses tahtası için aramaya katıl'}
            aria-expanded={openMenu === 'soundboard'}
            onclick={() => toggleMenu('soundboard')}
          >
            <Icon name="music" size={19} />
            <span>Ses</span>
          </button>
          <SoundboardPopover
            open={openMenu === 'soundboard'}
            align="end"
            onclose={() => (openMenu = null)}
          />
        </div>
      </div>
    {/if}

    <!-- 3. Kullanıcı ve ses kontrolleri -->
    <div class="veil-dock-user">
      <UserStatusMenu
        class="veil-dock-profile"
        name={auth.identity?.displayName ?? 'LD Chat'}
        username={auth.identity?.username ?? ''}
        avatarHash={auth.identity?.avatarHash ?? null}
        presence={ui.presence}
        statusText={media.isInCall ? 'Sesli aramada' : undefined}
        placement="up"
        showLabel
        actions={[
          {
            icon: 'user',
            label: 'Profili Gör',
            onClick: () => uiStore.openModal('user-profile', {
              userId: auth.identity?.id ?? '',
              username: auth.identity?.username ?? '',
              displayName: auth.identity?.displayName ?? '',
              avatarHash: auth.identity?.avatarHash ?? null,
              onlineStatus: ui.presence,
            }),
          },
          {
            icon: 'settings',
            label: 'Ayarlar',
            onClick: () => uiStore.openModal('settings'),
          },
          {
            icon: 'logout',
            label: 'Oturumu Kapat',
            danger: true,
            onClick: async () => {
              const ok = await uiStore.confirm(
                'Bu cihazda oturumu kapatmak istediğine emin misin? Mesajların cihazında şifreli kalır.',
                { title: 'Oturumu Kapat', confirmLabel: 'Kapat', danger: true }
              );
              if (ok) {
                try { await authStore.signOut(); } catch { /* store handles state */ }
              }
            },
          },
        ]}
      />

      <div class="veil-dock-controls">
        <div class="split-capsule compact">
          <button
            class="veil-dock-icon-btn"
            class:muted={media.isMuted}
            title={media.isMuted ? 'Mikrofonu aç' : 'Mikrofonu kapat'}
            aria-label={media.isMuted ? 'Mikrofonu aç' : 'Mikrofonu kapat'}
            aria-pressed={!media.isMuted}
            onclick={() => mediaStore.toggleMute()}
          >
            <Icon name={media.isMuted ? 'mic-off' : 'mic'} size={19} />
          </button>
          <div class="split-anchor">
            <button
              type="button"
              class="split-arrow compact"
              class:active={openMenu === 'mic'}
              title="Mikrofon cihazı seç"
              aria-label="Mikrofon cihazı seç"
              onclick={() => toggleMenu('mic')}
            >
              <Icon name={openMenu === 'mic' ? 'chevron-down' : 'chevron-up'} size={12} />
            </button>
            <DevicePopover
              open={openMenu === 'mic'}
              kind="audioinput"
              currentDeviceId={deviceIds.input}
              onselect={(id) => void pickDevice('audioinput', id)}
              onclose={() => (openMenu = null)}
            />
          </div>
        </div>

        <div class="split-capsule compact">
          <button
            class="veil-dock-icon-btn"
            class:muted={media.isDeafened}
            title={media.isDeafened ? 'Kulaklığı aç' : 'Kulaklığı kapat'}
            aria-label={media.isDeafened ? 'Kulaklığı aç' : 'Kulaklığı kapat'}
            aria-pressed={!media.isDeafened}
            onclick={() => mediaStore.toggleDeafen()}
          >
            <Icon name={media.isDeafened ? 'volume-x' : 'volume'} size={19} />
          </button>
          <div class="split-anchor">
            <button
              type="button"
              class="split-arrow compact"
              class:active={openMenu === 'output'}
              title="Çıkış cihazı seç"
              aria-label="Çıkış cihazı seç"
              onclick={() => toggleMenu('output')}
            >
              <Icon name={openMenu === 'output' ? 'chevron-down' : 'chevron-up'} size={12} />
            </button>
            <DevicePopover
              open={openMenu === 'output'}
              kind="audiooutput"
              currentDeviceId={deviceIds.output}
              onselect={(id) => void pickDevice('audiooutput', id)}
              onclose={() => (openMenu = null)}
            />
          </div>
        </div>

        <span class="veil-dock-divider" aria-hidden="true"></span>
        <button
          class="veil-dock-icon-btn"
          title="Ayarlar"
          aria-label="Ayarlar"
          onclick={() => uiStore.openModal('settings')}
        >
          <Icon name="settings" size={19} />
        </button>
      </div>
    </div>
  </div>
</div>

<style>

  .veil-bottom-bar {
    grid-area: bottom-user;
    display: flex;
    flex-direction: column;
    background: var(--veil-bg-void, #090b0e);
    border-top: 1px solid #1b1f27;
    border-right: 1px solid #1b1f27;
    width: 100%;
    box-sizing: border-box;
    padding: 8px;
  }

  .veil-dock-card {
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    background: #12161e;
    border: 1px solid #222834;
    border-radius: 12px;
    overflow: visible;
  }

  /* ── 1. Bağlantı durumu ─────────────────────────────────────── */
  .veil-dock-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 12px 12px 8px;
  }
  .veil-dock-conn {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    flex: 1;
    background: transparent;
    border: 0;
    padding: 0;
    text-align: left;
    cursor: pointer;
  }
  .veil-dock-conn-icon {
    width: 32px;
    height: 32px;
    border-radius: 8px;
    background: rgba(16, 185, 129, 0.12);
    color: #10b981;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .veil-dock-conn-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 2px;
  }
  .veil-dock-conn-title {
    font-size: 14px;
    font-weight: 600;
    line-height: 1.15;
    color: #10b981;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .veil-dock-conn-sub {
    font-size: 12px;
    color: #9ca3af;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .veil-dock-top-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  /* ── 2. Hızlı aksiyonlar ────────────────────────────────────── */
  .veil-dock-actions {
    display: grid;
    /* 2x2 grid: at 240-280px sidebar width each split capsule keeps a full
       label plus a reserved 24px arrow slot, so nothing can overlap. */
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    padding: 0 12px 12px;
  }
  .veil-dock-action {
    height: 34px;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    padding: 0 6px;
    border: 1px solid transparent;
    border-radius: 8px;
    background: #1c212b;
    color: #d1d5db;
    font-size: 11.5px;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  }
  .veil-dock-action > :global(svg) {
    flex-shrink: 0;
  }
  .veil-dock-action > span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .veil-dock-action:hover {
    background: #252b38;
    color: #ffffff;
  }
  .veil-dock-action.on {
    background: rgba(16, 185, 129, 0.16);
    border-color: rgba(16, 185, 129, 0.55);
    color: #10b981;
  }
  .veil-dock-action:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  /* ── Split button ───────────────────────────────────────────── */
  .split-capsule {
    display: flex;
    align-items: stretch;
    background: #1c212b;
    border-radius: 8px;
    overflow: visible;
    min-width: 0;
  }
  .split-capsule > .veil-dock-action {
    flex: 1 1 auto;
    min-width: 0;
    border-radius: 0;
    background: transparent;
    padding-right: 4px;
  }
  .split-capsule > .veil-dock-action:hover {
    background: #252b38;
  }
  .split-capsule.compact {
    width: auto;
  }
  .split-anchor {
    position: relative;
    display: flex;
    align-items: center;
    flex: 0 0 auto;
  }
  .split-anchor-end {
    border-left: 1px solid #2a3040;
  }
  .split-capsule.compact .split-anchor {
    border-left: 1px solid #2a3040;
  }
  .split-arrow {
    flex: 0 0 24px;
    width: 24px;
    min-width: 24px;
    height: 100%;
    min-height: 32px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    background: transparent;
    color: #9ca3af;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  .split-arrow:hover,
  .split-arrow.active {
    background: #252b38;
    color: #10b981;
  }
  .split-arrow.compact {
    width: 18px;
    min-width: 18px;
    flex: 0 0 18px;
  }
  .sound-anchor {
    display: flex;
    align-items: stretch;
    position: relative;
  }
  .sound-anchor > .veil-dock-action {
    flex: 1 1 auto;
    min-width: 0;
  }

  /* ── 3. Kullanıcı & ses kontrolleri ─────────────────────────── */
  .veil-dock-user {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px;
    background: #0e1117;
    border-top: 1px solid #1e232d;
    border-radius: 0 0 12px 12px;
  }
  .veil-dock-controls {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .veil-dock-divider {
    width: 1px;
    height: 18px;
    margin: 0 2px;
    background: #232934;
  }

  .veil-dock-icon-btn {
    width: 32px;
    height: 32px;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: 0;
    color: #d1d5db;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  .veil-dock-icon-btn:hover {
    background: #1e2430;
    color: #ffffff;
  }

  .veil-dock-icon-btn.danger:hover {
    background: rgba(220, 38, 38, 0.18);
    color: #fca5a5;
  }
  .veil-dock-icon-btn.muted {
    background: #2a1619;
    color: #f87171;
  }
  .veil-dock-icon-btn.muted:hover {
    background: #351b1f;
    color: #fca5a5;
  }

  /* UserStatusMenu tetikleyicisi dock içinde */
  .veil-dock-user :global(.veil-status-trigger) {
    padding: 0;
    gap: 9px;
    min-width: 0;
  }
  .veil-dock-user :global(.veil-status-trigger .veil-avatar-md) {
    width: 36px;
    height: 36px;
    flex-shrink: 0;
  }
  .veil-dock-user :global(.veil-status-trigger-label .veil-user-name) {
    font-size: 14.5px;
    font-weight: 600;
    line-height: 1.2;
    color: #ffffff;
  }
  .veil-dock-user :global(.veil-status-trigger-sub) {
    font-size: 12px;
    line-height: 1.25;
    color: #9ca3af;
  }
</style>
