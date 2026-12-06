<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { spaceStore, type Channel } from '$lib/stores/spaces';
  import { friendsStore } from '$lib/stores/friends';
  import { mediaStore } from '$lib/stores/media';
  import { uiStore } from '$lib/stores/ui';
  import { toastStore } from '$lib/stores/notifications';
  import { humanizeError } from '$lib/utils/humanizeError';
  import Avatar from '../ui/Avatar.svelte';
  import Icon from '../ui/Icon.svelte';
  import ContextMenu, { type ContextMenuItem } from '../ui/ContextMenu.svelte';
  import { copyText } from '$lib/utils/clipboard';

  const spaces = $derived($spaceStore);
  const friends = $derived($friendsStore);
  const media = $derived($mediaStore);
  const ui = $derived($uiStore);

  const friendById = $derived(new Map(friends.friends.map(f => [f.userId, f])));

  let search = $state('');

  function resolveDmMeta(dm: Channel) {
    const isGroup = dm.channelType === 'group_dm';
    if (isGroup) {
      return {
        isGroup: true,
        name: dm.name || 'Grup Sohbeti',
        avatarHash: null as string | null,
        presence: null as 'online' | 'away' | 'dnd' | 'offline' | null,
        peerId: null as string | null,
        username: '',
      };
    }
    const peer = dm.peerId ? friendById.get(dm.peerId) : undefined;
    const rawPresence = peer?.onlineStatus ?? dm.onlineStatus ?? 'offline';
    const presence = (rawPresence === 'invisible' ? 'offline' : rawPresence) as 'online' | 'away' | 'dnd' | 'offline';
    return {
      isGroup: false,
      name: peer?.displayName || peer?.username || dm.name || 'Direkt Mesaj',
      avatarHash: peer?.avatarHash ?? dm.avatarHash ?? null,
      presence,
      peerId: dm.peerId ?? peer?.userId ?? null,
      username: peer?.username ?? '',
    };
  }

  const dms = $derived.by(() => {
    const q = search.trim().toLowerCase().replace(/^@/, '');
    const hiddenSet = new Set(spaces.hiddenDmIds);
    return spaces.dmChannels.filter(dm => {
      const meta = resolveDmMeta(dm);
      if (q) {
        return (
          meta.name.toLowerCase().includes(q) ||
          (meta.username && meta.username.toLowerCase().includes(q)) ||
          dm.id.toLowerCase().includes(q)
        );
      }
      if (hiddenSet.has(dm.id) && ui.activeDmId !== dm.id && dm.unreadCount === 0) {
        return false;
      }
      return true;
    });
  });

  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let menuItems = $state<ContextMenuItem[]>([]);

  const unlistens: Array<() => void> = [];
  let dmReloadTimer: ReturnType<typeof setTimeout> | null = null;

  function debouncedLoadDms() {
    if (dmReloadTimer) clearTimeout(dmReloadTimer);
    dmReloadTimer = setTimeout(() => void spaceStore.loadDms(), 300);
  }

  onMount(() => {
    void spaceStore.loadDms();
    if ('__TAURI_INTERNALS__' in window) {
      import('@tauri-apps/api/event').then(({ listen }) => {
        listen('channels:changed', () => debouncedLoadDms()).then(u => unlistens.push(u)).catch(() => {});
        listen('presence:changed', () => debouncedLoadDms()).then(u => unlistens.push(u)).catch(() => {});
        listen<{ type?: string }>('veilanon:broadcast', (e) => {
          if (e.payload?.type === 'presence') {
            debouncedLoadDms();
          }
        }).then(u => unlistens.push(u)).catch(() => {});
      }).catch(() => {});
    }
  });

  onDestroy(() => {
    for (const u of unlistens) {
      u();
    }
    if (dmReloadTimer) clearTimeout(dmReloadTimer);
  });

  async function startCallInDm(dmId: string, withCamera: boolean) {
    uiStore.navigateDm(dmId);
    try {
      if (media.isInCall && media.channelId === dmId) {
        if (withCamera && !media.isCameraOn) {
          await mediaStore.toggleCamera();
        }
        return;
      }
      if (media.isInCall) {
        await mediaStore.switchVoiceChannel(dmId, withCamera);
      } else {
        await mediaStore.joinVoice(dmId, withCamera);
      }
    } catch (err) {
      const msg = String(err);
      if (!msg.includes('Client initiated disconnect') && !msg.includes('cancelled')) {
        toastStore.error(humanizeError(err, 'Arama başlatılamadı.'));
      }
    }
  }

  function hideDm(dmId: string) {
    spaceStore.hideDm(dmId);
    if (ui.activeDmId === dmId) {
      uiStore.navigate(null, null);
    }
  }

  function openDmMenu(e: MouseEvent, dm: Channel) {
    e.preventDefault();
    e.stopPropagation();
    const meta = resolveDmMeta(dm);
    const items: ContextMenuItem[] = [
      {
        label: 'Sohbeti Aç',
        icon: 'chat',
        onClick: () => uiStore.navigateDm(dm.id),
      },
      {
        label: 'Sesli Ara',
        icon: 'phone',
        onClick: () => void startCallInDm(dm.id, false),
      },
      {
        label: 'Görüntülü Ara',
        icon: 'video',
        onClick: () => void startCallInDm(dm.id, true),
      },
    ];

    if (!meta.isGroup && meta.peerId) {
      items.push({
        label: 'Profili Gör',
        icon: 'user',
        onClick: () => {
          uiStore.openModal('user-profile', {
            userId: meta.peerId!,
            username: meta.username || meta.name,
            displayName: meta.name,
            avatarHash: meta.avatarHash,
            onlineStatus: meta.presence ?? 'offline',
          });
        },
      });
    }

    items.push(
      { label: '', separator: true },
      {
        label: 'Sohbeti Gizle',
        icon: 'x',
        onClick: () => hideDm(dm.id),
      },
      {
        label: 'DM Bağlantısını Kopyala',
        icon: 'link',
        onClick: async () => {
          await copyText(`https://example.com/dm/${dm.id}`);
          toastStore.success('DM bağlantısı kopyalandı.');
        },
      },
      {
        label: 'Kanal ID\'sini Kopyala',
        icon: 'copy',
        onClick: async () => {
          await copyText(dm.id);
          toastStore.success('ID kopyalandı.');
        },
      },
    );

    menuItems = items;
    menuX = e.clientX;
    menuY = e.clientY;
    menuOpen = true;
  }
</script>

<div class="veil-dm-search">
  <Icon name="search" size={13} />
  <input
    class="veil-dm-search-input"
    bind:value={search}
    placeholder="Ara — DM veya grup adı"
    maxlength={40}
    aria-label="Direkt mesajlarda ara"
  />
  {#if search}
    <button
      type="button"
      class="btn-icon"
      style="width:20px;height:20px;"
      onclick={() => (search = '')}
      title="Temizle"
      aria-label="Aramayı temizle"
    >
      <Icon name="x" size={12} />
    </button>
  {/if}
</div>

<div class="veil-dm-list">
  {#if dms.length === 0}
    <div class="veil-dm-empty">
      <div class="veil-dm-empty-icon" aria-hidden="true">
        <Icon name="chat" size={32} />
      </div>
      <p class="veil-dm-empty-title">Henüz açık sohbet yok</p>
      <p class="veil-dm-empty-hint">Arkadaşlar sekmesinden birine tıklayarak 1:1 özel sohbet veya arama başlatabilirsin.</p>
    </div>
  {:else}
    {#each dms as dm (dm.id)}
      {@const meta = resolveDmMeta(dm)}
      <div class="veil-dm-row-wrap">
        <button
          type="button"
          class="veil-dm-row"
          class:active={ui.activeDmId === dm.id}
          onclick={() => uiStore.navigateDm(dm.id)}
          oncontextmenu={(e) => openDmMenu(e, dm)}
        >
          {#if meta.isGroup}
            <div class="veil-dm-group-avatar" aria-hidden="true">
              <Icon name="users" size={14} />
            </div>
          {:else}
            <Avatar
              name={meta.name}
              hash={meta.avatarHash}
              presence={meta.presence}
              size="sm"
            />
          {/if}
          <div class="veil-dm-info">
            <div class="veil-dm-name">{meta.name}</div>
            {#if meta.isGroup}
              <span class="veil-dm-tag">Grup</span>
            {/if}
            {#if dm.unreadCount > 0}
              <span class="veil-badge veil-dm-badge">{dm.unreadCount > 99 ? '99+' : dm.unreadCount}</span>
            {/if}
          </div>
          {#if dm.isE2ee}
            <span class="veil-dm-lock" title="Uçtan uca şifreli"><Icon name="lock" size={11} /></span>
          {/if}
        </button>
        <button
          type="button"
          class="veil-dm-hide-btn"
          title="Sohbeti gizle"
          aria-label="{meta.name} sohbetini gizle"
          onclick={(e) => {
            e.stopPropagation();
            hideDm(dm.id);
          }}
        >
          <Icon name="x" size={12} />
        </button>
      </div>
    {/each}
  {/if}
</div>

<ContextMenu
  open={menuOpen}
  x={menuX}
  y={menuY}
  items={menuItems}
  onClose={() => (menuOpen = false)}
/>

<style>
  .veil-dm-search {
    display: flex;
    align-items: center;
    gap: 6px;
    background: var(--veil-bg-void);
    border: 1px solid var(--veil-border);
    border-radius: var(--radius-md);
    padding: 6px 8px;
    color: var(--veil-text-muted);
    margin-bottom: 6px;
  }
  .veil-dm-search-input {
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    outline: none;
    color: var(--veil-text-primary);
    font-size: var(--text-sm);
  }
  .veil-dm-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .veil-dm-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-8) var(--space-4);
    text-align: center;
    color: var(--veil-text-muted);
  }
  .veil-dm-empty-icon {
    color: var(--veil-brand);
    background: var(--veil-brand-subtle);
    width: 64px;
    height: 64px;
    border-radius: var(--radius-2xl);
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: var(--space-1);
  }
  .veil-dm-empty-title {
    font-weight: 600;
    color: var(--veil-text-secondary);
  }
  .veil-dm-empty-hint {
    font-size: var(--text-sm);
    line-height: var(--leading-relaxed);
    max-width: 34ch;
  }
  .veil-dm-row-wrap {
    position: relative;
    display: flex;
    align-items: center;
  }
  .veil-dm-row {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: 6px 28px 6px var(--space-2);
    border: none;
    background: transparent;
    border-radius: var(--radius-md);
    cursor: pointer;
    color: var(--veil-text-secondary);
    transition: background var(--t-fast), color var(--t-fast);
    text-align: left;
  }
  .veil-dm-row:hover {
    background: var(--veil-channel-hover);
    color: var(--veil-text-primary);
  }
  .veil-dm-row.active {
    background: var(--veil-channel-active);
    color: var(--veil-text-primary);
    font-weight: 600;
  }
  .veil-dm-group-avatar {
    width: 28px;
    height: 28px;
    border-radius: var(--radius-full);
    background: var(--veil-brand-subtle);
    border: 1px solid var(--veil-brand-border);
    color: var(--veil-brand);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .veil-dm-info {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .veil-dm-name {
    font-size: 15px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .veil-dm-tag {
    font-size: 10px;
    font-weight: 600;
    color: var(--veil-text-muted);
    background: var(--veil-bg-surface);
    padding: 1px 5px;
    border-radius: var(--radius-sm);
    flex-shrink: 0;
  }
  .veil-dm-badge {
    flex-shrink: 0;
  }
  .veil-dm-lock {
    color: var(--veil-e2ee);
    opacity: 0.7;
    display: inline-flex;
    flex-shrink: 0;
  }
  .veil-dm-hide-btn {
    position: absolute;
    right: 6px;
    top: 50%;
    transform: translateY(-50%);
    width: 20px;
    height: 20px;
    border-radius: var(--radius-sm);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--veil-text-muted);
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--t-fast), color var(--t-fast), background var(--t-fast);
  }
  .veil-dm-row-wrap:hover .veil-dm-hide-btn,
  .veil-dm-row-wrap:focus-within .veil-dm-hide-btn {
    opacity: 1;
    pointer-events: auto;
  }
  .veil-dm-hide-btn:hover {
    color: var(--veil-text-primary);
    background: var(--veil-bg-overlay);
  }
</style>
