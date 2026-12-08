<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { listen } from '@tauri-apps/api/event';
  import { uiStore } from '$lib/stores/ui';
  import { friendsStore } from '$lib/stores/friends';
  import { socialApi, type UserProfileInfo } from '$lib/api/tauri';
  import { getProfileGradient } from '$lib/constants/profileGradients';
  import type { Channel } from '$lib/stores/spaces';
  import Avatar from '../ui/Avatar.svelte';
  import BannerImage from '../ui/BannerImage.svelte';
  import Icon from '../ui/Icon.svelte';
  import LinkifiedText from '../ui/LinkifiedText.svelte';

  let { dmChannel }: { dmChannel: Channel } = $props();

  const friends = $derived($friendsStore.friends);

  const peerFriend = $derived.by(() => {
    if (dmChannel.peerId) {
      const byId = friends.find(f => f.userId === dmChannel.peerId);
      if (byId) return byId;
    }
    if (dmChannel.name) {
      return (
        friends.find(
          f =>
            f.displayName === dmChannel.name ||
            f.username === dmChannel.name ||
            `@${f.username}` === dmChannel.name
        ) ?? null
      );
    }
    return null;
  });

  const targetUserId = $derived(dmChannel.peerId || peerFriend?.userId || '');

  let fullProfile = $state<UserProfileInfo | null>(null);
  let mutualSpacesCount = $state(0);
  let mutualFriendsCount = $state(0);
  let loading = $state(false);

  $effect(() => {
    const uid = targetUserId;
    fullProfile = null;
    mutualSpacesCount = 0;
    mutualFriendsCount = 0;
    if (!uid) return;

    let cancelled = false;
    loading = true;
    const refreshPeer = () => {
      Promise.all([
        socialApi.getUserProfile(uid).catch(() => null),
        invoke<Array<{ id: string }>>('get_mutual_spaces', { userId: uid }).catch(() => []),
        invoke<Array<{ userId: string }>>('get_mutual_friends', { userId: uid }).catch(() => []),
      ])
        .then(([profile, spaces, mFriends]) => {
          if (cancelled) return;
          fullProfile = profile;
          mutualSpacesCount = Array.isArray(spaces) ? spaces.length : 0;
          mutualFriendsCount = Array.isArray(mFriends) ? mFriends.length : 0;
        })
        .finally(() => {
          if (!cancelled) loading = false;
        });
    };
    refreshPeer();

    let unlistenUser: (() => void) | null = null;
    void listen<{ id?: string; userId?: string; user_id?: string }>('user:updated', (e) => {
      const evId = e.payload?.id ?? e.payload?.userId ?? e.payload?.user_id;
      if (!cancelled && evId === uid) {
        socialApi.getUserProfile(uid).then((profile) => {
          if (!cancelled && profile) fullProfile = profile;
        }).catch(() => {});
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenUser = fn;
    }).catch(() => {});

    return () => {
      cancelled = true;
      unlistenUser?.();
    };
  });

  const displayName = $derived(
    fullProfile?.displayName ||
      peerFriend?.displayName ||
      dmChannel.name ||
      'Kullanıcı'
  );
  const username = $derived(
    fullProfile?.username || peerFriend?.username || ''
  );
  const avatarHash = $derived(
    fullProfile?.avatarHash ?? peerFriend?.avatarHash ?? dmChannel.avatarHash ?? null
  );
  const bannerHash = $derived(fullProfile?.bannerHash ?? null);
  const activeProfileGradient = $derived(
    getProfileGradient(fullProfile?.profileGradient ?? peerFriend?.profileGradient ?? null)
  );
  const bio = $derived(fullProfile?.bio?.trim() || '');
  const customStatus = $derived(fullProfile?.customStatus?.trim() || '');
  const onlineStatus = $derived.by(() => {
    const raw =
      fullProfile?.onlineStatus ||
      peerFriend?.onlineStatus ||
      dmChannel.onlineStatus ||
      'offline';
    return (raw === 'invisible' ? 'offline' : raw) as 'online' | 'away' | 'dnd' | 'offline';
  });

  const joinedLabel = $derived.by(() => {
    const ts = fullProfile?.createdAt;
    if (!ts || ts <= 0) return null;
    return new Date(ts * 1000).toLocaleDateString('tr-TR', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  });

  const fallbackGradient = $derived.by(() => {
    const seedStr = username || displayName || targetUserId || 'ld';
    let h = 0;
    for (let i = 0; i < seedStr.length; i++) {
      h = (h * 31 + seedStr.charCodeAt(i)) >>> 0;
    }
    const hue = h % 360;
    const hue2 = (hue + 28) % 360;
    return `linear-gradient(135deg, hsl(${hue} 24% 20%) 0%, hsl(${hue2} 18% 12%) 100%)`;
  });

  function openFullProfile(initialTab: 'overview' | 'mutual_spaces' | 'mutual_friends' = 'overview') {
    if (!targetUserId) return;
    uiStore.openModal('user-profile', {
      userId: targetUserId,
      username: username || displayName,
      displayName,
      avatarHash,
      profileGradient: activeProfileGradient?.id ?? null,
      onlineStatus,
      initialTab,
    });
  }
</script>

<aside
  class="veil-dm-profile-sidebar"
  class:has-gradient={!!activeProfileGradient}
  class:tone-light={activeProfileGradient?.tone === 'light'}
  style={activeProfileGradient ? `background: ${activeProfileGradient.gradient};` : undefined}
  aria-label="Kullanıcı profili paneli"
>
  <div class="veil-dmp-scroll">
    <!-- Banner -->
    <div class="veil-dmp-banner" style="background: {fallbackGradient};">
      {#if bannerHash}
        <BannerImage hash={bannerHash} alt="{displayName} banner" class="veil-dmp-banner-img" animate />
      {/if}
    </div>

    <!-- Avatar overhanging bottom-left of banner -->
    <div class="veil-dmp-avatar-row">
      <div class="veil-dmp-avatar-ring">
        <Avatar name={displayName} hash={avatarHash} presence={onlineStatus} size="2xl" animate />
      </div>
    </div>

    <!-- Identity block -->
    <div class="veil-dmp-identity">
      <h2 class="veil-dmp-name">{displayName}</h2>
      {#if username}
        <div class="veil-dmp-handle">@{username}</div>
      {/if}
      {#if customStatus}
        <div class="veil-dmp-status">{customStatus}</div>
      {/if}
    </div>

    <!-- Details card -->
    <div class="veil-dmp-card">
      {#if bio}
        <div class="veil-dmp-section">
          <div class="veil-dmp-label">HAKKIMDA</div>
          <p class="veil-dmp-bio"><LinkifiedText text={bio} /></p>
        </div>
        <div class="veil-dmp-divider"></div>
      {/if}

      <div class="veil-dmp-section">
        <div class="veil-dmp-label">ŞU TARİHTEN BERİ ÜYE</div>
        <div class="veil-dmp-meta-value">
          {#if loading && !fullProfile}
            Yükleniyor…
          {:else}
            {joinedLabel ?? 'Gizli'}
          {/if}
        </div>
      </div>

      <div class="veil-dmp-divider"></div>

      <div class="veil-dmp-mutuals">
        <button
          type="button"
          class="veil-dmp-mutual-row"
          disabled={!targetUserId}
          onclick={() => openFullProfile('mutual_spaces')}
        >
          <span>{mutualSpacesCount} Ortak Sunucu</span>
          <Icon name="arrow-right" size={13} />
        </button>
        <button
          type="button"
          class="veil-dmp-mutual-row"
          disabled={!targetUserId}
          onclick={() => openFullProfile('mutual_friends')}
        >
          <span>{mutualFriendsCount} Ortak Arkadaş</span>
          <Icon name="arrow-right" size={13} />
        </button>
      </div>
    </div>
  </div>

  <!-- Footer CTA -->
  <div class="veil-dmp-footer">
    <button
      type="button"
      class="veil-dmp-full-btn"
      disabled={!targetUserId}
      onclick={() => openFullProfile('overview')}
    >
      Profilin Tamamını Görüntüle
    </button>
  </div>
</aside>

<style>
  .veil-dm-profile-sidebar {
    grid-area: members;
    width: 330px;
    height: 100%;
    min-height: 0;
    background: var(--veil-bg-elevated);
    border-left: 1px solid var(--veil-border-subtle);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .veil-dmp-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding-bottom: 16px;
  }

  .veil-dmp-banner {
    width: 100%;
    height: 105px;
    position: relative;
    overflow: hidden;
    flex-shrink: 0;
  }

  .veil-dmp-banner :global(.veil-dmp-banner-img) {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .veil-dmp-avatar-row {
    padding: 0 16px;
    margin-top: -42px;
    position: relative;
    z-index: 2;
  }

  .veil-dmp-avatar-ring {
    width: 92px;
    height: 92px;
    border-radius: 50%;
    background: var(--veil-bg-elevated);
    padding: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .veil-dmp-identity {
    padding: 8px 16px 12px;
  }

  .veil-dmp-name {
    margin: 0;
    font-size: 18px;
    font-weight: 700;
    color: var(--veil-text-primary);
    line-height: 1.25;
    word-break: break-word;
  }

  .veil-dmp-handle {
    font-size: 13px;
    font-weight: 500;
    color: var(--veil-text-secondary);
    margin-top: 2px;
  }

  .veil-dmp-status {
    margin-top: 8px;
    font-size: 12.5px;
    color: var(--veil-text-secondary);
    line-height: 1.4;
    word-break: break-word;
  }

  .veil-dmp-card {
    margin: 0 16px;
    padding: 12px;
    background: var(--veil-bg-surface);
    border: 1px solid var(--veil-border);
    border-radius: 10px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .veil-dmp-section {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .veil-dmp-label {
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: var(--veil-text-muted);
  }

  .veil-dmp-bio {
    margin: 0;
    font-size: 13px;
    color: var(--veil-text-primary);
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .veil-dmp-meta-value {
    font-size: 13px;
    color: var(--veil-text-primary);
    font-weight: 500;
  }

  .veil-dmp-divider {
    height: 1px;
    background: var(--veil-border-subtle);
  }

  .veil-dmp-mutuals {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .veil-dmp-mutual-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: 6px 4px;
    border-radius: 6px;
    background: transparent;
    border: none;
    color: var(--veil-text-secondary);
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    text-align: left;
    transition: background var(--t-fast), color var(--t-fast);
  }

  .veil-dmp-mutual-row:hover:not(:disabled) {
    background: var(--veil-bg-overlay);
    color: var(--veil-text-primary);
  }

  .veil-dmp-mutual-row:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .veil-dmp-footer {
    padding: 12px 16px;
    border-top: 1px solid var(--veil-border-subtle);
    background: var(--veil-bg-elevated);
    flex-shrink: 0;
  }

  .veil-dmp-full-btn {
    width: 100%;
    height: 36px;
    display: flex;
    align-items: center;
    justify-content: center;
    border: 1px solid var(--veil-border-subtle);
    border-radius: 8px;
    background: var(--veil-bg-surface);
    color: var(--veil-text-primary);
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: background var(--t-fast), color var(--t-fast);
  }

  .veil-dmp-full-btn:hover:not(:disabled) {
    background: var(--veil-bg-overlay);
    color: var(--veil-text-primary);
  }

  .veil-dmp-full-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .veil-dm-profile-sidebar.has-gradient {
    color: #e4e4e7;
  }
  .veil-dm-profile-sidebar.has-gradient .veil-dmp-avatar-ring {
    background: rgba(15, 23, 42, 0.58);
  }
  .veil-dm-profile-sidebar.has-gradient .veil-dmp-name {
    color: #f8fafc;
  }
  .veil-dm-profile-sidebar.has-gradient .veil-dmp-handle,
  .veil-dm-profile-sidebar.has-gradient .veil-dmp-status {
    color: rgba(241, 245, 249, 0.82);
  }
  .veil-dm-profile-sidebar.has-gradient .veil-dmp-card {
    background: rgba(12, 16, 24, 0.56);
    border-color: rgba(255, 255, 255, 0.14);
    backdrop-filter: blur(10px);
  }
  .veil-dm-profile-sidebar.has-gradient .veil-dmp-footer {
    background: rgba(10, 13, 20, 0.42);
    border-top-color: rgba(255, 255, 255, 0.14);
  }
  .veil-dm-profile-sidebar.has-gradient .veil-dmp-full-btn {
    background: rgba(255, 255, 255, 0.08);
    border-color: rgba(255, 255, 255, 0.16);
    color: #f3f4f6;
  }
  .veil-dm-profile-sidebar.has-gradient .veil-dmp-full-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.15);
    color: #ffffff;
  }

  .veil-dm-profile-sidebar.tone-light {
    color: #111827;
    border-left-color: rgba(17, 24, 39, 0.14);
  }
  .veil-dm-profile-sidebar.tone-light .veil-dmp-avatar-ring {
    background: rgba(255, 255, 255, 0.78);
  }
  .veil-dm-profile-sidebar.tone-light .veil-dmp-name,
  .veil-dm-profile-sidebar.tone-light .veil-dmp-bio,
  .veil-dm-profile-sidebar.tone-light .veil-dmp-meta-value {
    color: #111827;
  }
  .veil-dm-profile-sidebar.tone-light .veil-dmp-handle,
  .veil-dm-profile-sidebar.tone-light .veil-dmp-status,
  .veil-dm-profile-sidebar.tone-light .veil-dmp-label,
  .veil-dm-profile-sidebar.tone-light .veil-dmp-mutual-row {
    color: #374151;
  }
  .veil-dm-profile-sidebar.tone-light .veil-dmp-card {
    background: rgba(255, 255, 255, 0.62);
    border-color: rgba(17, 24, 39, 0.14);
  }
  .veil-dm-profile-sidebar.tone-light .veil-dmp-divider {
    background: rgba(17, 24, 39, 0.12);
  }
  .veil-dm-profile-sidebar.tone-light .veil-dmp-mutual-row:hover:not(:disabled) {
    background: rgba(17, 24, 39, 0.09);
    color: #111827;
  }
  .veil-dm-profile-sidebar.tone-light .veil-dmp-footer {
    background: rgba(255, 255, 255, 0.46);
    border-top-color: rgba(17, 24, 39, 0.12);
  }
  .veil-dm-profile-sidebar.tone-light .veil-dmp-full-btn {
    background: rgba(17, 24, 39, 0.07);
    border-color: rgba(17, 24, 39, 0.16);
    color: #111827;
  }
  .veil-dm-profile-sidebar.tone-light .veil-dmp-full-btn:hover:not(:disabled) {
    background: rgba(17, 24, 39, 0.14);
    color: #111827;
  }
</style>
