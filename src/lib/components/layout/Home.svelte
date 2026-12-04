<script lang="ts">
  /**
   * Home â€” Discord-style main surface:
   * - 'friends' (default): unified Friends bar & list with instant 1:1 DM & calling
   * - 'discover': Community discovery, user's communities, and invite redemption
   */
  import { onMount, onDestroy } from 'svelte';
  import { listen } from '@tauri-apps/api/event';
  import { friendsStore } from '$lib/stores/friends';
  import { spaceStore } from '$lib/stores/spaces';
  import { uiStore } from '$lib/stores/ui';
  import { toastStore, unreadNotificationCount } from '$lib/stores/notifications';
  import NotificationCenter from '../ui/NotificationCenter.svelte';
  import { spaceApi, type SpaceInfo } from '$lib/api/tauri';
  import Avatar from '../ui/Avatar.svelte';
  import BannerImage from '../ui/BannerImage.svelte';
  import Icon from '../ui/Icon.svelte';
  import FriendList from '../social/FriendList.svelte';

  let notifOpen = $state(false);

  const spaces = $derived($spaceStore);
  const homeView = $derived(spaces.homeView);

  let inviteCode = $state('');
  let redeeming = $state(false);

  // AÃ§Ä±k TopluluklarÄ± KeÅŸfet
  let discoverSearch = $state('');
  let discoverSpaces = $state<SpaceInfo[]>([]);
  let searchingPublic = $state(false);
  let joiningSpaceId = $state<string | null>(null);

  const unlistens: Array<() => void> = [];
  let searchDebounce: ReturnType<typeof setTimeout> | null = null;

  onMount(() => {
    void friendsStore.load();
    void spaceStore.loadSpaces();
    void spaceStore.loadDms();
    void searchPublicSpaces();

    listen('spaces:changed', () => {
      void searchPublicSpaces();
      void spaceStore.loadSpaces();
    }).then(u => unlistens.push(u)).catch(() => {});

    listen('space:deleted', () => {
      void searchPublicSpaces();
      void spaceStore.loadSpaces();
    }).then(u => unlistens.push(u)).catch(() => {});

    listen('channels:changed', () => {
      void spaceStore.loadDms();
    }).then(u => unlistens.push(u)).catch(() => {});
  });

  onDestroy(() => {
    for (const u of unlistens) {
      u();
    }
    if (searchDebounce) clearTimeout(searchDebounce);
  });

  async function searchPublicSpaces() {
    searchingPublic = true;
    try {
      discoverSpaces = await spaceApi.searchPublic(discoverSearch.trim() || undefined);
    } catch {
      // ignore
    } finally {
      searchingPublic = false;
    }
  }

  function debouncedSearch() {
    if (searchDebounce) clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      void searchPublicSpaces();
    }, 350);
  }

  async function joinPublicSpace(sp: SpaceInfo) {
    if (joiningSpaceId) return;
    joiningSpaceId = sp.id;
    try {
      const space = await spaceStore.joinPublic(sp.customLink || sp.id);
      toastStore.success(`TopluluÄŸa katÄ±ldÄ±n: ${space.name}`);
      void uiStore.navigateSpace(space.id);
    } catch (err) {
      toastStore.error(`TopluluÄŸa katÄ±lÄ±namadÄ±: ${String(err).replace(/^Error:\s*/, '')}`);
    } finally {
      joiningSpaceId = null;
    }
  }

  async function redeemInvite() {
    const raw = inviteCode.trim();
    if (!raw || redeeming) return;
    redeeming = true;
    try {
      let code = raw;
      if (raw.includes('code=')) {
        code = new URLSearchParams(raw.split('?')[1] ?? '').get('code') ?? raw;
      } else {
        const cleaned = raw
          .replace(/^https?:\/\//i, '')
          .replace(/^veilanon:\/\//i, '')
          .replace(/^(?:www\.)?veilanon\.(?:com|com\.tr|online|info)\//i, '');
        const segs = cleaned.split('/').filter(Boolean);
        if (segs.length > 1 && ['invite', 'join', 'c', 'server', 'space'].includes(segs[0].toLowerCase())) {
          code = segs[1].split(/[?#]/)[0];
        } else if (segs.length === 1) {
          code = segs[0].split(/[?#]/)[0];
        }
      }
      code = code.trim().replace(/^@/, '');
      const space = await spaceStore.redeem(code);
      toastStore.success(`TopluluÄŸa katÄ±ldÄ±n: ${space.name}`);
      inviteCode = '';
      void uiStore.navigateSpace(space.id);
    } catch {
      toastStore.error('Davet kodu veya baÄŸlantÄ±sÄ± geÃ§ersiz ya da sÃ¼resi dolmuÅŸ.');
    } finally {
      redeeming = false;
    }
  }
</script>

<div class="veil-home">
  {#if homeView === 'friends'}
    <FriendList
      onOpenDiscover={() => spaceStore.setHomeView('discover')}
      {notifOpen}
      onToggleNotif={() => (notifOpen = !notifOpen)}
    />
  {:else}
    <!-- Discord-style Discover top bar (matches --header-height) -->
    <header class="veil-discover-header">
      <div class="veil-discover-header-left">
        <span class="veil-discover-header-icon" aria-hidden="true">
          <Icon name="compass" size={18} />
        </span>
        <h2 class="veil-discover-header-title">TopluluklarÄ± KeÅŸfet</h2>
        <div class="veil-discover-sep" aria-hidden="true"></div>
        <button
          type="button"
          class="veil-discover-back-btn"
          onclick={() => spaceStore.setHomeView('friends')}
        >
          <Icon name="users" size={14} />
          <span>ArkadaÅŸlar</span>
        </button>
      </div>

      <div class="veil-discover-header-right">
        <button
          type="button"
          class="btn btn-primary btn-sm"
          onclick={() => uiStore.openModal('create-space')}
        >
          <Icon name="plus" size={14} />
          <span>Topluluk OluÅŸtur</span>
        </button>
        <button
          type="button"
          class="btn-icon veil-home-notif-btn"
          title="Bildirimler"
          aria-label="Bildirimler"
          aria-expanded={notifOpen}
          onclick={() => (notifOpen = !notifOpen)}
        >
          <Icon name="bell" size={16} />
          {#if $unreadNotificationCount > 0}
            <span class="veil-home-notif-badge">
              {$unreadNotificationCount > 99 ? '99+' : $unreadNotificationCount}
            </span>
          {/if}
        </button>
      </div>
    </header>

    <div class="veil-discover-scroll">
      <div class="veil-discover-inner">
        <!-- Invite Join Strip -->
        <section class="veil-discover-card" aria-label="Davet kodu ile katÄ±l">
          <div class="veil-discover-card-head">
            <h3>Davet Linki veya Kodu ile KatÄ±l</h3>
            <p>Bir arkadaÅŸÄ±nÄ±n paylaÅŸtÄ±ÄŸÄ± sunucu davet baÄŸlantÄ±sÄ±nÄ± veya kodunu yapÄ±ÅŸtÄ±rarak anÄ±nda katÄ±l.</p>
          </div>
          <div class="veil-invite-row">
            <input
              class="veil-input veil-mono-input"
              bind:value={inviteCode}
              placeholder="ttmadethat.shop/join/â€¦ veya davet kodu"
              aria-label="Davet linki veya kodu"
              maxlength={120}
              autocomplete="off"
              onkeydown={(e) => { if (e.key === 'Enter') void redeemInvite(); }}
            />
            <button
              type="button"
              class="btn btn-primary"
              onclick={() => void redeemInvite()}
              disabled={!inviteCode.trim() || redeeming}
            >
              {redeeming ? 'KatÄ±lÄ±yorâ€¦' : 'Sunucuya KatÄ±l'}
            </button>
          </div>
        </section>

        <!-- User's Spaces -->
        {#if spaces.spaces.length > 0}
          <section class="veil-discover-section" aria-label="TopluluklarÄ±n">
            <div class="veil-discover-section-head">
              <h3>TopluluklarÄ±n ({spaces.spaces.length})</h3>
            </div>
            <div class="veil-my-spaces-grid">
              {#each spaces.spaces as space (space.id)}
                <button
                  type="button"
                  class="veil-space-row"
                  onclick={() => void uiStore.navigateSpace(space.id)}
                >
                  <span class="veil-space-row-icon" aria-hidden="true">
                    <Avatar name={space.name} hash={space.iconHash} size="md" />
                  </span>
                  <span class="veil-space-row-info">
                    <span class="veil-space-row-name">{space.name}</span>
                    <span class="veil-space-row-meta">
                      {space.memberCount} Ã¼ye{space.isOwner ? ' Â· Sahip' : ''}
                    </span>
                  </span>
                  <Icon name="arrow-right" size={14} />
                </button>
              {/each}
            </div>
          </section>
        {/if}

        <!-- Public Communities -->
        <section class="veil-discover-section" aria-label="AÃ§Ä±k topluluklar">
          <div class="veil-discover-section-head">
            <div class="veil-discover-section-title">
              <Icon name="compass" size={16} />
              <h3>AÃ§Ä±k Topluluklar</h3>
            </div>
            <div class="veil-discover-search-box">
              <Icon name="search" size={14} />
              <input
                type="search"
                class="veil-discover-search-input"
                placeholder="Topluluk araâ€¦"
                bind:value={discoverSearch}
                oninput={debouncedSearch}
              />
            </div>
          </div>

          {#if searchingPublic}
            <div class="veil-home-loading">
              <div class="veil-spinner"></div>
              <span>AÃ§Ä±k topluluklar taranÄ±yorâ€¦</span>
            </div>
          {:else if discoverSpaces.length === 0}
            <div class="veil-home-empty">
              <div class="veil-home-empty-icon"><Icon name="compass" size={38} /></div>
              <p>AÃ§Ä±k topluluk bulunamadÄ±</p>
              <span>Topluluk ayarlarÄ±ndan kendi topluluÄŸunu herkese aÃ§Ä±k hale getirebilirsin.</span>
            </div>
          {:else}
            <div class="veil-communities-grid">
              {#each discoverSpaces as sp (sp.id)}
                {@const isJoined = spaces.spaces.some(s => s.id === sp.id)}
                <div class="veil-community-card">
                  <div class="veil-community-card-banner">
                    {#if sp.bannerHash}
                      <BannerImage hash={sp.bannerHash} alt="" class="veil-community-banner-img" />
                    {/if}
                  </div>

                  <div class="veil-community-card-body">
                    <div class="veil-community-card-top">
                      <div class="veil-community-card-avatar-wrap">
                        <Avatar name={sp.name} hash={sp.iconHash} size="md" />
                      </div>
                      <div class="veil-community-card-info">
                        <span class="veil-community-name">{sp.name}</span>
                        <span class="veil-community-members">
                          <span class="veil-online-dot"></span>
                          {sp.memberCount || 1} Ã¼ye
                        </span>
                      </div>
                    </div>

                    <p class="veil-community-desc">
                      {sp.description || 'Bu topluluk gizlilik odaklÄ± sohbet ve paylaÅŸÄ±mlar iÃ§in aÃ§Ä±lmÄ±ÅŸtÄ±r.'}
                    </p>

                    <div class="veil-community-card-footer">
                      {#if sp.customLink}
                        <span class="veil-community-link-tag">/{sp.customLink}</span>
                      {:else}
                        <span></span>
                      {/if}
                      {#if isJoined}
                        <button
                          type="button"
                          class="btn btn-secondary btn-sm"
                          onclick={() => void uiStore.navigateSpace(sp.id)}
                        >
                          <Icon name="check" size={13} />
                          <span>GÃ¶rÃ¼ntÃ¼le</span>
                        </button>
                      {:else}
                        <button
                          type="button"
                          class="btn btn-primary btn-sm"
                          onclick={() => void joinPublicSpace(sp)}
                          disabled={joiningSpaceId === sp.id}
                        >
                          {joiningSpaceId === sp.id ? 'KatÄ±lÄ±yorâ€¦' : 'KatÄ±l'}
                        </button>
                      {/if}
                    </div>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </section>
      </div>
    </div>
  {/if}

  <NotificationCenter open={notifOpen} onClose={() => (notifOpen = false)} />
</div>

<style>
  .veil-home {
    flex: 1;
    min-width: 0;
    min-height: 0;
    height: 100%;
    display: flex;
    flex-direction: column;
    background: var(--veil-bg-base);
    overflow: hidden;
  }

  .veil-discover-header {
    height: var(--header-height);
    min-height: var(--header-height);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 var(--space-4);
    border-bottom: 1px solid var(--veil-border-subtle);
    background: var(--veil-bg-base);
    flex-shrink: 0;
    gap: var(--space-3);
  }
  .veil-discover-header-left {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }
  .veil-discover-header-icon {
    display: inline-flex;
    align-items: center;
    color: var(--veil-text-muted);
  }
  .veil-discover-header-title {
    font-size: var(--text-md);
    font-weight: 700;
    color: var(--veil-text-primary);
    margin: 0;
    white-space: nowrap;
  }
  .veil-discover-sep {
    width: 1px;
    height: 18px;
    background: var(--veil-border);
    margin: 0 var(--space-1);
  }
  .veil-discover-back-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px;
    border-radius: var(--radius-md);
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--veil-text-secondary);
    transition: background var(--t-fast), color var(--t-fast);
  }
  .veil-discover-back-btn:hover {
    background: var(--veil-bg-overlay);
    color: var(--veil-text-primary);
  }
  .veil-discover-header-right {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .veil-home-notif-btn {
    position: relative;
  }
  .veil-home-notif-badge {
    position: absolute;
    top: 2px;
    right: 2px;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: var(--radius-full);
    background: var(--veil-danger);
    color: #fff;
    font-size: 10px;
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 2px solid var(--veil-bg-base);
  }

  .veil-discover-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-5) var(--space-6);
  }
  .veil-discover-inner {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
    max-width: 1080px;
    width: 100%;
    margin: 0 auto;
  }

  .veil-discover-card {
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-xl);
    padding: var(--space-4) var(--space-5);
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .veil-discover-card-head h3 {
    font-size: var(--text-md);
    font-weight: 700;
    color: var(--veil-text-primary);
    margin: 0 0 2px;
  }
  .veil-discover-card-head p {
    font-size: var(--text-sm);
    color: var(--veil-text-muted);
    margin: 0;
  }
  .veil-invite-row {
    display: flex;
    gap: var(--space-2);
    align-items: center;
  }
  .veil-invite-row .veil-input {
    flex: 1;
    min-width: 0;
  }

  .veil-discover-section {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .veil-discover-section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    flex-wrap: wrap;
  }
  .veil-discover-section-title {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--veil-text-primary);
  }
  .veil-discover-section-head h3 {
    font-size: var(--text-sm);
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: var(--tracking-wider);
    color: var(--veil-text-muted);
    margin: 0;
  }
  .veil-discover-search-box {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    background: var(--veil-bg-void);
    border: 1px solid var(--veil-border);
    border-radius: var(--radius-md);
    padding: 6px 10px;
    color: var(--veil-text-muted);
    min-width: 240px;
  }
  .veil-discover-search-box:focus-within {
    border-color: var(--veil-border-focus);
  }
  .veil-discover-search-input {
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    outline: none;
    color: var(--veil-text-primary);
    font-size: var(--text-sm);
  }

  .veil-my-spaces-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
    gap: var(--space-2);
  }
  .veil-space-row {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-lg);
    cursor: pointer;
    color: var(--veil-text-secondary);
    transition: background var(--t-fast), border-color var(--t-fast), color var(--t-fast);
    text-align: left;
  }
  .veil-space-row:hover {
    background: var(--veil-bg-overlay);
    border-color: var(--veil-border);
    color: var(--veil-text-primary);
  }
  .veil-space-row-icon {
    flex-shrink: 0;
    display: inline-flex;
  }
  .veil-space-row-info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .veil-space-row-name {
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--veil-text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .veil-space-row-meta {
    font-size: var(--text-xs);
    color: var(--veil-text-muted);
  }

  .veil-communities-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: var(--space-3);
  }
  .veil-community-card {
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-xl);
    overflow: hidden;
    display: flex;
    flex-direction: column;
    transition: border-color var(--t-fast), transform var(--t-fast);
  }
  .veil-community-card:hover {
    border-color: var(--veil-border);
    transform: translateY(-2px);
  }
  .veil-community-card-banner {
    position: relative;
    width: 100%;
    height: 76px;
    background: linear-gradient(135deg, var(--veil-bg-surface), var(--veil-bg-void));
  }
  :global(.veil-community-banner-img) {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .veil-community-card-body {
    padding: var(--space-3);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    flex: 1;
  }
  .veil-community-card-top {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .veil-community-card-avatar-wrap {
    flex-shrink: 0;
  }
  .veil-community-card-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .veil-community-name {
    font-size: var(--text-sm);
    font-weight: 700;
    color: var(--veil-text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .veil-community-members {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--text-xs);
    color: var(--veil-text-muted);
  }
  .veil-online-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--veil-online);
    display: inline-block;
  }
  .veil-community-desc {
    font-size: var(--text-xs);
    color: var(--veil-text-secondary);
    line-height: var(--leading-relaxed);
    margin: 0;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    flex: 1;
  }
  .veil-community-card-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding-top: var(--space-2);
    border-top: 1px solid var(--veil-border-subtle);
    margin-top: auto;
  }
  .veil-community-link-tag {
    font-size: 11px;
    font-family: var(--font-mono);
    color: var(--veil-brand);
    background: var(--veil-brand-subtle);
    padding: 2px 7px;
    border-radius: var(--radius-sm);
    max-width: 110px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .veil-home-loading {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-3);
    padding: var(--space-8);
    color: var(--veil-text-muted);
    font-size: var(--text-sm);
  }
  .veil-home-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-8) var(--space-4);
    text-align: center;
    color: var(--veil-text-muted);
  }
  .veil-home-empty-icon {
    color: var(--veil-text-disabled);
    margin-bottom: var(--space-1);
  }
  .veil-home-empty p {
    font-weight: 600;
    color: var(--veil-text-secondary);
  }
  .veil-home-empty span {
    font-size: var(--text-sm);
    max-width: 40ch;
    line-height: var(--leading-relaxed);
  }
</style>
