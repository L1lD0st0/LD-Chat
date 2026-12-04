<script lang="ts">
  import { onMount } from 'svelte';
  import { listen } from '@tauri-apps/api/event';
  import { invoke } from '@tauri-apps/api/core';
  import { uiStore } from '$lib/stores/ui';
  import { spaceStore, type Channel } from '$lib/stores/spaces';
  import { authStore } from '$lib/stores/auth';
  import { mediaStore } from '$lib/stores/media';
  import { friendsStore } from '$lib/stores/friends';
  import { toastStore } from '$lib/stores/notifications';
  import { channelNameFor } from '$lib/utils/channel';
  import { channelApi } from '$lib/api/tauri';
  import { permissionsStore } from '$lib/stores/permissions';
  import { streamerMode, maskDmText } from '$lib/stores/streamerMode';
  import Avatar from '../ui/Avatar.svelte';
  import BannerImage from '../ui/BannerImage.svelte';
  import Icon, { type IconName } from '../ui/Icon.svelte';
  import ContextMenu, { type ContextMenuItem } from '../ui/ContextMenu.svelte';
  import { copyText } from '$lib/utils/clipboard';

  /** Mobile overlay state â€” controlled by AppLayout */
  let { open = false }: { open?: boolean } = $props();

  const ui = $derived($uiStore);
  const spaces = $derived($spaceStore);
  const auth = $derived($authStore);
  const media = $derived($mediaStore);
  const friends = $derived($friendsStore);

  const currentSpace = $derived(spaces.spaces.find(s => s.id === ui.activeSpaceId) ?? null);
  const channels = $derived(
    ui.activeSpaceId
      ? (spaces.channelsBySpace[ui.activeSpaceId] ?? [])
      : []
  );

  let dmFilter = $state('');
  const pendingIncomingCount = $derived(
    friends.friends.filter(f => f.status === 'pending_incoming').length
  );
  const friendById = $derived(new Map(friends.friends.map(f => [f.userId, f])));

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

  const visibleDms = $derived.by(() => {
    const q = dmFilter.trim().toLowerCase().replace(/^@/, '');
    const hiddenSet = new Set(spaces.hiddenDmIds);
    return spaces.dmChannels.filter(dm => {
      const meta = resolveDmMeta(dm);
      if (q) {
        return (
          meta.name.toLowerCase().includes(q) ||
          (meta.username && meta.username.toLowerCase().includes(q))
        );
      }
      if (hiddenSet.has(dm.id) && ui.activeDmId !== dm.id && dm.unreadCount === 0) {
        return false;
      }
      return true;
    });
  });

  function openHomeView(view: 'friends' | 'discover') {
    spaceStore.setHomeView(view);
    uiStore.navigate(null, null);
  }

  function hideDmChannel(dmId: string) {
    spaceStore.hideDm(dmId);
    if (ui.activeDmId === dmId) {
      uiStore.navigate(null, null);
    }
  }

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
        toastStore.error(`Arama baÅŸlatÄ±lamadÄ±: ${msg.replace(/^Error:\s*/, '')}`);
      }
    }
  }

  // Channel type icon
  function channelIcon(type: string): IconName {
    switch (type) {
      case 'voice': return 'volume';
      case 'announcement': return 'megaphone';
      case 'forum': return 'chat';
      default: return 'hash';
    }
  }

  const channelName = $derived(
    (function() {
      const name = channelNameFor(spaces.channelsBySpace, spaces.dmChannels, ui.activeSpaceId, media.channelId);
      if (name && name.length === 36 && name.includes('-')) return 'Ses KanalÄ±';
      return name || 'Ses KanalÄ±';
    })()
  );

  let joiningChannelId = $state<string | null>(null);
  interface VoiceUserEntry {
    id: string;
    name: string;
    avatarHash: string | null;
    isMuted?: boolean;
    isDeafened?: boolean;
    isVideoOn?: boolean;
    isScreenSharing?: boolean;
    isSpeaking?: boolean;
  }
  let remoteVoiceUsers = $state<Record<string, VoiceUserEntry[]>>({});

  onMount(() => {
    const unlisten = listen('veilanon:broadcast', (e: any) => {
      const p = e.payload;
      if (p?.type === 'request_voice_presence' || p?.action === 'query_voice_presence') {
        if (media.isInCall && media.channelId) {
          void invoke('broadcast_voice_state', {
            input: {
              channel_id: media.channelId,
              is_muted: media.isMuted,
              is_deafened: media.isDeafened,
              is_camera_on: media.isCameraOn,
              is_screen_sharing: media.isScreenSharing,
              is_speaking: media.isSpeaking,
            },
          }).catch(() => {});
        }
        return;
      }

      if (p?.type === 'voice_presence') {
        const cid = p.channel_id;
        const uid = p.user_id;
        const name = p.display_name || p.username || 'KullanÄ±cÄ±';
        const avatarHash = p.avatar_hash || null;
        if (!uid) return;
        if ((p.action === 'join' || p.action === 'state') && cid) {
          const list = remoteVoiceUsers[cid] ?? [];
          const existingIdx = list.findIndex((u) => u.id === uid);
          const entry: VoiceUserEntry = {
            id: uid,
            name,
            avatarHash,
            isMuted: p.is_muted ?? false,
            isDeafened: p.is_deafened ?? false,
            isVideoOn: p.is_camera_on ?? false,
            isScreenSharing: p.is_screen_sharing ?? false,
            isSpeaking: p.is_speaking ?? false,
          };
          if (existingIdx !== -1) {
            const copy = [...list];
            copy[existingIdx] = { ...copy[existingIdx], ...entry };
            remoteVoiceUsers = { ...remoteVoiceUsers, [cid]: copy };
          } else {
            remoteVoiceUsers = {
              ...remoteVoiceUsers,
              [cid]: [...list, entry],
            };
          }
        } else if (p.action === 'leave') {
          const updated: Record<string, VoiceUserEntry[]> = {};
          for (const c in remoteVoiceUsers) {
            updated[c] = (remoteVoiceUsers[c] ?? []).filter((u) => u.id !== uid);
          }
          remoteVoiceUsers = updated;
        }
      }
    });

    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  });

  // Query voice presence when switching spaces so we immediately see who is in voice
  $effect(() => {
    if (ui.activeSpaceId) {
      void invoke('broadcast_voice_state', {
        input: {
          channel_id: '',
          is_muted: media.isMuted,
          is_deafened: media.isDeafened,
          is_camera_on: media.isCameraOn,
          is_screen_sharing: media.isScreenSharing,
          is_speaking: media.isSpeaking,
        },
      }).catch(() => {});
    }
  });

  // Broadcast local voice state to space members when active in a channel
  $effect(() => {
    if (media.isInCall && media.channelId) {
      void invoke('broadcast_voice_state', {
        input: {
          channel_id: media.channelId,
          is_muted: media.isMuted,
          is_deafened: media.isDeafened,
          is_camera_on: media.isCameraOn,
          is_screen_sharing: media.isScreenSharing,
          is_speaking: media.isSpeaking,
        },
      }).catch(() => {});
    }
  });

  async function handleVoiceClick(ch: { id: string; name: string; channelType: string }) {
    uiStore.navigate(ui.activeSpaceId, ch.id);
    if (media.isInCall && media.channelId === ch.id) {
      return;
    }
    joiningChannelId = ch.id;
    try {
      if (media.isInCall) {
        await mediaStore.switchVoiceChannel(ch.id);
      } else {
        await mediaStore.joinVoice(ch.id);
      }
    } catch {
      // error handled smoothly
    } finally {
      joiningChannelId = null;
    }
  }

  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let menuItems = $state<ContextMenuItem[]>([]);

  async function deleteChannel(ch: { id: string; name: string }) {
    const ok = await uiStore.confirm(
      `"${ch.name}" kanalÄ±nÄ± ve tÃ¼m iÃ§eriklerini silmek istediÄŸine emin misin?`,
      { title: 'KanalÄ± Sil', confirmLabel: 'Sil', danger: true }
    );
    if (!ok) return;
    try {
      await channelApi.delete(ch.id);
      if (currentSpace) {
        await spaceStore.loadChannels(currentSpace.id);
      }
      toastStore.success('Kanal silindi.');
    } catch (err) {
      toastStore.error(`Kanal silinemedi: ${String(err).replace(/^Error:\s*/, '')}`);
    }
  }

  function openChannelMenu(e: MouseEvent, ch: { id: string; name: string; channelType: string }) {
    e.preventDefault();
    e.stopPropagation();
    const perms = $permissionsStore;
    const canManageChannel = perms.isOwner || perms.has('manage_channels');

    const items: ContextMenuItem[] = [
      {
        label: ch.channelType === 'voice' ? 'Sese BaÄŸlan' : 'KanalÄ± AÃ§',
        icon: ch.channelType === 'voice' ? 'volume' : 'chat',
        onClick: () => {
          if (ch.channelType === 'voice') {
            void handleVoiceClick(ch);
          } else {
            uiStore.navigate(ui.activeSpaceId, ch.id);
          }
        },
      },
    ];

    if (canManageChannel) {
      items.push({
        label: 'KanalÄ± DÃ¼zenle & Ä°zinler',
        icon: 'settings',
        onClick: () => {
          uiStore.openModal('channel-edit', { spaceId: currentSpace?.id, channelId: ch.id });
        },
      });
    }

    items.push(
      { label: '', separator: true },
      {
        label: 'Kanal BaÄŸlantÄ±sÄ±nÄ± Kopyala',
        icon: 'link',
        onClick: async () => {
          await copyText(`https://ttmadethat.shop/channel/${ch.id}`);
          toastStore.success('Kanal baÄŸlantÄ±sÄ± kopyalandÄ±.');
        },
      },
      {
        label: 'Kanal ID\'sini Kopyala',
        icon: 'copy',
        onClick: async () => {
          await copyText(ch.id);
          toastStore.success('Kanal ID\'si kopyalandÄ±.');
        },
      },
    );

    if (ch.channelType === 'voice') {
      items.push(
        { label: '', separator: true },
        {
          label: media.isInCall && media.channelId === ch.id ? 'Kanaldan AyrÄ±l' : 'Sese KatÄ±l',
          icon: media.isInCall && media.channelId === ch.id ? 'phone-off' : 'volume',
          onClick: () => {
            if (media.isInCall && media.channelId === ch.id) {
              void mediaStore.leaveVoice();
            } else {
              void handleVoiceClick(ch);
            }
          },
        },
      );
    }

    if (canManageChannel) {
      items.push(
        { label: '', separator: true },
        {
          label: 'KanalÄ± Sil',
          icon: 'x',
          danger: true,
          onClick: () => void deleteChannel(ch),
        },
      );
    }

    menuItems = items;
    menuX = e.clientX;
    menuY = e.clientY;
    menuOpen = true;
  }

  function openDmMenu(e: MouseEvent, dm: Channel) {
    e.preventDefault();
    e.stopPropagation();
    const meta = resolveDmMeta(dm);
    const items: ContextMenuItem[] = [
      {
        label: 'Sohbeti AÃ§',
        icon: 'chat',
        onClick: () => uiStore.navigateDm(dm.id),
      },
      {
        label: 'Sesli Ara',
        icon: 'phone',
        onClick: () => void startCallInDm(dm.id, false),
      },
      {
        label: 'GÃ¶rÃ¼ntÃ¼lÃ¼ Ara',
        icon: 'video',
        onClick: () => void startCallInDm(dm.id, true),
      },
    ];

    if (!meta.isGroup && meta.peerId) {
      items.push({
        label: 'Profili GÃ¶r',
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
        label: 'Sohbeti Listeden Gizle',
        icon: 'x',
        onClick: () => hideDmChannel(dm.id),
      },
      {
        label: 'DM BaÄŸlantÄ±sÄ±nÄ± Kopyala',
        icon: 'link',
        onClick: async () => {
          await copyText(`https://ttmadethat.shop/dm/${dm.id}`);
          toastStore.success('DM baÄŸlantÄ±sÄ± kopyalandÄ±.');
        },
      },
      {
        label: 'Kanal ID\'sini Kopyala',
        icon: 'copy',
        onClick: async () => {
          await copyText(dm.id);
          toastStore.success('ID kopyalandÄ±.');
        },
      },
    );

    menuItems = items;
    menuX = e.clientX;
    menuY = e.clientY;
    menuOpen = true;
  }

  // Collapsible categories state
  let collapsedCategories = $state<Record<string, boolean>>({});
  function toggleCategory(catKey: string) {
    collapsedCategories[catKey] = !collapsedCategories[catKey];
  }

  // Audio quick popover state in voice bar
  let audioPopOpen = $state(false);
  let masterVolume = $state(100);

  function openVoiceParticipantMenu(e: MouseEvent, p: { id: string; name: string; avatarHash?: string | null }) {
    e.preventDefault();
    e.stopPropagation();
    let currentVol = Math.round(mediaStore.getParticipantVolume(p.id) * 100);
    menuItems = [
      {
        label: 'KullanÄ±cÄ± Sesi',
        icon: 'volume',
        isSlider: true,
        sliderValue: currentVol,
        sliderMin: 0,
        sliderMax: 200,
        onSliderChange: (val: number) => {
          currentVol = val;
          mediaStore.setParticipantVolume(p.id, val / 100);
        },
      },
      {
        label: currentVol === 0 ? 'Sesi AÃ§' : 'KullanÄ±cÄ±yÄ± Sustur',
        icon: currentVol === 0 ? 'volume' : 'volume-x',
        onClick: () => {
          const next = currentVol === 0 ? 100 : 0;
          currentVol = next;
          mediaStore.setParticipantVolume(p.id, next / 100);
        },
      },
      { label: '', separator: true },
      {
        label: 'Profili GÃ¶r',
        icon: 'user',
        onClick: () => {
          uiStore.openModal('user-profile', {
            userId: p.id,
            username: p.name,
            displayName: p.name,
            avatarHash: p.avatarHash,
          });
        },
      },
      {
        label: 'KullanÄ±cÄ± AdÄ±nÄ± Kopyala',
        icon: 'copy',
        onClick: async () => {
          await copyText(`@${p.name}`);
          toastStore.success('KullanÄ±cÄ± adÄ± kopyalandÄ±.');
        },
      },
    ];
    menuX = e.clientX;
    menuY = e.clientY;
    menuOpen = true;
  }

  function openVoiceSelfMenu(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    menuItems = [
      {
        label: media.isMuted ? 'Mikrofonu AÃ§' : 'Mikrofonu Kapat',
        icon: media.isMuted ? 'mic-off' : 'mic',
        onClick: () => void mediaStore.toggleMute(),
      },
      {
        label: media.isDeafened ? 'KulaklÄ±ÄŸÄ± AÃ§' : 'KulaklÄ±ÄŸÄ± Kapat',
        icon: media.isDeafened ? 'volume-x' : 'volume',
        onClick: () => void mediaStore.toggleDeafen(),
      },
      {
        label: media.isCameraOn ? 'KamerayÄ± Kapat' : 'KamerayÄ± AÃ§',
        icon: media.isCameraOn ? 'camera' : 'video-off',
        onClick: () => void mediaStore.toggleCamera(),
      },
      { label: '', separator: true },
      {
        label: 'Ses AyarlarÄ±',
        icon: 'settings',
        onClick: () => uiStore.openModal('settings'),
      },
    ];
    menuX = e.clientX;
    menuY = e.clientY;
    menuOpen = true;
  }

  const canManageSpace = $derived(
    $permissionsStore.isOwner ||
    $permissionsStore.has('manage_space') ||
    $permissionsStore.has('manage_roles') ||
    $permissionsStore.has('manage_channels')
  );
</script>

<aside class="veil-channels" class:open>
  <!-- Space name header -->
  {#if currentSpace}
    <div class="veil-space-hero-wrap">
      {#if currentSpace.bannerHash}
        <div class="veil-channel-banner-container">
          <BannerImage hash={currentSpace.bannerHash} alt="" class="veil-channel-banner" />
        </div>
      {/if}
      <div class="veil-channel-header">
        {#if canManageSpace}
          <button
            type="button"
            class="veil-space-header-btn"
            onclick={() => {
              if (currentSpace) {
                uiStore.openModal('channel-settings', { spaceId: currentSpace.id });
              }
            }}
            title="Topluluk AyarlarÄ±"
          >
            {#if currentSpace.iconHash}
              <Avatar hash={currentSpace.iconHash} name={currentSpace.name} size="sm" />
            {/if}
            <span class="veil-space-header-name">{currentSpace.name}</span>
          </button>
          <button
            type="button"
            class="btn-icon veil-space-settings-btn"
            title="Topluluk AyarlarÄ±"
            aria-label="Topluluk ayarlarÄ±"
            onclick={() => {
              if (currentSpace) {
                uiStore.openModal('channel-settings', { spaceId: currentSpace.id });
              }
            }}
          >
            <Icon name="cog" size={16} />
          </button>
        {:else}
          {#if currentSpace.iconHash}
            <Avatar hash={currentSpace.iconHash} name={currentSpace.name} size="sm" />
          {/if}
          <span class="veil-space-header-name">{currentSpace.name}</span>
        {/if}
      </div>
    </div>
  {:else}
    <div class="veil-channel-header veil-dm-search-header" role="banner">
      <div class="veil-dm-quick-search">
        <Icon name="search" size={13} />
        <input
          type="text"
          class="veil-dm-quick-search-input"
          bind:value={dmFilter}
          placeholder="Sohbet bul veya ara"
          aria-label="Direkt mesajlarda ara"
          maxlength={40}
        />
        {#if dmFilter}
          <button
            type="button"
            class="veil-dm-search-clear"
            title="Temizle"
            aria-label="AramayÄ± temizle"
            onclick={() => (dmFilter = '')}
          >
            <Icon name="x" size={12} />
          </button>
        {/if}
      </div>
    </div>
  {/if}

  <!-- Channel scroll area -->
  <div class="veil-channel-scroll">
    {#if ui.activeSpaceId}
      <!-- Text channels (text, announcement, forum) -->
      <div
        class="veil-category"
        role="button"
        tabindex="0"
        onclick={() => toggleCategory('text')}
        onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') toggleCategory('text'); }}
      >
        <div class="veil-category-left">
          <span class="veil-category-caret" class:expanded={!collapsedCategories['text']} aria-hidden="true">
            <Icon name="arrow-right" size={11} />
          </span>
          <span>Metin KanallarÄ±</span>
        </div>
        {#if $permissionsStore.isOwner || $permissionsStore.has('manage_channels')}
          <button
            type="button"
            class="veil-category-action"
            title="Kanal OluÅŸtur"
            aria-label="Metin KanalÄ± OluÅŸtur"
            onclick={(e) => {
              e.stopPropagation();
              uiStore.openModal('create-channel', { spaceId: currentSpace?.id, defaultType: 'text' });
            }}
          >
            <Icon name="plus" size={14} />
          </button>
        {/if}
      </div>

      {#if !collapsedCategories['text']}
        {#each channels.filter(c => c.channelType === 'text' || c.channelType === 'announcement' || c.channelType === 'forum') as ch (ch.id)}
          <button
            class="veil-channel-item"
            class:active={ui.activeChannelId === ch.id}
            class:unread={ch.unreadCount > 0}
            class:mentioned={ch.mentioned}
            aria-current={ui.activeChannelId === ch.id ? 'page' : undefined}
            onclick={() => uiStore.navigate(ui.activeSpaceId, ch.id)}
            oncontextmenu={(e) => openChannelMenu(e, ch)}
          >
            <span class="veil-channel-icon" aria-hidden="true"><Icon name={channelIcon(ch.channelType)} size={16} /></span>
            <span class="veil-channel-name">{ch.name}</span>
            <span class="veil-channel-badges">
              {#if ch.mentioned}
                <span class="veil-badge" aria-label="Mention">@</span>
              {:else if ch.unreadCount > 0}
                <span class="veil-badge" aria-label="{ch.unreadCount} unread">
                  {ch.unreadCount > 99 ? '99+' : ch.unreadCount}
                </span>
              {/if}
            </span>
          </button>
        {/each}
      {/if}

      <!-- Voice channels -->
      {#if channels.filter(c => c.channelType === 'voice').length > 0}
        <div
          class="veil-category"
          role="button"
          tabindex="0"
          onclick={() => toggleCategory('voice')}
          onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') toggleCategory('voice'); }}
        >
          <div class="veil-category-left">
            <span class="veil-category-caret" class:expanded={!collapsedCategories['voice']} aria-hidden="true">
              <Icon name="arrow-right" size={11} />
            </span>
            <span>Ses KanallarÄ±</span>
          </div>
          {#if $permissionsStore.isOwner || $permissionsStore.has('manage_channels')}
            <button
              type="button"
              class="veil-category-action"
              title="Ses KanalÄ± OluÅŸtur"
              aria-label="Ses KanalÄ± OluÅŸtur"
              onclick={(e) => {
                e.stopPropagation();
                uiStore.openModal('create-channel', { spaceId: currentSpace?.id, defaultType: 'voice' });
              }}
            >
              <Icon name="plus" size={14} />
            </button>
          {/if}
        </div>

        {#if !collapsedCategories['voice']}
          {#each channels.filter(c => c.channelType === 'voice') as ch (ch.id)}
            <div class="veil-voice-channel">
              <button
                class="veil-channel-item veil-voice-item"
                class:active={ui.activeChannelId === ch.id}
                class:connected={media.isInCall && media.channelId === ch.id}
                class:joining={joiningChannelId === ch.id}
                aria-pressed={media.isInCall && media.channelId === ch.id}
                onclick={() => handleVoiceClick(ch)}
                oncontextmenu={(e) => openChannelMenu(e, ch)}
              >
                <span class="veil-channel-icon" aria-hidden="true">
                  {#if joiningChannelId === ch.id}
                    <div class="veil-spinner veil-spinner-sm"></div>
                  {:else}
                    <Icon name="volume" size={16} />
                  {/if}
                </span>
                <span class="veil-channel-name">{ch.name}</span>
                {#if media.isInCall && media.channelId === ch.id}
                  <span class="veil-live-badge" title="BaÄŸlÄ±sÄ±n" aria-label="BaÄŸlÄ±sÄ±n"><span class="veil-live-dot" aria-hidden="true"></span></span>
                {/if}
              </button>
              {#if media.isInCall && media.channelId === ch.id}
                <div class="veil-voice-members" role="list" aria-label="Ses kanalÄ±ndakiler">
                  {#each media.participants as p (p.id)}
                    <div
                      class="veil-voice-member"
                      role="listitem"
                      title={p.name}
                      oncontextmenu={(e) => openVoiceParticipantMenu(e, p)}
                    >
                      <Avatar name={p.name} hash={p.avatarHash} size="sm" speaking={p.isSpeaking} />
                      <span class="veil-voice-member-name" class:speaking={p.isSpeaking}>{p.name}</span>
                      <div class="veil-voice-badges">
                        {#if p.isMuted}
                          <span class="veil-voice-status-icon muted" title="Mikrofon KapalÄ±"><Icon name="mic-off" size={12} /></span>
                        {/if}
                        {#if p.isDeafened}
                          <span class="veil-voice-status-icon deafened" title="KulaklÄ±k KapalÄ±"><Icon name="volume-x" size={12} /></span>
                        {/if}
                        {#if p.isVideoOn}
                          <span class="veil-voice-status-icon camera" title="Kamera AÃ§Ä±k"><Icon name="camera" size={12} /></span>
                        {/if}
                        {#if p.isScreenSharing}
                          <span class="veil-voice-status-icon screen" title="Ekran PaylaÅŸÄ±yor"><Icon name="broadcast" size={12} /></span>
                        {/if}
                      </div>
                    </div>
                  {/each}
                  <div
                    class="veil-voice-member"
                    role="listitem"
                    oncontextmenu={openVoiceSelfMenu}
                  >
                    <Avatar
                      name={auth.identity?.displayName || auth.identity?.username || 'Sen'}
                      hash={auth.identity?.avatarHash}
                      size="sm"
                      speaking={media.isSpeaking}
                    />
                    <span class="veil-voice-member-name" class:speaking={media.isSpeaking}>
                      {auth.identity?.displayName || auth.identity?.username || 'Sen'}
                    </span>
                    <div class="veil-voice-badges">
                      {#if media.isMuted}
                        <span class="veil-voice-status-icon muted" title="Mikrofon KapalÄ±"><Icon name="mic-off" size={12} /></span>
                      {/if}
                      {#if media.isDeafened}
                        <span class="veil-voice-status-icon deafened" title="KulaklÄ±k KapalÄ±"><Icon name="volume-x" size={12} /></span>
                      {/if}
                      {#if media.isCameraOn}
                        <span class="veil-voice-status-icon camera" title="Kamera AÃ§Ä±k"><Icon name="camera" size={12} /></span>
                      {/if}
                      {#if media.isScreenSharing}
                        <span class="veil-voice-status-icon screen" title="Ekran PaylaÅŸÄ±yor"><Icon name="broadcast" size={12} /></span>
                      {/if}
                    </div>
                  </div>
                </div>
              {:else if (remoteVoiceUsers[ch.id]?.length ?? 0) > 0}
                <div class="veil-voice-members" role="list" aria-label="Ses kanalÄ±ndakiler">
                  {#each remoteVoiceUsers[ch.id] as user (user.id)}
                    <div
                      class="veil-voice-member"
                      role="listitem"
                      title={user.name}
                      oncontextmenu={(e) => openVoiceParticipantMenu(e, user)}
                    >
                      <Avatar name={user.name} hash={user.avatarHash} size="sm" speaking={user.isSpeaking} />
                      <span class="veil-voice-member-name" class:speaking={user.isSpeaking}>{user.name}</span>
                      <div class="veil-voice-badges">
                        {#if user.isMuted}
                          <span class="veil-voice-status-icon muted" title="Mikrofon KapalÄ±"><Icon name="mic-off" size={12} /></span>
                        {/if}
                        {#if user.isDeafened}
                          <span class="veil-voice-status-icon deafened" title="KulaklÄ±k KapalÄ±"><Icon name="volume-x" size={12} /></span>
                        {/if}
                        {#if user.isVideoOn}
                          <span class="veil-voice-status-icon camera" title="Kamera AÃ§Ä±k"><Icon name="camera" size={12} /></span>
                        {/if}
                        {#if user.isScreenSharing}
                          <span class="veil-voice-status-icon screen" title="Ekran PaylaÅŸÄ±yor"><Icon name="broadcast" size={12} /></span>
                        {/if}
                      </div>
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
          {/each}
        {/if}
      {/if}
    {:else}
      <!-- Discord-style Home top navigation -->
      <nav class="veil-home-nav" aria-label="Ana gezinme">
        <button
          type="button"
          class="veil-home-nav-btn"
          class:active={!ui.activeDmId && spaces.homeView === 'friends'}
          onclick={() => openHomeView('friends')}
        >
          <span class="veil-home-nav-icon" aria-hidden="true">
            <Icon name="users" size={18} />
          </span>
          <span class="veil-home-nav-label">ArkadaÅŸlar</span>
          {#if pendingIncomingCount > 0}
            <span class="veil-badge veil-home-nav-badge" aria-label="{pendingIncomingCount} bekleyen istek">
              {pendingIncomingCount > 99 ? '99+' : pendingIncomingCount}
            </span>
          {/if}
        </button>

        <button
          type="button"
          class="veil-home-nav-btn"
          class:active={!ui.activeDmId && spaces.homeView === 'discover'}
          onclick={() => openHomeView('discover')}
        >
          <span class="veil-home-nav-icon" aria-hidden="true">
            <Icon name="compass" size={18} />
          </span>
          <span class="veil-home-nav-label">TopluluklarÄ± KeÅŸfet</span>
        </button>
      </nav>

      <!-- Direct Messages section header -->
      <div class="veil-dm-section-header">
        <span class="veil-dm-section-title">DÄ°REKT MESAJLAR</span>
        <button
          type="button"
          class="veil-dm-create-group-btn"
          title="Grup DM OluÅŸtur"
          aria-label="Grup DM OluÅŸtur"
          onclick={() => uiStore.openModal('create-group-dm')}
        >
          <Icon name="plus" size={14} />
        </button>
      </div>

      <!-- DM list -->
      {#if visibleDms.length === 0}
        <div class="veil-dm-sidebar-empty">
          {#if dmFilter.trim()}
            <span>EÅŸleÅŸen sohbet bulunamadÄ±.</span>
          {:else}
            <span>HenÃ¼z aÃ§Ä±k sohbet yok. Bir arkadaÅŸÄ±na tÄ±klayÄ±p mesaj yaz.</span>
          {/if}
        </div>
      {:else}
        <div class="veil-dm-sidebar-list" role="list" aria-label="Direkt mesajlar">
          {#each visibleDms as dm (dm.id)}
            {@const meta = resolveDmMeta(dm)}
            {@const isInThisCall = media.isInCall && media.channelId === dm.id}
            <div
              class="veil-dm-row-wrap"
              class:active={ui.activeDmId === dm.id}
              class:unread={dm.unreadCount > 0}
              role="listitem"
            >
              <button
                type="button"
                class="veil-channel-item veil-dm-item-btn"
                class:active={ui.activeDmId === dm.id}
                class:unread={dm.unreadCount > 0}
                onclick={() => uiStore.navigateDm(dm.id)}
                oncontextmenu={(e) => openDmMenu(e, dm)}
              >
                {#if meta.isGroup}
                  <div class="veil-dm-group-icon" aria-hidden="true">
                    <Icon name="users" size={14} />
                  </div>
                {:else}
                  <div class="veil-dm-avatar-wrap" aria-hidden="true">
                    <Avatar
                      name={meta.name}
                      hash={meta.avatarHash}
                      presence={meta.presence}
                      size="sm"
                    />
                  </div>
                {/if}
                <div class="veil-dm-text-col">
                  <span class="veil-channel-name" data-streamer-mask="dm">
                    {$streamerMode.enabled && $streamerMode.hideDmContent ? maskDmText(meta.name) : meta.name}
                  </span>
                  {#if meta.isGroup}
                    <span class="veil-dm-sub-label">Grup DM</span>
                  {/if}
                </div>
                {#if isInThisCall}
                  <span class="veil-dm-call-live" title="Aktif arama" aria-label="Aktif arama">
                    <Icon name="volume" size={13} />
                  </span>
                {/if}
                {#if dm.unreadCount > 0}
                  <span class="veil-badge">{dm.unreadCount > 99 ? '99+' : dm.unreadCount}</span>
                {/if}
              </button>
              <button
                type="button"
                class="veil-dm-close-btn"
                title="Sohbeti gizle"
                aria-label="{meta.name} sohbetini gizle"
                onclick={(e) => {
                  e.stopPropagation();
                  hideDmChannel(dm.id);
                }}
              >
                <Icon name="x" size={13} />
              </button>
            </div>
          {/each}
        </div>
      {/if}
    {/if}
  </div>
</aside>

<style>
  .veil-voice-channel { position: relative; }
  .veil-space-hero-wrap {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    position: relative;
    background: var(--veil-bg-elevated);
    border-bottom: 1px solid var(--veil-border-subtle);
    overflow: hidden;
  }
  .veil-channel-banner-container {
    width: 100%;
    height: 105px;
    max-height: 105px;
    position: relative;
    overflow: hidden;
    background:
      radial-gradient(120% 160% at 15% 0%, var(--veil-brand-subtle), transparent 55%),
      linear-gradient(160deg, var(--veil-bg-surface), var(--veil-bg-void));
  }
  .veil-channel-banner-container::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(to top, var(--veil-channel-bg, #0d0f18) 0%, rgba(10, 12, 18, 0.45) 55%, transparent 100%);
    pointer-events: none;
  }
  :global(.veil-channel-banner) {
    width: 100%;
    height: 100%;
    display: block;
    overflow: hidden;
  }
  :global(.veil-channel-banner img) {
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: center;
    display: block;
  }
  .veil-channel-header {
    height: var(--header-height);
    min-height: var(--header-height);
    max-height: var(--header-height);
    display: flex;
    align-items: center;
    padding: 0 var(--space-3);
    font-weight: 700;
    font-size: var(--text-md);
    flex-shrink: 0;
    gap: var(--space-2);
    box-sizing: border-box;
    background: var(--veil-channel-bg);
  }
  .veil-space-header-btn {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    background: transparent;
    border: none;
    font-size: var(--text-md);
    font-weight: 700;
    color: var(--veil-text-primary);
    cursor: pointer;
    flex: 1;
    min-width: 0;
    text-align: left;
    padding: 0;
  }
  .veil-channel-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: var(--space-2) 0 var(--space-4);
  }
  .veil-voice-item.connected { color: var(--veil-success); }
  .veil-voice-item.connected .veil-channel-icon { color: var(--veil-success); }
  .veil-voice-item.joining { opacity: 0.7; }
  .veil-live-badge {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    margin-left: auto;
  }
  .veil-live-dot {
    width: 8px;
    height: 8px;
    border-radius: var(--radius-full);
    background: var(--veil-success);
    animation: veil-pulse 1.6s ease-in-out infinite;
  }
  @keyframes veil-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.35; }
  }
  .veil-voice-members {
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 2px var(--space-2) var(--space-2) 30px;
  }
  .veil-voice-member {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: 2px var(--space-1);
    border-radius: var(--radius-md);
    min-width: 0;
  }
  .veil-voice-member:hover { background: var(--veil-channel-hover); }
  .veil-voice-member-name {
    flex: 1;
    min-width: 0;
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--veil-text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .veil-voice-member-name.speaking { color: var(--veil-text-primary); }
  .veil-voice-badges {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
    flex-shrink: 0;
  }
  .veil-voice-status-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    line-height: 1;
    opacity: 0.85;
  }
  .veil-voice-status-icon.muted { color: var(--veil-danger); }
  .veil-voice-status-icon.deafened { color: var(--veil-danger); }
  .veil-voice-status-icon.camera { color: var(--veil-success); }
  .veil-voice-status-icon.screen { color: var(--veil-brand); }

  .veil-dm-search-header {
    border-bottom: 1px solid var(--veil-border-subtle);
    padding: 0 var(--space-2);
  }
  .veil-dm-quick-search {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 30px;
    padding: 0 8px;
    background: var(--veil-bg-void);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-md);
    color: var(--veil-text-muted);
    transition: border-color var(--t-fast);
  }
  .veil-dm-quick-search:focus-within {
    border-color: var(--veil-border-focus);
  }
  .veil-dm-quick-search-input {
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    outline: none;
    color: var(--veil-text-primary);
    font-size: var(--text-xs);
    font-family: var(--font-sans);
  }
  .veil-dm-quick-search-input::placeholder {
    color: var(--veil-text-muted);
  }
  .veil-dm-search-clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border-radius: var(--radius-sm);
    color: var(--veil-text-muted);
    flex-shrink: 0;
  }
  .veil-dm-search-clear:hover {
    color: var(--veil-text-primary);
    background: var(--veil-bg-overlay);
  }

  .veil-home-nav {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--space-1) var(--space-2) var(--space-2);
  }
  .veil-home-nav-btn {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 8px 10px;
    border-radius: var(--radius-md);
    color: var(--veil-text-secondary);
    font-size: var(--text-base);
    font-weight: 500;
    transition: background var(--t-fast), color var(--t-fast);
  }
  .veil-home-nav-btn:hover {
    background: var(--veil-channel-hover);
    color: var(--veil-text-primary);
  }
  .veil-home-nav-btn.active {
    background: var(--veil-channel-active);
    color: var(--veil-text-primary);
    font-weight: 600;
  }
  .veil-home-nav-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    flex-shrink: 0;
    color: var(--veil-text-muted);
  }
  .veil-home-nav-btn:hover .veil-home-nav-icon,
  .veil-home-nav-btn.active .veil-home-nav-icon {
    color: var(--veil-text-primary);
  }
  .veil-home-nav-label {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .veil-home-nav-badge {
    background: var(--veil-danger);
    color: #fff;
    margin-left: auto;
  }

  .veil-dm-section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-3) var(--space-3) var(--space-1) var(--space-4);
    margin-top: 2px;
    border-top: 1px solid var(--veil-border-subtle);
  }
  .veil-dm-section-title {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: var(--tracking-wider);
    color: var(--veil-text-muted);
    user-select: none;
  }
  .veil-dm-create-group-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: var(--radius-sm);
    color: var(--veil-text-muted);
    transition: background var(--t-fast), color var(--t-fast);
  }
  .veil-dm-create-group-btn:hover {
    background: var(--veil-channel-hover);
    color: var(--veil-text-primary);
  }

  .veil-dm-sidebar-empty {
    padding: var(--space-4) var(--space-4);
    font-size: var(--text-xs);
    color: var(--veil-text-muted);
    line-height: var(--leading-relaxed);
  }
  .veil-dm-sidebar-list {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .veil-dm-row-wrap {
    position: relative;
    display: flex;
    align-items: center;
  }
  .veil-dm-item-btn {
    flex: 1;
    min-width: 0;
    padding-right: 28px !important;
  }
  .veil-dm-text-col {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .veil-dm-sub-label {
    font-size: 10px;
    color: var(--veil-text-muted);
    line-height: 1.1;
  }
  .veil-dm-call-live {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--veil-success);
    flex-shrink: 0;
  }
  .veil-dm-close-btn {
    position: absolute;
    right: 12px;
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
  .veil-dm-row-wrap:hover .veil-dm-close-btn,
  .veil-dm-row-wrap:focus-within .veil-dm-close-btn {
    opacity: 1;
    pointer-events: auto;
  }
  .veil-dm-close-btn:hover {
    color: var(--veil-text-primary);
    background: var(--veil-bg-overlay);
  }
  .veil-dm-group-icon {
    width: 28px;
    height: 28px;
    border-radius: var(--radius-full);
    background: var(--veil-brand-subtle);
    border: 1px solid var(--veil-brand-border);
    color: var(--veil-brand);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .veil-dm-avatar-wrap {
    flex-shrink: 0;
  }
</style>

<ContextMenu open={menuOpen} x={menuX} y={menuY} items={menuItems} onClose={() => (menuOpen = false)} />
