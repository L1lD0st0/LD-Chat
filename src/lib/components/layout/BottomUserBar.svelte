<script lang="ts">
  import { authStore } from '$lib/stores/auth';
  import { uiStore } from '$lib/stores/ui';
  import { mediaStore } from '$lib/stores/media';
  import { spaceStore } from '$lib/stores/spaces';
  import UserStatusMenu from '../ui/UserStatusMenu.svelte';
  import Icon from '$lib/components/ui/Icon.svelte';

  const auth = $derived($authStore);
  const ui = $derived($uiStore);
  const media = $derived($mediaStore);
  const spaces = $derived($spaceStore);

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

  async function toggleScreenShare() {
    try {
      if (media.isScreenSharing) {
        await mediaStore.stopScreenShare();
      } else {
        await mediaStore.startScreenShare();
      }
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
            onclick={() => mediaStore.leaveVoice()}
          >
            <Icon name="phone-off" size={18} />
          </button>
        </div>
      </div>

      <!-- 2. Hızlı aksiyonlar -->
      <div class="veil-dock-actions">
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
        <button
          type="button"
          class="veil-dock-action"
          title="Gürültü engelleme ve ses ayarları"
          onclick={() => uiStore.openModal('settings', { tab: 'audio-video' })}
        >
          <Icon name="mic" size={19} />
          <span>Gürültü</span>
        </button>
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
        statusText={media.isInCall ? 'Sesli aramada' : 'Çevrimiçi'}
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
    z-index: 50;
    width: 100%;
    box-sizing: border-box;
    padding: 8px;
  }

  .veil-dock-card {
    width: 340px;
    max-width: calc(100% - 0px);
    background: #12161e;
    border: 1px solid #222834;
    border-radius: 12px;
    overflow: hidden;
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
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
    padding: 0 12px 12px;
  }
  .veil-dock-action {
    height: 36px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border: 1px solid transparent;
    border-radius: 8px;
    background: #1c212b;
    color: #d1d5db;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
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

  /* ── 3. Kullanıcı & ses kontrolleri ─────────────────────────── */
  .veil-dock-user {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px;
    background: #0e1117;
    border-top: 1px solid #1e232d;
  }
  .veil-dock-controls {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }
  .veil-dock-divider {
    width: 1px;
    height: 18px;
    margin: 0 4px;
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
