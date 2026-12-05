<script lang="ts">
  import { onMount } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { uiStore } from '$lib/stores/ui';
  import { authStore } from '$lib/stores/auth';
  import { friendsStore } from '$lib/stores/friends';
  import { spaceStore } from '$lib/stores/spaces';
  import { mediaStore } from '$lib/stores/media';
  import { toastStore } from '$lib/stores/notifications';
  import { localActivity, peerActivity, initPeerActivityListener, type LocalActivity } from '$lib/stores/activity';
  import { clockSeconds } from '$lib/stores/clock';
  import { socialApi, memberApi, roleApi, type UserProfileInfo, type MemberInfo, type RoleInfo } from '$lib/api/tauri';
  import { streamerMode, maskUserId } from '$lib/stores/streamerMode';
  import { open } from '@tauri-apps/plugin-dialog';
  import { identityApi } from '$lib/api/tauri';
  import Avatar, { cacheAvatar } from '../ui/Avatar.svelte';
  import BannerImage, { cacheBanner } from '../ui/BannerImage.svelte';
  import Icon from '../ui/Icon.svelte';
  import { copyText } from '$lib/utils/clipboard';
  import { readLocalImageAsDataUrl } from '$lib/utils/image-loader';
  import ImageCropModal from '../ui/ImageCropModal.svelte';
  import BannerCropModal from '../ui/BannerCropModal.svelte';
  import ContextMenu, { type ContextMenuItem } from '../ui/ContextMenu.svelte';
  import { isDevMode } from '$lib/utils/devMode';

  const ui = $derived($uiStore);

  interface ProfileData {
    userId: string;
    username: string;
    displayName?: string;
    avatarHash?: string | null;
    onlineStatus?: string;
    /** Bot platform account: no friendship/presence data exists for it. */
    isBot?: boolean;
    /** Bot description when the opener has it (the cached profile bio is used
     *  as the fallback, so a bot always has a description to show). */
    botDescription?: string | null;
  }

  const profile = $derived((ui.modalData as ProfileData | null) ?? null);

  // Bots have no friendship rows, no mutual spaces and no presence heartbeat.
  // The opener marks them (`isBot`); a member-list lookup covers every other
  // opener that only passes a user id.
  let spaceSaysBot = $state(false);
  const isBot = $derived(profile?.isBot === true || spaceSaysBot);

  let full = $state<UserProfileInfo | null>(null);
  let loading = $state(false);

  type ProfileTab = 'overview' | 'mutual_friends' | 'mutual_spaces';
  let activeTab = $state<ProfileTab>('overview');

  interface MutualFriend {
    userId: string;
    username: string;
    displayName: string;
    avatarHash?: string | null;
    onlineStatus: string;
  }

  interface MutualSpace {
    id: string;
    name: string;
    iconHash?: string | null;
    memberCount: number;
    description?: string | null;
  }

  let mutualFriends = $state<MutualFriend[]>([]);
  let mutualSpaces = $state<MutualSpace[]>([]);
  let mutualLoading = $state(false);

  // Sunucuya Ã¶zel roller: profil, aktif topluluÄŸun Ã¼ye listesinden Ã§Ã¶zÃ¼lÃ¼r.
  let serverRoles = $state<RoleInfo[]>([]);
  let allSpaceRoles = $state<RoleInfo[]>([]);
  let canManageRoles = $state(false);
  let showRolePicker = $state(false);
  let serverRoleLoading = $state(false);

  const status = $derived(full?.friendStatus ?? 'none');
  const isSelf = $derived(!!profile && profile.userId === $authStore.identity?.id);
  const onlineStatus = $derived(
    (isBot
      ? 'online'
      : isSelf
        ? $uiStore.presence
        : (full?.onlineStatus ?? profile?.onlineStatus ?? 'offline')) as 'online' | 'away' | 'dnd' | 'offline' | 'invisible'
  );

  const PRESENCE_LABELS: Record<string, string> = {
    online: 'Ã‡evrimiÃ§i',
    away: 'BoÅŸta',
    dnd: 'RahatsÄ±z Etme',
    offline: 'Ã‡evrimdÄ±ÅŸÄ±',
    invisible: 'GÃ¶rÃ¼nmez',
  };

  function formatJoinDate(ts: number): string {
    return new Date(ts * 1000).toLocaleDateString('tr-TR', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  }

  async function loadServerRoles() {
    const spaceId = $uiStore.activeSpaceId;
    if (!spaceId || !profile) return;
    serverRoleLoading = true;
    try {
      const currentSpace = $spaceStore.spaces.find(s => s.id === spaceId);
      const myId = $authStore.identity?.id;
      const isOwner = !!(currentSpace && currentSpace.ownerId === myId);

      const [members, roles] = await Promise.all([
        memberApi.list(spaceId).catch(() => [] as MemberInfo[]),
        roleApi.list(spaceId).catch(() => [] as RoleInfo[]),
      ]);
      allSpaceRoles = roles;

      const myMember = members.find(m => m.userId === myId);
      const myRoles = roles.filter(r => myMember?.roleIds.includes(r.id));
      const hasPerm = myRoles.some(r => r.permissions.includes('manage_roles') || r.permissions.includes('administrator'));
      canManageRoles = isOwner || hasPerm;

      const member = members.find(m => m.userId === profile!.userId);
      if (member) {
        serverRoles = roles.filter(r => member.roleIds.includes(r.id));
        // Covers openers that only pass a user id (message author, mentionâ€¦).
        if (member.isBot) spaceSaysBot = true;
      } else {
        serverRoles = [];
      }
    } catch {
      serverRoles = [];
    } finally {
      serverRoleLoading = false;
    }
  }

  async function loadMutuals() {
    if (!profile || isSelf || isBot) return;
    mutualLoading = true;
    try {
      const [friends, spaces] = await Promise.all([
        invoke<MutualFriend[]>('get_mutual_friends', { userId: profile.userId }).catch(() => []),
        invoke<MutualSpace[]>('get_mutual_spaces', { userId: profile.userId }).catch(() => []),
      ]);
      mutualFriends = friends;
      mutualSpaces = spaces;
    } catch {
      mutualFriends = [];
      mutualSpaces = [];
    } finally {
      mutualLoading = false;
    }
  }

  async function toggleRole(roleId: string) {
    const spaceId = $uiStore.activeSpaceId;
    if (!spaceId || !profile || !canManageRoles) return;
    const currentIds = serverRoles.map(r => r.id);
    let nextIds: string[];
    if (currentIds.includes(roleId)) {
      nextIds = currentIds.filter(id => id !== roleId);
    } else {
      nextIds = [...currentIds, roleId];
    }
    try {
      await memberApi.update({ spaceId, userId: profile.userId, roleIds: nextIds });
      const [members, roles] = await Promise.all([
        memberApi.list(spaceId).catch(() => [] as MemberInfo[]),
        roleApi.list(spaceId).catch(() => [] as RoleInfo[]),
      ]);
      allSpaceRoles = roles;
      const member = members.find(m => m.userId === profile!.userId);
      serverRoles = member ? roles.filter(r => member.roleIds.includes(r.id)) : [];
      toastStore.success('Roller gÃ¼ncellendi.');
    } catch (err) {
      toastStore.error(`Rol gÃ¼ncellenemedi: ${String(err).replace(/^Error:\s*/, '')}`);
    }
  }

  onMount(async () => {
    friendsStore.load();
    initPeerActivityListener();
    if (profile) {
      loading = true;
      try {
        full = await socialApi.getUserProfile(profile.userId);
      } catch {
        // Profil Ã¶nbellekte yoksa temel verilerle devam et.
      } finally {
        loading = false;
      }
      void loadServerRoles();
      if (!isSelf) {
        void loadMutuals();
      }
    }
  });

  const displayName = $derived(
    isSelf
      ? ($authStore.identity?.displayName || $authStore.identity?.username || '')
      : (full?.displayName ?? profile?.displayName ?? profile?.username ?? '')
  );
  const username = $derived(
    isSelf
      ? ($authStore.identity?.username || '')
      : (full?.username ?? profile?.username ?? '')
  );
  const avatarHash = $derived(
    isSelf
      ? ($authStore.identity?.avatarHash ?? null)
      : (full?.avatarHash ?? profile?.avatarHash ?? null)
  );
  const bio = $derived(
    isSelf
      ? ($authStore.identity?.bio ?? full?.bio ?? null)
      : (full?.bio ?? null)
  );
  const customStatus = $derived(
    isSelf
      ? ($authStore.identity?.customStatus ?? full?.customStatus ?? null)
      : (full?.customStatus ?? null)
  );
  const bannerHash = $derived(
    isSelf
      ? ($authStore.identity?.bannerHash ?? null)
      : (full?.bannerHash ?? null)
  );

  // Bots describe themselves instead of having a "HakkÄ±mda": use the cached
  // description/bio, or whatever the opener passed when the profile is not
  // cached yet.
  const description = $derived(isBot ? (bio ?? profile?.botDescription ?? null) : bio);

  /** "Åu An Dinliyor / Oynuyor" â€” kendi aktivitem ya da eÅŸin yayÄ±nladÄ±ÄŸÄ± aktivite. */
  const activity = $derived<LocalActivity | null>(
    isSelf ? $localActivity : ($peerActivity.get(profile?.userId ?? '') ?? null)
  );

  /** mm:ss (1 saatten az) / hh:mm. */
  function formatElapsed(startedAt: number, now: number): string {
    const total = Math.max(0, Math.floor(now - startedAt));
    const minutes = Math.floor(total / 60);
    if (minutes < 60) return `${minutes}:${String(total % 60).padStart(2, '0')}`;
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
  }

  function activityDetail(a: LocalActivity): string {
    return a.detail ?? (a.kind === 'listening' ? 'Dinliyor' : 'Oynuyor');
  }

  async function addFriend() {
    if (!profile || isSelf || profile.userId === $authStore.identity?.id) return;
    try {
      await friendsStore.add(username);
      full = full ? { ...full, friendStatus: 'pending_outgoing' } : full;
      toastStore.success('ArkadaÅŸlÄ±k isteÄŸi gÃ¶nderildi.');
    } catch {
      toastStore.error('Ä°stek gÃ¶nderilemedi.');
    }
  }

  async function accept() {
    if (!profile) return;
    try {
      await friendsStore.accept(profile.userId);
      full = full ? { ...full, friendStatus: 'friends' } : full;
      toastStore.success('ArkadaÅŸlÄ±k isteÄŸi kabul edildi.');
    } catch {
      toastStore.error('Ä°ÅŸlem baÅŸarÄ±sÄ±z.');
    }
  }

  async function removeFriend(): Promise<void> {
    if (!profile) return;
    const ok = await uiStore.confirm(`${displayName} adlÄ± kullanÄ±cÄ±yÄ± arkadaÅŸ listenden Ã§Ä±karmak istiyor musun?`, {
      title: 'ArkadaÅŸÄ± Ã‡Ä±kar',
      confirmLabel: 'Ã‡Ä±kar',
      danger: true,
    });
    if (!ok) return;
    try {
      await invoke('friends_remove', { userId: profile.userId });
      toastStore.success('ArkadaÅŸ listenden Ã§Ä±karÄ±ldÄ±.');
      uiStore.closeModal();
    } catch (err) {
      toastStore.error(`Ã‡Ä±karÄ±lamadÄ±: ${String(err).replace(/^Error:\s*/, '')}`);
    }
  }

  async function block() {
    if (!profile) return;
    const ok = await uiStore.confirm(`${displayName} adlÄ± kullanÄ±cÄ±yÄ± engellemek istediÄŸine emin misin?`, {
      title: 'KullanÄ±cÄ±yÄ± Engelle',
      confirmLabel: 'Engelle',
      danger: true,
    });
    if (!ok) return;
    try {
      await friendsStore.block(profile.userId);
      full = full ? { ...full, friendStatus: 'blocked' } : full;
      toastStore.success('KullanÄ±cÄ± engellendi.');
    } catch {
      toastStore.error('Ä°ÅŸlem baÅŸarÄ±sÄ±z.');
    }
  }

  async function unblock() {
    if (!profile) return;
    try {
      await friendsStore.unblock(profile.userId);
      full = full ? { ...full, friendStatus: 'none' } : full;
      toastStore.success('Engel kaldÄ±rÄ±ldÄ±.');
    } catch {
      toastStore.error('Ä°ÅŸlem baÅŸarÄ±sÄ±z.');
    }
  }

  async function reject() {
    if (!profile) return;
    try {
      await friendsStore.reject(profile.userId);
      toastStore.info('Ä°stek reddedildi.');
    } catch {
      toastStore.error('Ä°ÅŸlem baÅŸarÄ±sÄ±z.');
    }
  }

  async function cancelOutgoing() {
    if (!profile) return;
    try {
      await friendsStore.cancel(profile.userId);
      full = full ? { ...full, friendStatus: 'none' } : full;
      toastStore.info('Ä°stek iptal edildi.');
    } catch {
      toastStore.error('Ä°ÅŸlem baÅŸarÄ±sÄ±z.');
    }
  }

  async function startDm() {
    if (!profile) return;
    try {
      const channel = await spaceStore.openDirectMessage(profile.userId);
      uiStore.closeModal();
      uiStore.navigateDm(channel.id);
    } catch (err) {
      const msg = String(err).replace(/^Error:\s*/, '');
      toastStore.error(msg || 'Ã–zel sohbet aÃ§Ä±lamadÄ±.');
    }
  }

  async function startCall(withCamera = false) {
    if (!profile) return;
    try {
      const channel = await spaceStore.openDirectMessage(profile.userId);
      uiStore.closeModal();
      uiStore.navigateDm(channel.id);
      const currentMedia = $mediaStore;
      if (currentMedia.isInCall && currentMedia.channelId === channel.id) {
        if (withCamera && !currentMedia.isCameraOn) {
          await mediaStore.toggleCamera();
        }
        return;
      }
      if (currentMedia.isInCall) {
        await mediaStore.switchVoiceChannel(channel.id, withCamera);
      } else {
        await mediaStore.joinVoice(channel.id, withCamera);
      }
    } catch (err) {
      const msg = String(err).replace(/^Error:\s*/, '');
      if (!msg.includes('Client initiated disconnect') && !msg.includes('cancelled')) {
        toastStore.error(msg || 'Arama baÅŸlatÄ±lamadÄ±.');
      }
    }
  }

  async function copyProfileLink() {
    await copyText(`https://ttmadethat.shop/u/${username}`);
    toastStore.success('Profil linki kopyalandÄ±.');
  }

  function openFriendProfile(f: MutualFriend) {
    uiStore.openModal('user-profile', {
      userId: f.userId,
      username: f.username,
      displayName: f.displayName,
      avatarHash: f.avatarHash,
      onlineStatus: f.onlineStatus,
    });
  }

  let avatarCropSrc = $state<string | null>(null);
  let bannerCropSrc = $state<string | null>(null);
  let profileEditBusy = $state(false);

  async function changeAvatarDirect() {
    if (profileEditBusy || !isSelf) return;
    const selected = await open({
      title: 'Profil fotoÄŸrafÄ± seÃ§',
      multiple: false,
      filters: [{ name: 'GÃ¶rseller', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
    });
    if (!selected || typeof selected !== 'string') return;
    avatarCropSrc = await readLocalImageAsDataUrl(selected);
  }

  async function handleAvatarCropSave(croppedDataUrl: string) {
    avatarCropSrc = null;
    profileEditBusy = true;
    try {
      const hash = await identityApi.setAvatar(croppedDataUrl);
      cacheAvatar(hash, croppedDataUrl);
      authStore.updateIdentity({ avatarHash: hash });
      toastStore.success('Profil fotoÄŸrafÄ± gÃ¼ncellendi.');
    } catch {
      toastStore.error('Profil fotoÄŸrafÄ± gÃ¼ncellenemedi.');
    } finally {
      profileEditBusy = false;
    }
  }

  async function changeBannerDirect() {
    if (profileEditBusy || !isSelf) return;
    const selected = await open({
      title: 'Profil bannerÄ± seÃ§',
      multiple: false,
      filters: [{ name: 'GÃ¶rseller', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
    });
    if (!selected || typeof selected !== 'string') return;
    bannerCropSrc = await readLocalImageAsDataUrl(selected);
  }

  async function handleBannerCropSave(croppedDataUrl: string) {
    bannerCropSrc = null;
    profileEditBusy = true;
    try {
      const hash = await identityApi.setBanner(croppedDataUrl);
      cacheBanner(hash, croppedDataUrl);
      authStore.updateIdentity({ bannerHash: hash });
      toastStore.success('Profil bannerÄ± gÃ¼ncellendi.');
    } catch {
      toastStore.error('Profil bannerÄ± gÃ¼ncellenemedi.');
    } finally {
      profileEditBusy = false;
    }
  }

  function openSpace(s: MutualSpace) {
    uiStore.closeModal();
    void uiStore.navigateSpace(s.id);
  }

  // â”€â”€ GeliÅŸtirici modu: kullanÄ±cÄ± ID'sini kopyala â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let menuItems = $state<ContextMenuItem[]>([]);

  function openIdMenu(e: MouseEvent) {
    if (!isDevMode() || !profile) return;
    e.preventDefault();
    e.stopPropagation();
    const userId = profile.userId;
    menuItems = [
      {
        label: 'KullanÄ±cÄ± ID Kopyala',
        icon: 'copy',
        onClick: async () => {
          if (await copyText(userId)) toastStore.success('KullanÄ±cÄ± ID kopyalandÄ±.');
          else toastStore.error('KopyalanamadÄ±.');
        },
      },
    ];
    menuX = e.clientX;
    menuY = e.clientY;
    menuOpen = true;
  }
</script>

{#if profile}
  <div class="ldp" role="dialog" aria-label="KullanÄ±cÄ± profili">
    <div
      class="ldp-banner"
      style={bannerHash ? '' : `background:linear-gradient(135deg, hsl(${(profile.userId.charCodeAt(0) * 7) % 360} 35% 18%), hsl(${(profile.userId.charCodeAt(1) * 11) % 360} 40% 10%));`}
    >
      {#if bannerHash}
        <BannerImage hash={bannerHash} alt="" class="ldp-banner-img" animate={true} />
      {/if}
      <div class="ldp-banner-fade"></div>
      <div class="ldp-banner-actions">
        {#if isSelf}
          <button type="button" class="ldp-glass" onclick={changeBannerDirect} disabled={profileEditBusy} title="Profili dÃ¼zenle">
            <Icon name="settings" size={13} /><span>Profili DÃ¼zenle</span>
          </button>
        {/if}
        <button type="button" class="ldp-glass ldp-close" onclick={() => uiStore.closeModal()} aria-label="Kapat" title="Kapat">
          <Icon name="x" size={14} />
        </button>
      </div>
    </div>

    <div class="ldp-avatar-row">
      <div class="ldp-avatar" oncontextmenu={openIdMenu} role="presentation">
        <Avatar name={displayName} size="2xl" hash={avatarHash} presence={onlineStatus} animate={true} />
        {#if isSelf}
          <button type="button" class="ldp-avatar-edit" onclick={changeAvatarDirect} disabled={profileEditBusy} title="FotoÄŸrafÄ± deÄŸiÅŸtir">
            <Icon name="user" size={13} />
          </button>
        {/if}
      </div>
    </div>

    <div class="ldp-content">
      <div class="ldp-name-row">
        <span class="ldp-name">{displayName}</span>
        <span class="ldp-presence" class:on={onlineStatus === 'online' || onlineStatus === 'dnd' || onlineStatus === 'away'}>
          {onlineStatus === 'online' ? 'Ã‡evrimiÃ§i' : onlineStatus === 'dnd' ? 'RahatsÄ±z Etme' : onlineStatus === 'away' ? 'Uzakta' : 'Ã‡evrimdÄ±ÅŸÄ±'}
        </span>
        {#if isBot}<span class="ldp-bot">BOT</span>{/if}
        <span class="ldp-e2ee" title="UÃ§tan uca ÅŸifreli mesajlaÅŸma"><Icon name="lock" size={10} /></span>
      </div>
      <div class="ldp-username">@{profile.username || profile.displayName || 'kullanÄ±cÄ±'}</div>
      {#if description}<p class="ldp-bio">{description}</p>{/if}

      {#if !isSelf && !isBot}
        <div class="ldp-actions">
          {#if status === 'friends'}
            <button class="ldp-btn primary" onclick={startDm}><Icon name="chat" size={14} /><span>Mesaj</span></button>
            <button class="ldp-btn" onclick={() => void startCall(false)}><Icon name="phone" size={14} /><span>Ara</span></button>
          {:else if status === 'pending_incoming'}
            <button class="ldp-btn primary" onclick={accept}><Icon name="check" size={14} /><span>Kabul Et</span></button>
            <button class="ldp-btn" onclick={startDm}><Icon name="chat" size={14} /><span>Mesaj</span></button>
          {:else if status === 'pending_outgoing'}
            <button class="ldp-btn" onclick={cancelOutgoing}><Icon name="clock" size={14} /><span>Ä°stek GÃ¶nderildi</span></button>
          {:else if status === 'blocked'}
            <button class="ldp-btn" onclick={unblock}><Icon name="unlock" size={14} /><span>Engeli KaldÄ±r</span></button>
          {:else}
            <button class="ldp-btn primary" onclick={addFriend}><Icon name="users" size={14} /><span>ArkadaÅŸ Ekle</span></button>
          {/if}
          <button
            type="button"
            class="ldp-btn ldp-more"
            title="Daha fazla"
            aria-label="Daha fazla iÅŸlem"
            onclick={(e) => {
              const items: ContextMenuItem[] = [
                { label: 'KullanÄ±cÄ± ID Kopyala', icon: 'copy', onClick: async () => { await copyText(profile.userId); toastStore.success('KullanÄ±cÄ± ID kopyalandÄ±.'); } },
                { label: 'Profil BaÄŸlantÄ±sÄ±nÄ± Kopyala', icon: 'link', onClick: copyProfileLink },
              ];
              if (status === 'friends') items.unshift({ label: 'ArkadaÅŸÄ± Ã‡Ä±kar', icon: 'users', onClick: removeFriend });
              if (!isBot) items.push({ label: 'Engelle', icon: 'shield', danger: true, onClick: block });
              menuItems = items;
              menuX = (e.currentTarget as HTMLElement).getBoundingClientRect().left;
              menuY = (e.currentTarget as HTMLElement).getBoundingClientRect().bottom + 4;
              menuOpen = true;
            }}
          >â‹¯</button>
        </div>
      {/if}

      {#if !isSelf && !isBot}
        <div class="ldp-tabs" role="tablist">
          <button class="ldp-tab" class:active={activeTab === 'overview'} onclick={() => (activeTab = 'overview')} role="tab">Genel BakÄ±ÅŸ</button>
          <button class="ldp-tab" class:active={activeTab === 'mutual_friends'} onclick={() => (activeTab = 'mutual_friends')} role="tab">
            Ortak ArkadaÅŸlar{#if mutualFriends.length > 0}<em>{mutualFriends.length}</em>{/if}
          </button>
          <button class="ldp-tab" class:active={activeTab === 'mutual_spaces'} onclick={() => (activeTab = 'mutual_spaces')} role="tab">
            Ortak Sunucular{#if mutualSpaces.length > 0}<em>{mutualSpaces.length}</em>{/if}
          </button>
        </div>
      {/if}

      {#if activeTab === 'overview' || isSelf}
        {#if serverRoles.length > 0 || canManageRoles}
          <div class="ldp-section">
            <div class="ldp-section-head">
              <span>Bu Sunucudaki Roller</span>
              {#if canManageRoles && allSpaceRoles.length > 0}
                <button type="button" class="ldp-add-role" title="Rol ekle" onclick={() => (showRolePicker = !showRolePicker)}>
                  <Icon name="plus" size={12} />
                </button>
              {/if}
            </div>
            <div class="ldp-roles">
              {#each serverRoles as role (role.id)}
                <span class="ldp-role" style={role.color ? `background:${role.color}1f;border-color:${role.color}4d;color:${role.color};` : ''}>
                  {#if role.color}<i style="background:{role.color}"></i>{/if}
                  {role.name}
                  {#if canManageRoles}
                    <button type="button" title="{role.name} rolÃ¼nÃ¼ kaldÄ±r" onclick={() => toggleRole(role.id)}>Ã—</button>
                  {/if}
                </span>
              {/each}
              {#if serverRoles.length === 0}<span class="ldp-muted">HenÃ¼z rol atanmamÄ±ÅŸ</span>{/if}
            </div>
            {#if showRolePicker && canManageRoles}
              <div class="ldp-picker">
                {#each allSpaceRoles as role (role.id)}
                  <button type="button" class="ldp-picker-item" onclick={() => toggleRole(role.id)}>
                    {#if role.color}<i style="background:{role.color}"></i>{/if}{role.name}
                  </button>
                {/each}
              </div>
            {/if}
          </div>
        {/if}

        <div class="ldp-divider"></div>
        <div class="ldp-meta">
          <div class="ldp-meta-row"><span>LD Chat'e KatÄ±lÄ±m</span><b>{full?.createdAt ? formatJoinDate(full.createdAt) : 'Bilinmiyor'}</b></div>
          {#if activity}
            <div class="ldp-meta-row"><span>{activity.kind === 'listening' ? 'Dinliyor' : 'Oynuyor'}</span><b>{activityDetail(activity)}</b></div>
          {/if}
        </div>
      {:else if activeTab === 'mutual_friends'}
        <div class="ldp-list">
          {#each mutualFriends as friend (friend.userId)}
            <button type="button" class="ldp-list-row" onclick={() => openFriendProfile(friend)}>
              <Avatar name={friend.displayName || friend.username} size="sm" hash={friend.avatarHash} />
              <span>{friend.displayName || friend.username}</span>
            </button>
          {/each}
          {#if mutualFriends.length === 0}<div class="ldp-muted ldp-empty">Ortak arkadaÅŸ yok.</div>{/if}
        </div>
      {:else if activeTab === 'mutual_spaces'}
        <div class="ldp-list">
          {#each mutualSpaces as mutual (mutual.id)}
            <button type="button" class="ldp-list-row" onclick={() => openSpace(mutual)}>
              <span class="ldp-space-icon">{mutual.name?.slice(0, 2).toUpperCase()}</span>
              <span>{mutual.name}</span>
            </button>
          {/each}
          {#if mutualSpaces.length === 0}<div class="ldp-muted ldp-empty">Ortak sunucu yok.</div>{/if}
        </div>
      {/if}
    </div>
  </div>

  <ContextMenu open={menuOpen} x={menuX} y={menuY} items={menuItems} onClose={() => (menuOpen = false)} />

  {#if avatarCropSrc}
    <ImageCropModal
      src={avatarCropSrc}
      shape="circle"
      aspectRatio={1}
      title="Profil FotoÄŸrafÄ±nÄ± Ayarla"
      onSave={handleAvatarCropSave}
      onClose={() => { avatarCropSrc = null; }}
    />
  {/if}

  {#if bannerCropSrc}
    <BannerCropModal
      src={bannerCropSrc}
      aspectRatio={3}
      title="Profil BannerÄ±nÄ± Ayarla"
      hasAvatarPreview={true}
      avatarName={displayName}
      avatarHash={avatarHash}
      onSave={handleBannerCropSave}
      onClose={() => { bannerCropSrc = null; }}
    />
  {/if}
{:else}
  <p class="veil-empty-inline">Profil bulunamadÄ±.</p>
{/if}

<style>
  .veil-user-profile {
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 580px;
    background: var(--veil-bg-elevated);
    border-radius: var(--radius-2xl);
    border: 1px solid var(--veil-border);
    overflow: hidden;
    box-shadow: var(--shadow-2xl);
  }

  .veil-up-banner {
    position: relative;
    width: 100%;
    height: 150px;
    background:
      radial-gradient(120% 160% at 15% 0%, var(--veil-brand-subtle), transparent 60%),
      linear-gradient(160deg, #181926, #0e0f17);
    overflow: hidden;
  }

  :global(.veil-up-banner-img) {
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: center;
    display: block;
  }

  .veil-up-banner-overlay {
    position: absolute;
    inset: 0;
    background: linear-gradient(to bottom, transparent 60%, rgba(12, 14, 20, 0.7));
    pointer-events: none;
  }

  .veil-up-banner-edit-btn {
    position: absolute;
    top: var(--space-3);
    right: var(--space-3);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    background: rgba(15, 17, 23, 0.75);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    border: 1px solid rgba(255, 255, 255, 0.15);
    border-radius: var(--radius-full);
    color: #fff;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.2s ease;
    z-index: 10;
  }
  .veil-up-banner-edit-btn:hover {
    background: rgba(15, 17, 23, 0.92);
    border-color: var(--veil-brand);
    transform: translateY(-1px);
  }

  .veil-up-body {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: 0 var(--space-5) var(--space-5);
    background: var(--veil-bg-elevated);
  }

  .veil-up-avatar-section {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    margin-top: -50px;
    position: relative;
    z-index: 20;
  }

  .veil-up-avatar-wrapper {
    position: relative;
    border-radius: var(--radius-full);
    display: inline-flex;
  }

  .veil-up-avatar-wrapper :global(.veil-avatar) {
    border: 5px solid var(--veil-bg-elevated);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
    background: var(--veil-bg-surface);
    overflow: visible;
  }

  .veil-up-avatar-wrapper :global(.veil-presence) {
    border-color: var(--veil-bg-elevated);
    z-index: 30;
    bottom: 2px;
    right: 2px;
  }

  .veil-up-avatar-edit-btn {
    position: absolute;
    bottom: 4px;
    right: 4px;
    width: 32px;
    height: 32px;
    border-radius: var(--radius-full);
    background: var(--veil-brand);
    color: var(--veil-brand-foreground, #fff);
    border: 3px solid var(--veil-bg-elevated);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
    transition: all 0.2s ease;
    z-index: 35;
  }
  .veil-up-avatar-edit-btn:hover {
    transform: scale(1.1);
    background: var(--veil-brand-hover, var(--veil-brand));
  }

  .veil-up-primary-actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-bottom: 4px;
  }

  .veil-up-card {
    background: var(--veil-bg-surface);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-xl);
    padding: var(--space-3) var(--space-4);
  }

  .veil-up-card-label {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--veil-text-muted);
    margin-bottom: var(--space-2);
  }

  .veil-up-name-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
  }

  .veil-user-profile-name {
    font-size: 1.35rem;
    font-weight: 700;
    letter-spacing: var(--tracking-tight);
    color: var(--veil-text-primary);
  }

  .veil-up-presence-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: var(--radius-full);
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-subtle);
    font-size: 11px;
    font-weight: 600;
    color: var(--veil-text-muted);
  }
  .veil-up-presence-pill.online { color: var(--veil-success); border-color: hsl(142 71% 45% / 0.3); }
  .veil-up-presence-pill.away { color: var(--veil-warning); border-color: hsl(38 92% 50% / 0.3); }
  .veil-up-presence-pill.dnd { color: var(--veil-danger); border-color: hsl(0 84% 60% / 0.3); }

  .veil-up-e2ee-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 7px;
    border-radius: var(--radius-full);
    background: color-mix(in srgb, var(--veil-brand) 15%, transparent);
    border: 1px solid color-mix(in srgb, var(--veil-brand) 30%, transparent);
    color: var(--veil-brand);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.05em;
  }

  /* Bot badge â€” same green as the member list so the identity is consistent. */
  .veil-up-bot-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 7px;
    border-radius: var(--radius-full);
    background: hsl(160 84% 39% / 0.15);
    border: 1px solid hsl(160 84% 39% / 0.35);
    color: #10B981;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.05em;
  }

  .veil-up-bot-note {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: var(--radius-full);
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-subtle);
    font-size: var(--text-sm);
    color: var(--veil-text-secondary);
  }

  .veil-user-profile-tag {
    font-size: var(--text-sm);
    color: var(--veil-text-muted);
    font-family: var(--font-mono);
    margin-top: 2px;
  }

  .veil-up-custom-status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--text-xs);
    color: var(--veil-text-primary);
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-md);
    padding: 4px 10px;
    margin-top: var(--space-2);
    font-weight: 500;
  }

  .veil-up-join {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--text-xs);
    color: var(--veil-text-muted);
    margin-top: var(--space-2);
  }

  /* Matte "Åu An Dinliyor / Oynuyor" bloÄŸu â€” glow yok. */
  .veil-up-activity {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: var(--space-2);
    padding: 6px 10px;
    background: #14181F;
    border: 1px solid #252B36;
    border-radius: var(--radius-md);
    max-width: 100%;
  }
  .veil-up-activity-art {
    width: 40px;
    height: 40px;
    border-radius: 8px;
    object-fit: cover;
    flex-shrink: 0;
    background: #0E1116;
  }
  .veil-up-activity-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .veil-up-activity-name {
    font-size: 13px;
    font-weight: 600;
    color: #FFFFFF;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .veil-up-activity-detail,
  .veil-up-activity-elapsed {
    font-size: 11px;
    color: #9CA3AF;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .veil-up-tabs {
    display: flex;
    gap: var(--space-1);
    border-bottom: 1px solid var(--veil-border-subtle);
    padding-bottom: var(--space-1);
  }

  .veil-up-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border: none;
    background: transparent;
    border-radius: var(--radius-md);
    color: var(--veil-text-secondary);
    font-size: var(--text-xs);
    font-weight: 600;
    cursor: pointer;
    transition: all 0.15s ease;
  }

  .veil-up-tab:hover {
    color: var(--veil-text-primary);
    background: var(--veil-bg-surface);
  }

  .veil-up-tab.active {
    color: var(--veil-brand);
    background: color-mix(in srgb, var(--veil-brand) 12%, transparent);
  }

  .veil-up-tab-count {
    padding: 1px 5px;
    background: var(--veil-bg-elevated);
    border-radius: var(--radius-full);
    font-size: 10px;
  }

  .veil-up-bio-text {
    font-size: var(--text-sm);
    color: var(--veil-text-secondary);
    line-height: var(--leading-relaxed);
    user-select: text;
    word-break: break-word;
  }

  .veil-up-roles-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .veil-up-add-role-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--veil-brand);
    padding: 3px 8px;
    border-radius: var(--radius-sm);
    background: var(--veil-brand-subtle);
    border: 1px solid var(--veil-brand-border);
    cursor: pointer;
    transition: background 0.15s ease;
  }
  .veil-up-add-role-btn:hover {
    background: color-mix(in srgb, var(--veil-brand) 25%, transparent);
  }

  .veil-up-roles-list {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }

  .veil-up-role {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    font-size: var(--text-xs);
    font-weight: 600;
    border-radius: var(--radius-full);
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border);
    color: var(--veil-text-secondary);
  }
  .veil-up-role.colored {
    color: var(--role-color, var(--veil-brand));
    border-color: color-mix(in srgb, var(--role-color, var(--veil-brand)) 40%, transparent);
    background: color-mix(in srgb, var(--role-color, var(--veil-brand)) 12%, transparent);
  }

  .veil-up-role-dot {
    width: 8px;
    height: 8px;
    border-radius: var(--radius-full);
    background: var(--veil-text-muted);
  }

  .veil-up-role-remove {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    padding: 2px;
    margin-left: 2px;
    color: inherit;
    opacity: 0.6;
    cursor: pointer;
    border-radius: var(--radius-full);
  }
  .veil-up-role-remove:hover { opacity: 1; background: rgba(255, 255, 255, 0.15); }

  .veil-up-noroles, .veil-up-empty-text {
    font-size: var(--text-xs);
    color: var(--veil-text-muted);
    font-style: italic;
    padding: var(--space-2) 0;
  }

  .veil-up-role-picker {
    margin-top: var(--space-2);
    padding: var(--space-3);
    background: var(--veil-bg-void);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-md);
  }
  .veil-up-picker-title {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--veil-text-muted);
    margin-bottom: var(--space-2);
  }
  .veil-up-picker-grid {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
  }
  .veil-up-picker-item {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    padding: 4px 10px;
    font-size: var(--text-xs);
    font-weight: 500;
    border-radius: var(--radius-md);
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-subtle);
    color: var(--veil-text-secondary);
    cursor: pointer;
  }
  .veil-up-picker-item.assigned {
    background: var(--veil-brand-subtle);
    border-color: var(--veil-brand-border);
    color: var(--veil-brand);
    font-weight: 600;
  }
  .veil-up-picker-dot {
    width: 8px;
    height: 8px;
    border-radius: var(--radius-full);
    background: var(--veil-text-muted);
  }

  .veil-up-dot {
    width: 8px;
    height: 8px;
    border-radius: var(--radius-full);
    background: var(--veil-offline);
  }
  .veil-up-dot.online { background: var(--veil-online); }
  .veil-up-dot.away { background: var(--veil-away); }
  .veil-up-dot.dnd { background: var(--veil-dnd); }

  .veil-up-mutual-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    max-height: 200px;
    overflow-y: auto;
  }

  .veil-up-mutual-item {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);
    border: none;
    background: transparent;
    border-radius: var(--radius-lg);
    cursor: pointer;
    text-align: left;
    transition: background 0.15s ease;
  }
  .veil-up-mutual-item:hover {
    background: var(--veil-bg-elevated);
  }

  .veil-up-space-icon {
    width: 36px;
    height: 36px;
    border-radius: var(--radius-full);
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--veil-text-secondary);
  }

  .veil-up-mutual-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .veil-up-mutual-name {
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--veil-text-primary);
  }
  .veil-up-mutual-tag {
    font-size: var(--text-xs);
    color: var(--veil-text-muted);
    font-family: var(--font-mono);
  }

  .veil-close-profile {
    margin-top: var(--space-2);
    align-self: center;
  }

  /* â”€â”€ 2026 compact profile â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  .ldp {
    width: 100%;
    max-width: 440px;
    margin: 0 auto;
    background: #111317;
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 16px;
    overflow: hidden;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
    color: #e4e4e7;
  }
  .ldp-banner {
    position: relative;
    height: 128px;
    background: linear-gradient(135deg, #1b2430, #0f1419);
  }
  .ldp-banner-img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .ldp-banner-fade {
    position: absolute; inset: 0;
    background: linear-gradient(180deg, rgba(17,19,23,0) 40%, rgba(17,19,23,.85) 100%);
  }
  .ldp-banner-actions {
    position: absolute; top: 10px; right: 10px;
    display: flex; align-items: center; gap: 6px;
  }
  .ldp-glass {
    display: inline-flex; align-items: center; gap: 5px;
    height: 28px; padding: 0 9px;
    border-radius: 999px;
    border: 1px solid rgba(255,255,255,.12);
    background: rgba(0,0,0,.45);
    color: #e4e4e7; font-size: 11px; font-weight: 500;
    backdrop-filter: blur(12px); cursor: pointer;
  }
  .ldp-glass:hover { background: rgba(0,0,0,.65); }
  .ldp-close { width: 28px; padding: 0; justify-content: center; }
  .ldp-avatar-row { padding: 0 18px; }
  .ldp-avatar {
    position: relative; width: 80px; height: 80px;
    margin-top: -40px; border-radius: 999px;
    box-shadow: 0 0 0 4px #111317;
    background: #111317;
  }
  .ldp-avatar :global(.avatar), .ldp-avatar :global(> *) { width: 80px; height: 80px; }
  .ldp-avatar-edit {
    position: absolute; right: -2px; bottom: -2px;
    width: 24px; height: 24px; border-radius: 999px;
    display: inline-flex; align-items: center; justify-content: center;
    border: 2px solid #111317; background: #1f2937; color: #d1d5db; cursor: pointer;
  }
  .ldp-content { padding: 10px 18px 18px; }
  .ldp-name-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
  .ldp-name { font-size: 20px; font-weight: 700; letter-spacing: -0.02em; color: #fff; }
  .ldp-presence {
    display: inline-flex; align-items: center; gap: 4px;
    height: 18px; padding: 0 7px; border-radius: 999px;
    background: rgba(255,255,255,.05); border: 1px solid rgba(255,255,255,.08);
    font-size: 9.5px; font-weight: 600; color: #9ca3af;
  }
  .ldp-presence.on { color: #34d399; border-color: rgba(16,185,129,.3); background: rgba(16,185,129,.08); }
  .ldp-bot {
    height: 16px; padding: 0 6px; border-radius: 4px;
    background: rgba(16,185,129,.15); color: #34d399;
    font-size: 8.5px; font-weight: 800; letter-spacing: .08em;
    display: inline-flex; align-items: center;
  }
  .ldp-e2ee { display: inline-flex; color: #52525b; }
  .ldp-username { margin-top: 3px; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; color: #8b8b93; }
  .ldp-bio { margin: 9px 0 0; font-size: 12px; line-height: 1.45; color: #b4b4bb; white-space: pre-wrap; }
  .ldp-actions { display: flex; align-items: center; gap: 6px; margin-top: 12px; }
  .ldp-btn {
    height: 32px; padding: 0 12px; border-radius: 8px;
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    border: 1px solid rgba(255,255,255,.09); background: rgba(255,255,255,.04);
    color: #d4d4d8; font-size: 11.5px; font-weight: 600; cursor: pointer;
  }
  .ldp-btn:hover { background: rgba(255,255,255,.08); }
  .ldp-btn.primary { flex: 1; background: #10b981; border-color: #10b981; color: #08110d; }
  .ldp-btn.primary:hover { background: #34d399; }
  .ldp-btn:not(.primary) { flex: 1; }
  .ldp-more { flex: 0 0 34px !important; width: 34px; padding: 0; font-size: 15px; color: #a1a1aa; }
  .ldp-tabs { display: flex; gap: 14px; margin-top: 14px; border-bottom: 1px solid rgba(255,255,255,.07); }
  .ldp-tab {
    position: relative; padding: 0 0 8px; border: 0; background: transparent;
    color: #8b8b93; font-size: 11.5px; font-weight: 600; cursor: pointer;
  }
  .ldp-tab.active { color: #f4f4f5; }
  .ldp-tab.active::after {
    content: ''; position: absolute; left: 0; right: 0; bottom: -1px;
    height: 2px; border-radius: 2px; background: #10b981;
  }
  .ldp-tab em { font-style: normal; margin-left: 4px; color: #71717a; font-size: 9.5px; }
  .ldp-section { margin-top: 14px; }
  .ldp-section-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 7px; font-size: 10px; font-weight: 700; letter-spacing: .06em; color: #71717a; text-transform: uppercase; }
  .ldp-add-role { width: 20px; height: 20px; border-radius: 5px; border: 1px solid rgba(255,255,255,.09); background: transparent; color: #a1a1aa; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
  .ldp-roles { display: flex; flex-wrap: wrap; gap: 5px; }
  .ldp-role {
    display: inline-flex; align-items: center; gap: 5px;
    height: 22px; padding: 0 8px; border-radius: 999px;
    font-size: 10.5px; font-weight: 600;
    background: rgba(255,255,255,.05); border: 1px solid rgba(255,255,255,.1); color: #d4d4d8;
  }
  .ldp-role i { width: 6px; height: 6px; border-radius: 999px; }
  .ldp-role button { border: 0; background: transparent; color: inherit; opacity: .5; cursor: pointer; padding: 0; font-size: 12px; line-height: 1; }
  .ldp-role button:hover { opacity: 1; }
  .ldp-muted { font-size: 11px; color: #71717a; }
  .ldp-picker { margin-top: 8px; display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }
  .ldp-picker-item { display: flex; align-items: center; gap: 6px; padding: 5px 7px; border-radius: 6px; border: 1px solid rgba(255,255,255,.07); background: rgba(255,255,255,.03); color: #d4d4d8; font-size: 10.5px; cursor: pointer; text-align: left; }
  .ldp-picker-item i { width: 6px; height: 6px; border-radius: 999px; }
  .ldp-divider { height: 1px; margin: 14px 0 10px; background: rgba(255,255,255,.07); }
  .ldp-meta { display: flex; flex-direction: column; gap: 7px; }
  .ldp-meta-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 11px; color: #71717a; }
  .ldp-meta-row b { font-weight: 500; color: #d4d4d8; text-align: right; }
  .ldp-list { display: flex; flex-direction: column; gap: 2px; margin-top: 10px; max-height: 220px; overflow-y: auto; }
  .ldp-list-row { display: flex; align-items: center; gap: 8px; padding: 6px; border: 0; border-radius: 7px; background: transparent; color: #d4d4d8; font-size: 12px; text-align: left; cursor: pointer; }
  .ldp-list-row:hover { background: rgba(255,255,255,.05); }
  .ldp-space-icon { width: 24px; height: 24px; border-radius: 7px; background: #1f2937; color: #9ca3af; display: inline-flex; align-items: center; justify-content: center; font-size: 9px; font-weight: 700; }
  .ldp-empty { padding: 18px 0; text-align: center; }

</style>

