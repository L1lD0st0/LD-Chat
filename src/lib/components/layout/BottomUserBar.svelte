<script lang="ts">
  import { authStore } from '$lib/stores/auth';
  import { uiStore } from '$lib/stores/ui';
  import { mediaStore } from '$lib/stores/media';
  import { spaceStore } from '$lib/stores/spaces';
  import UserStatusMenu from '../ui/UserStatusMenu.svelte';
  import Icon from '../ui/Icon.svelte';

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
</script>

<div class="veil-bottom-bar" role="region" aria-label="Kullanıcı ve ses paneli">
  <!-- Signal strip — shown only while connected -->
  {#if media.isInCall && media.channelId}
    <div class="veil-voice-connection" role="status" aria-label="Ses bağlantısı">
      <button
        type="button"
        class="veil-vc-left"
        onclick={navigateToCallChannel}
        title="Görüşme Odasına Git"
      >
        <div class="veil-vc-meta">
          <div class="veil-vc-top-row">
            <span
              class="veil-vc-signal"
              class:good={media.connectionState === 'connected' && (media.latencyMs === null || media.latencyMs < 150)}
              class:mid={media.connectionState === 'connected' && media.latencyMs !== null && media.latencyMs >= 150}
              aria-hidden="true"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M2 20h.01"/><path d="M7 20v-4"/><path d="M12 20v-8"/><path d="M17 20V8"/><path d="M22 4v16"/></svg>
            </span>
            <span class="veil-vc-status">Ses Bağlandı</span>
          </div>
          <span class="veil-vc-line">
            <span class="veil-vc-channel-name">{channelName}</span>
            <span class="veil-vc-sep" aria-hidden="true">•</span>
            <span class="veil-vc-ping">
              {#if media.connectionState === 'reconnecting'}
                yeniden bağlanıyor…
              {:else if media.connectionState === 'connecting'}
                bağlanıyor…
              {:else}
                {media.latencyMs ?? 20} ms
              {/if}
            </span>
          </span>
        </div>
      </button>

      <!-- Single Quick Disconnect Button (Camera / Screen Share live cleanly on the Stage Dock) -->
      <button
        type="button"
        class="veil-vc-leave"
        title="Bağlantıyı Kes"
        aria-label="Ses kanalından ayrıl"
        onclick={() => mediaStore.leaveVoice()}
      >
        <Icon name="phone-off" size={16} />
      </button>
    </div>
  {/if}

  <!-- User status & action panel -->
  <div class="veil-user-panel" role="contentinfo">
    <UserStatusMenu
      name={auth.identity?.displayName ?? 'LD Chat'}
      username={auth.identity?.username ?? ''}
      avatarHash={auth.identity?.avatarHash ?? null}
      presence={ui.presence}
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
    <div class="veil-user-panel-btns">
      <button
        class="btn-icon veil-panel-btn"
        class:is-muted={media.isMuted}
        title={media.isMuted ? 'Mikrofonu aç' : 'Mikrofonu kapat'}
        aria-label={media.isMuted ? 'Mikrofonu aç' : 'Mikrofonu kapat'}
        aria-pressed={!media.isMuted}
        onclick={() => mediaStore.toggleMute()}
      >
        <Icon name={media.isMuted ? 'mic-off' : 'mic'} size={20} />
      </button>
      <button
        class="btn-icon veil-panel-btn"
        class:is-muted={media.isDeafened}
        title={media.isDeafened ? 'Kulaklığı aç' : 'Kulaklığı kapat'}
        aria-label={media.isDeafened ? 'Kulaklığı aç' : 'Kulaklığı kapat'}
        aria-pressed={!media.isDeafened}
        onclick={() => mediaStore.toggleDeafen()}
      >
        <Icon name={media.isDeafened ? 'volume-x' : 'volume'} size={20} />
      </button>
      <button
        class="btn-icon veil-panel-btn"
        title="Ayarlar"
        aria-label="Ayarlar"
        onclick={() => uiStore.openModal('settings')}
      >
        <Icon name="settings" size={20} />
      </button>
    </div>
  </div>
</div>

<style>
  /* Floating dock spanning the rail + channel list columns */
  .veil-bottom-bar {
    grid-area: bottom-user;
    width: 340px;
    max-width: calc(100% - 16px);
    margin: 0 8px 8px;
    display: flex;
    flex-direction: column;
    background: #12161d;
    border: 1px solid #222732;
    border-radius: 12px;
    overflow: hidden;
    z-index: 50;
    box-sizing: border-box;
  }

  .veil-voice-connection {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px;
    border-bottom: 1px solid #1e232d;
    flex-shrink: 0;
    gap: 8px;
  }

  .veil-vc-left {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1;
    background: transparent;
    border: none;
    padding: 4px 6px;
    margin: -4px -6px;
    border-radius: 8px;
    cursor: pointer;
    text-align: left;
    transition: background-color 0.15s ease;
  }
  .veil-vc-left:hover {
    background: #151921;
  }
  .veil-vc-meta {
    min-width: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .veil-vc-top-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .veil-vc-signal { color: #6b7280; flex-shrink: 0; display: inline-flex; }
  .veil-vc-signal.good { color: #10b981; }
  .veil-vc-signal.mid { color: #d39c43; }
  .veil-vc-status {
    font-size: 13px;
    font-weight: 600;
    color: #10b981;
    line-height: 1.2;
  }
  .veil-vc-line {
    display: flex;
    align-items: baseline;
    gap: 4px;
    min-width: 0;
    font-size: 13px;
    line-height: 1.2;
    color: #9ca3af;
  }
  .veil-vc-channel-name {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .veil-vc-sep { flex-shrink: 0; }
  .veil-vc-ping {
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
    color: #9ca3af;
  }

  .veil-vc-leave {
    width: 32px;
    height: 32px;
    border-radius: 8px;
    background: #1a1f28;
    border: 1px solid #252b36;
    color: #d1d5db;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    cursor: pointer;
    transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }
  .veil-vc-leave:hover {
    background: #dc2626;
    border-color: #dc2626;
    color: #ffffff;
  }

  .veil-user-panel {
    flex-shrink: 0;
    background: transparent;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    padding: 8px 12px;
    width: 100%;
    box-sizing: border-box;
    overflow: visible;
  }
  .veil-user-panel-btns { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
  .veil-user-panel .veil-panel-btn {
    width: 32px;
    height: 32px;
    border-radius: 8px;
    color: #9ca3af;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  .veil-user-panel .veil-panel-btn:hover {
    background: #1e2430;
    color: #f3f4f6;
  }
  .veil-user-panel .veil-panel-btn.is-muted {
    background: #2a1619;
    color: #f87171;
  }
  .veil-user-panel .veil-panel-btn.is-muted:hover {
    background: #351b1f;
    color: #fca5a5;
  }

  /* UserStatusMenu internals (owned by that component) */
  .veil-user-panel :global(.veil-status-trigger) {
    padding: 0;
    gap: 8px;
  }
  .veil-user-panel :global(.veil-status-trigger .veil-avatar-md) {
    width: 36px;
    height: 36px;
  }
  .veil-user-panel :global(.veil-status-trigger-label .veil-user-name) {
    font-size: 15px;
    font-weight: 600;
    line-height: 1.25;
  }
  .veil-user-panel :global(.veil-status-trigger-sub) {
    font-size: 13px;
    line-height: 1.25;
  }
</style>
