import { writable, get } from 'svelte/store';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { friendApi, type FriendInfo, type FriendStatus } from '$lib/api/tauri';
import { toastStore } from './notifications';

interface FriendsState {
  friends: FriendInfo[];
  loading: boolean;
  error: string | null;
}

/**
 * Normalizes a user-entered handle, `@username`, or profile/friend share URL
 * (`https://ttmadethat.shop/u/alice`, `veilanon://friend/alice`, etc.) into a clean handle.
 */
export function normalizeFriendInput(input: string): string {
  let clean = input.trim();
  const lower = clean.toLowerCase();
  for (const marker of ['/u/', '/user/', '/profile/', '/friend-request/', '/add-friend/', '/friend/']) {
    const idx = lower.indexOf(marker);
    if (idx !== -1) {
      clean = clean.slice(idx + marker.length);
      break;
    }
  }
  return clean.split('?')[0].split('#')[0].split('/')[0].trim().replace(/^@+/, '').trim();
}

function createFriendsStore() {
  const { subscribe, update, set } = writable<FriendsState>({
    friends: [],
    loading: false,
    error: null,
  });

  const knownIncomingIds = new Set<string>();
  let hasInitialized = false;
  let loadTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightLoad: Promise<FriendInfo[]> | null = null;
  let pendingReload = false;
  let pollInterval: ReturnType<typeof setInterval> | null = null;
  let realtimeActive = false;
  let realtimeGeneration = 0;
  let realtimeUnlistens: UnlistenFn[] = [];
  let windowFocusHandler: (() => void) | null = null;
  let windowOnlineHandler: (() => void) | null = null;
  let currentUserIdGetter: () => string | null = () => null;

  function removeFriendLocally(userId: string) {
    update(s => ({ ...s, friends: s.friends.filter(f => f.userId !== userId) }));
    knownIncomingIds.delete(userId);
  }

  function scheduleLoad(delayMs = 150) {
    if (loadTimer !== null) {
      clearTimeout(loadTimer);
    }
    loadTimer = setTimeout(() => {
      loadTimer = null;
      void doLoad();
    }, delayMs);
  }

  async function doLoad(): Promise<FriendInfo[]> {
    if (inFlightLoad) {
      pendingReload = true;
      return inFlightLoad;
    }

    const isInitialEmpty = get({ subscribe }).friends.length === 0;
    if (isInitialEmpty) {
      update(s => ({ ...s, loading: true, error: null }));
    }

    const task = (async (): Promise<FriendInfo[]> => {
      try {
        const friends = await friendApi.list();
        const currentIncoming = new Set<string>();

        for (const f of friends) {
          if (f.status === 'pending_incoming') {
            currentIncoming.add(f.userId);
          }
        }

        if (hasInitialized) {
          for (const f of friends) {
            if (f.status === 'pending_incoming' && !knownIncomingIds.has(f.userId)) {
              knownIncomingIds.add(f.userId);
              void toastStore.notifyFriendRequest({
                username: f.username,
                displayName: f.displayName,
                avatarHash: f.avatarHash,
                userId: f.userId,
              });
            }
          }
        } else {
          for (const id of currentIncoming) {
            knownIncomingIds.add(id);
          }
          hasInitialized = true;
        }

        // Prune IDs that are no longer pending_incoming so future re-requests notify again
        for (const knownId of Array.from(knownIncomingIds)) {
          if (!currentIncoming.has(knownId)) {
            knownIncomingIds.delete(knownId);
          }
        }

        set({ friends, loading: false, error: null });
        return friends;
      } catch (err) {
        update(s => ({ ...s, loading: false, error: String(err) }));
        return get({ subscribe }).friends;
      } finally {
        inFlightLoad = null;
        if (pendingReload) {
          pendingReload = false;
          scheduleLoad(80);
        }
      }
    })();

    inFlightLoad = task;
    return task;
  }

  function startFallbackPoll() {
    if (pollInterval || typeof window === 'undefined') return;
    pollInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void doLoad();
    }, 12000);
  }

  function stopFallbackPoll() {
    if (pollInterval) {
      clearInterval(pollInterval);
      pollInterval = null;
    }
  }

  function stopRealtime() {
    realtimeActive = false;
    realtimeGeneration += 1;
    stopFallbackPoll();
    if (loadTimer !== null) {
      clearTimeout(loadTimer);
      loadTimer = null;
    }
    for (const unlisten of realtimeUnlistens) {
      try { unlisten(); } catch { /* ignore */ }
    }
    realtimeUnlistens = [];
    if (typeof window !== 'undefined') {
      if (windowFocusHandler) {
        window.removeEventListener('focus', windowFocusHandler);
        windowFocusHandler = null;
      }
      if (windowOnlineHandler) {
        window.removeEventListener('online', windowOnlineHandler);
        windowOnlineHandler = null;
      }
    }
  }

  function initRealtime(getCurrentUserId: () => string | null): () => void {
    currentUserIdGetter = getCurrentUserId;
    if (typeof window === 'undefined') return () => {};
    if (realtimeActive) {
      return () => stopRealtime();
    }

    realtimeActive = true;
    const gen = ++realtimeGeneration;

    const register = (promise: Promise<UnlistenFn>) => {
      promise
        .then(fn => {
          if (!realtimeActive || gen !== realtimeGeneration) {
            fn();
          } else {
            realtimeUnlistens.push(fn);
          }
        })
        .catch(() => {});
    };

    register(
      listen('friends:changed', () => {
        scheduleLoad(120);
      })
    );

    register(
      listen('presence:changed', () => {
        scheduleLoad(450);
      })
    );

    register(
      listen('user:updated', () => {
        scheduleLoad(400);
      })
    );

    register(
      listen<{ connected?: boolean }>('veilanon:realtime-status', (e) => {
        if (e.payload?.connected) {
          scheduleLoad(200);
        }
      })
    );

    register(
      listen<{
        type?: string;
        action?: string;
        sender_id?: string;
        sender_username?: string;
        sender_display_name?: string;
        sender_avatar_hash?: string | null;
        target_id?: string;
      }>('veilanon:broadcast', (e) => {
        const p = e.payload;
        if (!p || p.type !== 'friend_request') return;

        const myId = currentUserIdGetter();
        const isTarget = !p.target_id || (Boolean(myId) && p.target_id === myId);
        const isSender = Boolean(myId) && p.sender_id === myId;
        if (!isTarget && !isSender) return;

        if (isTarget && p.action === 'incoming' && p.sender_username) {
          const senderId = p.sender_id;
          if (!senderId || !knownIncomingIds.has(senderId)) {
            if (senderId) knownIncomingIds.add(senderId);
            void toastStore.notifyFriendRequest({
              username: p.sender_username,
              displayName: p.sender_display_name || p.sender_username,
              avatarHash: p.sender_avatar_hash ?? null,
              userId: senderId,
            });
          }
        } else if (isTarget && p.action === 'accepted' && p.sender_username) {
          toastStore.success(`@${p.sender_username} arkadaÅŸlÄ±k isteÄŸini kabul etti! ğŸ‰`);
        }

        scheduleLoad(100);
      })
    );

    windowFocusHandler = () => scheduleLoad(250);
    windowOnlineHandler = () => scheduleLoad(250);
    window.addEventListener('focus', windowFocusHandler);
    window.addEventListener('online', windowOnlineHandler);

    startFallbackPoll();

    return () => stopRealtime();
  }

  return {
    subscribe,
    initRealtime,
    stopRealtime,

    async load(forceFresh = false): Promise<FriendInfo[]> {
      if (loadTimer !== null) {
        clearTimeout(loadTimer);
        loadTimer = null;
      }
      if (forceFresh && inFlightLoad) {
        await inFlightLoad;
      }
      const list = await doLoad();
      if (realtimeActive) {
        startFallbackPoll();
      }
      return list;
    },

    async add(username: string): Promise<FriendInfo | null> {
      const clean = normalizeFriendInput(username);
      if (!clean) throw new Error('GeÃ§erli bir kullanÄ±cÄ± adÄ± girin');
      await friendApi.add({ username: clean });
      const list = await this.load(true);
      const lower = clean.toLowerCase();
      return (
        list.find(
          f =>
            f.username.toLowerCase() === lower ||
            f.userId === clean ||
            (f.displayName && f.displayName.toLowerCase() === lower)
        ) ?? null
      );
    },

    async accept(userId: string): Promise<void> {
      await friendApi.accept(userId);
      knownIncomingIds.delete(userId);
      await this.load(true);
    },

    async reject(userId: string): Promise<void> {
      await friendApi.reject(userId);
      removeFriendLocally(userId);
      await this.load(true);
    },

    async cancel(userId: string): Promise<void> {
      await friendApi.cancel(userId);
      removeFriendLocally(userId);
      await this.load(true);
    },

    async remove(userId: string): Promise<void> {
      await friendApi.remove(userId);
      removeFriendLocally(userId);
      await this.load(true);
    },

    async block(userId: string): Promise<void> {
      await friendApi.block(userId);
      knownIncomingIds.delete(userId);
      await this.load(true);
    },

    async unblock(userId: string): Promise<void> {
      await friendApi.unblock(userId);
      await this.load(true);
    },

    setStatus(userId: string, status: FriendStatus) {
      update(s => ({
        ...s,
        friends: s.friends.map(f => (f.userId === userId ? { ...f, status } : f)),
      }));
    },

    reset() {
      stopRealtime();
      pendingReload = false;
      inFlightLoad = null;
      knownIncomingIds.clear();
      hasInitialized = false;
      set({ friends: [], loading: false, error: null });
    },
  };
}

export const friendsStore = createFriendsStore();
