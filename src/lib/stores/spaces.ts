/**
 * Spaces (communities) store
 */
import { writable } from 'svelte/store';
import { spaceApi, channelApi, dmApi, inviteApi, mlsApi, type ChannelType, type ChannelOverrideItem, type SpaceInfo } from '$lib/api/tauri';
export type { ChannelType };

export interface Space {
  id: string;
  name: string;
  iconHash: string | null;
  ownerId: string;
  memberCount: number;
  isOwner: boolean;
  myRoles: string[];
  bannerHash?: string | null;
  description?: string | null;
  customLink?: string | null;
}

export interface Channel {
  id: string;
  spaceId: string | null;
  name: string;
  channelType: 'text' | 'voice' | 'category' | 'announcement' | 'forum' | 'dm' | 'group_dm';
  position: number;
  isNsfw: boolean;
  isE2ee: boolean;
  unreadCount: number;
  mentioned: boolean;
  lastMessageId: string | null;
  topic?: string | null;
  slowModeSeconds?: number;
  avatarHash?: string | null;
  peerId?: string | null;
  onlineStatus?: string | null;
  permissionOverrides?: ChannelOverrideItem[];
  isPrivate?: boolean;
}

export type HomeView = 'friends' | 'discover';

interface SpaceState {
  spaces: Space[];
  channelsBySpace: Record<string, Channel[]>;
  dmChannels: Channel[];
  hiddenDmIds: string[];
  homeView: HomeView;
  loading: boolean;
}

const HIDDEN_DMS_STORAGE_KEY = 'veil_hidden_dm_ids';
const pendingUnreadByChannel = new Map<string, { unreadCount: number; mentioned: boolean }>();
let loadSpacesInFlight: Promise<void> | null = null;
let loadDmsInFlight: Promise<void> | null = null;
const loadChannelsInFlight = new Map<string, Promise<any[]>>();

function loadHiddenDmIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(HIDDEN_DMS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveHiddenDmIds(ids: string[]) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(HIDDEN_DMS_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // ignore storage quota errors
  }
}

function createSpaceStore() {
  const { subscribe, update, set } = writable<SpaceState>({
    spaces: [],
    channelsBySpace: {},
    dmChannels: [],
    hiddenDmIds: loadHiddenDmIds(),
    homeView: 'friends',
    loading: false,
  });

  return {
    subscribe,

    // ── Loading ─────────────────────────────────────────────
    async loadSpaces() {
      if (loadSpacesInFlight) return loadSpacesInFlight;
      loadSpacesInFlight = (async () => {
        update(s => ({ ...s, loading: true }));
        try {
          const spaces = await spaceApi.list();
          update(s => ({
            ...s,
            loading: false,
            spaces: spaces.map((sp) => ({
              ...sp,
              bannerHash: sp.bannerHash ?? null,
              iconHash: sp.iconHash ?? null,
            })),
          }));
        } catch {
          update(s => ({ ...s, loading: false }));
        } finally {
          loadSpacesInFlight = null;
        }
      })();
      return loadSpacesInFlight;
    },

    async loadChannels(spaceId: string) {
      const existing = loadChannelsInFlight.get(spaceId);
      if (existing) return existing;
      const run = channelApi.list(spaceId).then(
        (channels) => {
          this.setChannels(spaceId, channels);
          void mlsApi.syncSpace(spaceId).catch(() => {});
          return channels;
        },
        () => [] as Channel[]
      ).finally(() => {
        if (loadChannelsInFlight.get(spaceId) === run) {
          loadChannelsInFlight.delete(spaceId);
        }
      });
      loadChannelsInFlight.set(spaceId, run);
      return run;
    },

    async loadDms() {
      if (loadDmsInFlight) return loadDmsInFlight;
      loadDmsInFlight = (async () => {
        try {
          const dms = await dmApi.list();
          this.setDmChannels(dms);
        } catch {
          // Ignore — UI keeps previous state.
        } finally {
          loadDmsInFlight = null;
        }
      })();
      return loadDmsInFlight;
    },

    refreshDms() {
      void this.loadDms();
    },

    setHomeView(homeView: HomeView) {
      update(s => ({ ...s, homeView }));
    },

    hideDm(channelId: string) {
      update(s => {
        if (s.hiddenDmIds.includes(channelId)) return s;
        const hiddenDmIds = [...s.hiddenDmIds, channelId];
        saveHiddenDmIds(hiddenDmIds);
        return { ...s, hiddenDmIds };
      });
    },

    unhideDm(channelId: string) {
      update(s => {
        if (!s.hiddenDmIds.includes(channelId)) return s;
        const hiddenDmIds = s.hiddenDmIds.filter(id => id !== channelId);
        saveHiddenDmIds(hiddenDmIds);
        return { ...s, hiddenDmIds };
      });
    },

    /**
     * Open (or create) a strictly 1:1 DM with `userId`, immediately insert/update
     * it in `dmChannels` (and un-hide if previously closed), then sync in background.
     *
     * Dedupe by channel id AND by peer id: a conversation is identified by the
     * peer, so a stale entry with another channel id for the same person is
     * dropped instead of showing a second chat.
     */
    async openDirectMessage(userId: string): Promise<Channel> {
      const channel = await dmApi.open(userId);
      const normalized: Channel = {
        ...channel,
        channelType: 'dm',
        isE2ee: true,
        peerId: channel.peerId ?? userId,
      };
      update(s => {
        const peerId = normalized.peerId ?? userId;
        const existing = s.dmChannels.find(c => c.id === normalized.id);
        const dmChannels = existing
          ? s.dmChannels
              .filter(c => c.id === normalized.id || (c.peerId ?? c.id) !== peerId)
              .map(c => (c.id === normalized.id ? { ...c, ...normalized } : c))
          : [
              normalized,
              ...s.dmChannels.filter(c => c.id !== normalized.id && (c.peerId ?? c.id) !== peerId),
            ];
        const hiddenDmIds = s.hiddenDmIds.filter(id => id !== normalized.id);
        if (hiddenDmIds.length !== s.hiddenDmIds.length) {
          saveHiddenDmIds(hiddenDmIds);
        }
        return { ...s, dmChannels, hiddenDmIds };
      });
      void this.loadDms();
      return normalized;
    },

    // ── Mutations ───────────────────────────────────────────
    async createSpace(name: string, iconHash?: string | null, isPublic = true): Promise<SpaceInfo> {
      const space = await spaceApi.create({ name, iconHash: iconHash ?? null, isPublic });
      update(s => ({ ...s, spaces: [...s.spaces, space] }));
      return space;
    },

    async createChannel(spaceId: string, name: string, channelType: ChannelType, position?: number, e2ee = true) {
      const channel = await channelApi.create({ spaceId, name, channelType, position, e2ee });
      update(s => ({
        ...s,
        channelsBySpace: {
          ...s.channelsBySpace,
          [spaceId]: [...(s.channelsBySpace[spaceId] ?? []), channel],
        },
      }));
      if (channelType !== 'category') {
        void mlsApi.syncChannel(channel.id).catch(() => {});
      }
      return channel;
    },

    async invite(spaceId: string, maxUses?: number | null, expiresAt?: number | null) {
      return inviteApi.create({ spaceId, maxUses: maxUses ?? null, expiresAt: expiresAt ?? null });
    },

    async redeem(code: string): Promise<SpaceInfo> {
      const space = await inviteApi.redeem(code);
      update(s => ({
        ...s,
        spaces: s.spaces.some(sp => sp.id === space.id)
          ? s.spaces.map(sp => (sp.id === space.id ? space : sp))
          : [...s.spaces, space],
      }));
      void mlsApi
        .publishKeyPackages()
        .then(() => mlsApi.syncSpace(space.id))
        .catch(() => {});
      void this.loadChannels(space.id);
      return space;
    },

    async joinPublic(spaceIdOrLink: string): Promise<SpaceInfo> {
      const space = await spaceApi.joinPublic(spaceIdOrLink);
      update(s => ({
        ...s,
        spaces: s.spaces.some(sp => sp.id === space.id)
          ? s.spaces.map(sp => (sp.id === space.id ? space : sp))
          : [...s.spaces, space],
      }));
      void mlsApi
        .publishKeyPackages()
        .then(() => mlsApi.syncSpace(space.id))
        .catch(() => {});
      void this.loadChannels(space.id);
      return space;
    },

    async transferOwnership(spaceId: string, newOwnerId: string): Promise<SpaceInfo> {
      const space = await spaceApi.transferOwnership(spaceId, newOwnerId);
      update(s => ({
        ...s,
        spaces: s.spaces.map(sp => (sp.id === space.id ? { ...sp, ...space } : sp)),
      }));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('spaces:changed'));
      }
      return space;
    },

    async deleteSpace(spaceId: string): Promise<void> {
      await spaceApi.delete(spaceId);
      update(s => ({
        ...s,
        spaces: s.spaces.filter(sp => sp.id !== spaceId),
      }));
    },

    async leaveSpace(spaceId: string): Promise<void> {
      await spaceApi.leave(spaceId);
      update(s => ({
        ...s,
        spaces: s.spaces.filter(sp => sp.id !== spaceId),
      }));
    },

    applySpace(space: SpaceInfo, opts?: { clearBanner?: boolean }) {
      update(s => ({
        ...s,
        spaces: s.spaces.map(sp => (sp.id === space.id
          ? {
              ...sp,
              ...space,
              bannerHash: opts?.clearBanner
                ? null
                : (space.bannerHash === undefined ? sp.bannerHash : space.bannerHash),
            }
          : sp)),
      }));
    },

    setSpaceBanner(spaceId: string, bannerHash: string | null) {
      update(s => ({
        ...s,
        spaces: s.spaces.map(sp => sp.id === spaceId ? { ...sp, bannerHash } : sp),
      }));
    },

    addSpace(space: Space) {
      update(s => ({ ...s, spaces: [...s.spaces, space] }));
    },

    setChannels(spaceId: string, channels: Channel[]) {
      update(s => ({
        ...s,
        channelsBySpace: {
          ...s.channelsBySpace,
          [spaceId]: channels.map(ch => {
            const pending = pendingUnreadByChannel.get(ch.id);
            if (!pending) return ch;
            return {
              ...ch,
              unreadCount: Math.max(ch.unreadCount || 0, pending.unreadCount),
              mentioned: Boolean(ch.mentioned || pending.mentioned),
            };
          }),
        },
      }));
    },

    setDmChannels(channels: Channel[]) {
      update(s => {
        // One conversation per channel id AND per peer. When the backend list
        // still carries a stale duplicate for a peer, keep the id the UI already
        // knows about so `ui.activeDmId` stays resolvable.
        const knownIds = new Set(s.dmChannels.map(c => c.id));
        const keeperByPeer = new Map<string, string>();
        for (const ch of channels) {
          if (ch.peerId && knownIds.has(ch.id)) keeperByPeer.set(ch.peerId, ch.id);
        }
        const seenIds = new Set<string>();
        const seenPeers = new Set<string>();
        const dmChannels = channels
          .filter(ch => {
            if (seenIds.has(ch.id)) return false;
            seenIds.add(ch.id);
            if (!ch.peerId) return true;
            const keeper = keeperByPeer.get(ch.peerId);
            if (keeper && keeper !== ch.id) return false;
            if (!keeper && seenPeers.has(ch.peerId)) return false;
            seenPeers.add(ch.peerId);
            return true;
          })
          .map(ch => {
            const pending = pendingUnreadByChannel.get(ch.id);
            if (!pending) return ch;
            return {
              ...ch,
              unreadCount: Math.max(ch.unreadCount || 0, pending.unreadCount),
              mentioned: Boolean(ch.mentioned || pending.mentioned),
            };
          });
        return { ...s, dmChannels };
      });
    },

    markRead(channelId: string) {
      pendingUnreadByChannel.delete(channelId);
      update(s => {
        const updated = { ...s };
        for (const spaceId in updated.channelsBySpace) {
          updated.channelsBySpace[spaceId] = updated.channelsBySpace[spaceId].map(ch =>
            ch.id === channelId ? { ...ch, unreadCount: 0, mentioned: false } : ch
          );
        }
        updated.dmChannels = updated.dmChannels.map(ch =>
          ch.id === channelId ? { ...ch, unreadCount: 0, mentioned: false } : ch
        );
        return updated;
      });
    },

    incrementUnread(channelId: string, isMention = false) {
      const prev = pendingUnreadByChannel.get(channelId);
      pendingUnreadByChannel.set(channelId, {
        unreadCount: (prev?.unreadCount ?? 0) + 1,
        mentioned: Boolean(prev?.mentioned || isMention),
      });
      update(s => {
        const updated = { ...s };
        for (const spaceId in updated.channelsBySpace) {
          updated.channelsBySpace[spaceId] = updated.channelsBySpace[spaceId].map(ch =>
            ch.id === channelId
              ? {
                  ...ch,
                  unreadCount: Math.max((ch.unreadCount || 0) + 1, pendingUnreadByChannel.get(channelId)?.unreadCount ?? 1),
                  mentioned: ch.mentioned || isMention,
                }
              : ch
          );
        }
        const dmMatch = updated.dmChannels.some(ch => ch.id === channelId);
        updated.dmChannels = updated.dmChannels.map(ch =>
          ch.id === channelId
            ? {
                ...ch,
                unreadCount: Math.max((ch.unreadCount || 0) + 1, pendingUnreadByChannel.get(channelId)?.unreadCount ?? 1),
                mentioned: ch.mentioned || isMention,
              }
            : ch
        );
        if (dmMatch && updated.hiddenDmIds.includes(channelId)) {
          updated.hiddenDmIds = updated.hiddenDmIds.filter(id => id !== channelId);
          saveHiddenDmIds(updated.hiddenDmIds);
        }
        return updated;
      });
    },

    reset() {
      pendingUnreadByChannel.clear();
      loadSpacesInFlight = null;
      loadDmsInFlight = null;
      loadChannelsInFlight.clear();
      set({
        spaces: [],
        channelsBySpace: {},
        dmChannels: [],
        hiddenDmIds: loadHiddenDmIds(),
        homeView: 'friends',
        loading: false,
      });
    },
  };
}

export const spaceStore = createSpaceStore();
