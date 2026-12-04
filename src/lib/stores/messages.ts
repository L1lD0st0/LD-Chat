/**
 * Message store — manages channel message state
 */
import { writable, derived } from 'svelte/store';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { get } from 'svelte/store';
import { toastStore } from './notifications';
import { spaceStore } from './spaces';
import { uiStore } from './ui';
import { authStore } from './auth';
import { mlsApi } from '$lib/api/tauri';

export interface Message {
  id: string;
  channelId: string;
  senderId: string;
  content: string | null;
  messageType: string;
  status: 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'queued' | 'waiting_key' | 'locked';
  replyToId: string | null;
  pinned: boolean;
  reactions: Array<{ emoji: string; userIds: string[]; count: number }>;
  attachments: unknown[];
  editedAt: number | null;
  createdAt: number;
  deletedAt?: number | null;
  disappearsAt: number | null;
  // Local ephemeral state
  isOwn?: boolean;
  /** Real rejection reason for a failed send, shown in the retry tooltip. */
  sendError?: string | null;
  senderName?: string;
  senderAvatarHash?: string | null;
  senderRoleColor?: string | null;
  // Bot platform payloads (optional; opaque, normalized in `$lib/bots/api`)
  embed?: unknown;
  components?: unknown;
  authorIsBot?: boolean;
  isBot?: boolean;
}

export interface TypingUser {
  userId: string;
  name: string;
}

export interface MessageState {
  byChannel: Record<string, Message[]>;
  loading: Record<string, boolean>;
  hasMore: Record<string, boolean>;
  typingUsers: Record<string, TypingUser[]>;
  mlsPending: Record<string, string | null>;
}

const CACHE_KEY_PREFIX = 'veilanon_msg_cache_';
const MAX_CACHED_MESSAGES_PER_CHANNEL = 100;

function saveChannelCache(channelId: string, msgs: Message[]) {
  if (typeof window === 'undefined' || !channelId) return;
  try {
    const toSave = msgs.slice(-MAX_CACHED_MESSAGES_PER_CHANNEL);
    localStorage.setItem(`${CACHE_KEY_PREFIX}${channelId}`, JSON.stringify(toSave));
  } catch { /* quota full or private mode */ }
}

/** One-line, length-capped reason from a send failure for the retry tooltip. */
function shortSendError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/^Error:\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/** Hard client-side cap for one send IPC call. The backend caps its own stages
 *  (8 s MLS + 12 s HTTP), so a UI-level 15 s watchdog is only a safety net. */
const CLIENT_SEND_TIMEOUT_MS = 15_000;

/** Statuses that exist only locally and must never be dropped by a server merge. */
const LOCAL_UNCONFIRMED_STATUSES: ReadonlySet<Message['status']> = new Set([
  'sending',
  'failed',
  'queued',
  'waiting_key',
]);

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}

function isMlsPendingError(err: unknown): boolean {
  const text = String(err instanceof Error ? err.message : err);
  return text.includes('el sıkışması bekleniyor') || text.includes('MLS_PENDING');
}

/**
 * Merge server rows into a local list without ever dropping local-only rows
 * (`sending` / `failed` / `queued` / `waiting_key`).
 *
 * - Rows are matched by id first (the optimistic temp id is now sent to Rust,
 *   so the server row comes back with the same id).
 * - Legacy/foreign rows fall back to a sender+content+time heuristic, limited
 *   to unconfirmed local rows and a 60 s window.
 * - With `keepAllLocal` (sync / older-page loads) every local row survives;
 *   without it (first page) only still-unconfirmed local rows are kept.
 */
function mergeMessages(
  local: Message[],
  incoming: Message[],
  opts: { keepAllLocal?: boolean; currentUserId?: string | null; reconcileWindowSeconds?: number } = {}
): Message[] {
  const { keepAllLocal = false, currentUserId = null, reconcileWindowSeconds = 60 } = opts;
  const usedLocalIds = new Set<string>();
  const incomingIds = new Set<string>();
  const localById = new Map<string, Message>(local.map((m) => [m.id, m]));
  const merged: Message[] = [];

  const isSameAuthor = (candidate: Message): boolean =>
    candidate.isOwn === true ||
    candidate.senderId === 'self' ||
    (!!currentUserId && candidate.senderId === currentUserId);

  for (const remote of incoming) {
    incomingIds.add(remote.id);
    let base = localById.get(remote.id);
    if (base) {
      usedLocalIds.add(base.id);
    } else {
      // Legacy fallback: reconcile an optimistic row that has no shared id yet.
      let best: Message | undefined;
      let bestDelta = Number.POSITIVE_INFINITY;
      for (const candidate of local) {
        if (usedLocalIds.has(candidate.id)) continue;
        if (!LOCAL_UNCONFIRMED_STATUSES.has(candidate.status)) continue;
        if (!isSameAuthor(candidate)) continue;
        // Do not "confirm" a bubble with a row the server could not decrypt.
        if (remote.status === 'locked') continue;
        if ((candidate.content ?? '') !== (remote.content ?? '')) continue;
        const delta = Math.abs((candidate.createdAt || 0) - (remote.createdAt || 0));
        if (delta <= reconcileWindowSeconds && delta < bestDelta) {
          best = candidate;
          bestDelta = delta;
        }
      }
      if (best) {
        base = best;
        usedLocalIds.add(best.id);
      }
    }

    merged.push({
      ...(base ?? {}),
      ...remote,
      content: remote.content ?? base?.content ?? null,
      attachments: remote.attachments && remote.attachments.length > 0
        ? remote.attachments
        : (base?.attachments ?? []),
      isOwn: base?.isOwn ?? (remote.senderId === 'self' || (!!currentUserId && remote.senderId === currentUserId)),
      sendError: null,
      status: remote.status,
      createdAt: remote.createdAt || base?.createdAt || 0,
    });
  }

  for (const candidate of local) {
    if (incomingIds.has(candidate.id) || usedLocalIds.has(candidate.id)) continue;
    if (!keepAllLocal && !LOCAL_UNCONFIRMED_STATUSES.has(candidate.status)) continue;
    merged.push(candidate);
  }

  merged.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  // Deduplicate by id, keeping the later (merged) entry.
  const byId = new Map<string, Message>();
  for (const m of merged) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

function loadChannelCache(channelId: string): Message[] {
  if (typeof window === 'undefined' || !channelId) return [];
  try {
    const raw = localStorage.getItem(`${CACHE_KEY_PREFIX}${channelId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch { /* ignore */ }
  return [];
}

function createMessageStore() {
  const { subscribe, update } = writable<MessageState>({
    byChannel: {},
    loading: {},
    hasMore: {},
    typingUsers: {},
    mlsPending: {},
  });

  let realtimeUnlisten: (() => void) | null = null;
  let broadcastUnlisten: (() => void) | null = null;
  let mlsSessionUnlisten: (() => void) | null = null;
  let mlsPendingUnlisten: (() => void) | null = null;
  let dmKeyReadyUnlisten: (() => void) | null = null;
  let keyWaitingUnlisten: (() => void) | null = null;
  let messageFailedUnlisten: (() => void) | null = null;
  let messageStatusUnlisten: (() => void) | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let dmSyncTimer: ReturnType<typeof setInterval> | null = null;
  const typingTimers: Record<string, ReturnType<typeof setTimeout>> = {};
  const mlsSyncInFlight = new Map<string, Promise<void>>();
  /** One in-flight `syncChannel` per channel (poll + realtime + loadMessages). */
  const syncInFlight = new Map<string, Promise<void>>();

  function isGroupMlsChannel(channelId: string): boolean {
    try {
      const spaces = get(spaceStore);
      const dm = spaces.dmChannels.find(d => d.id === channelId);
      if (dm) return dm.channelType === 'group_dm';
      for (const list of Object.values(spaces.channelsBySpace)) {
        const ch = list.find(c => c.id === channelId);
        if (ch) return ch.channelType !== 'category';
      }
    } catch { /* ignore */ }
    return true;
  }

  function setMlsPendingState(channelId: string, message: string | null) {
    update(s => {
      if ((s.mlsPending[channelId] ?? null) === message) return s;
      return {
        ...s,
        mlsPending: { ...s.mlsPending, [channelId]: message },
      };
    });
  }

  async function ensureChannelMlsSynced(channelId: string): Promise<void> {
    if (!channelId || !isGroupMlsChannel(channelId)) return;
    const existing = mlsSyncInFlight.get(channelId);
    if (existing) return existing;
    const promise = mlsApi
      .syncChannel(channelId)
      .then((status) => {
        if (status.pendingHandshake && !status.ready) {
          setMlsPendingState(
            channelId,
            status.statusMessage ||
              'Şifreli anahtar el sıkışması bekleniyor — sunucu sahibi veya mevcut bir üye çevrimiçi olduğunda kanal otomatik olarak açılacak.'
          );
        } else {
          setMlsPendingState(channelId, null);
        }
      })
      .catch(() => {
        // Offline or transient error — keep previous UI state cleanly.
      })
      .finally(() => {
        mlsSyncInFlight.delete(channelId);
      });
    mlsSyncInFlight.set(channelId, promise);
    return promise;
  }

  function handleBroadcast(payload: Record<string, unknown>) {
    const actual = ((payload?.payload || payload) as Record<string, unknown>) || {};
    if (actual.type !== 'typing') return;
    const channelId = actual.channel_id as string;
    const userId = actual.user_id as string;
    const isTyping = actual.is_typing as boolean;
    let name = (actual.display_name as string) || (actual.username as string) || '';
    if (!channelId || !userId) return;

    // Filter out own typing signal
    try {
      const auth = get(authStore);
      if (auth.identity?.id === userId) return;
    } catch { /* ignored */ }

    if (!name || (name.length === 36 && name.includes('-'))) {
      try {
        const spaces = get(spaceStore);
        const foundDm = spaces.dmChannels.find((d) => d.peerId === userId || d.id === channelId);
        if (foundDm?.name && !foundDm.name.includes('-')) {
          name = foundDm.name;
        }
      } catch { /* ignored */ }
    }
    if (!name) name = 'Kullanıcı';

    const timerKey = `${channelId}:${userId}`;
    const state = get({ subscribe });
    const current = state.typingUsers[channelId] ?? [];
    const without = current.filter((u: TypingUser) => u.userId !== userId);
    const next = isTyping ? [...without, { userId, name }] : without;
    update(s => ({
      ...s,
      typingUsers: { ...s.typingUsers, [channelId]: next },
    }));

    clearTimeout(typingTimers[timerKey]);
    if (isTyping) {
      typingTimers[timerKey] = setTimeout(() => {
        update(s => ({
          ...s,
          typingUsers: {
            ...s.typingUsers,
            [channelId]: (s.typingUsers[channelId] ?? []).filter((u: TypingUser) => u.userId !== userId),
          },
        }));
        delete typingTimers[timerKey];
      }, 4000);
    } else {
      delete typingTimers[timerKey];
    }
  }

  return {
    subscribe,

    /** Wire the Supabase realtime bridge + polling fallback (Tauri only).
     *  `activeChannel` returns the currently open channel (if any). */
    async initRealtime(activeChannel: () => string | null) {
      if (realtimeUnlisten || !('__TAURI_INTERNALS__' in window)) return;
      // App start / login: create the MLS group for E2EE channels we own and
      // consume any Welcome waiting for us, so sending never starts from
      // "handshake pending" when the group could exist already.
      void mlsApi.syncAll().catch(() => { /* offline: channel open syncs again */ });
      try {
        realtimeUnlisten = await listen<{ channel_id?: string; id?: string }>(
          'veilanon:realtime-message',
          (event) => {
            const channelId = event.payload?.channel_id;
            if (!channelId) return;
            void this.syncChannel(channelId);
          }
        );
      } catch {
        // Realtime unavailable (browser preview / no backend) — degrade to polling.
      }
      try {
        broadcastUnlisten = await listen<Record<string, unknown>>(
          'veilanon:broadcast',
          (event) => handleBroadcast(event.payload)
        );
      } catch {
        // Broadcasts are ephemeral; skipping them is safe.
      }
      try {
        mlsSessionUnlisten = await listen<{ channelId?: string; ready?: boolean; consumedWelcome?: boolean }>(
          'mls:session-updated',
          (event) => {
            const channelId = event.payload?.channelId;
            if (!channelId) return;
            const wasPending = Boolean(get({ subscribe }).mlsPending[channelId]);
            setMlsPendingState(channelId, null);
            if (wasPending || activeChannel() === channelId) {
              if (wasPending && event.payload?.consumedWelcome) {
                toastStore.success('Şifreli kanal oturumu hazır.');
              }
              void this.loadMessages(channelId);
            }
          }
        );
      } catch { /* ignored */ }
      try {
        mlsPendingUnlisten = await listen<{ channelId?: string; message?: string }>(
          'mls:handshake-pending',
          (event) => {
            const channelId = event.payload?.channelId;
            if (!channelId) return;
            setMlsPendingState(
              channelId,
              event.payload?.message ||
                'Şifreli anahtar el sıkışması bekleniyor — sunucu sahibi veya mevcut bir üye çevrimiçi olduğunda kanal otomatik olarak açılacak.'
            );
          }
        );
      } catch { /* ignored */ }
      try {
        // The backend just established a DM ratchet session (peer key arrived):
        // pending messages flush on their own, and "locked"/waiting rows here can
        // be retried immediately.
        dmKeyReadyUnlisten = await listen<{ channelId?: string }>(
          'veilanon:dm-key-ready',
          (event) => {
            const channelId = event.payload?.channelId;
            if (!channelId) return;
            const ui = get(uiStore);
            const isActive = ui.activeChannelId === channelId || ui.activeDmId === channelId;
            void this.syncChannel(channelId);
            if (isActive) void this.loadMessages(channelId);
          }
        );
      } catch { /* ignored */ }
      try {
        keyWaitingUnlisten = await listen<{ channelId?: string; messageId?: string }>(
          'veilanon:message-key-waiting',
          (event) => {
            const { channelId, messageId } = event.payload ?? {};
            if (channelId && messageId) {
              this.patchMessage(channelId, messageId, { status: 'waiting_key' });
            }
          }
        );
      } catch { /* ignored */ }
      try {
        messageFailedUnlisten = await listen<{ channelId?: string; messageId?: string; error?: string }>(
          'veilanon:message-failed',
          (event) => {
            const { channelId, messageId, error } = event.payload ?? {};
            if (channelId && messageId) {
              const sendError = error ? shortSendError(error) : null;
              this.patchMessage(channelId, messageId, { status: 'failed', sendError });
            }
          }
        );
      } catch { /* ignored */ }
      try {
        // Backend confirmed a send after the UI watchdog already gave up:
        // reconcile the same bubble by id instead of leaving it failed.
        messageStatusUnlisten = await listen<{ channelId?: string; messageId?: string; status?: Message['status'] }>(
          'veilanon:message-status',
          (event) => {
            const { channelId, messageId, status } = event.payload ?? {};
            if (channelId && messageId && status) {
              this.patchMessage(channelId, messageId, { status, sendError: null });
            }
          }
        );
      } catch { /* ignored */ }
      if (!pollTimer) {
        pollTimer = setInterval(() => {
          try {
            const channelId = activeChannel();
            if (channelId) void this.syncChannel(channelId);
          } catch {
            // activeChannel() threw — safe to ignore, next tick retries.
          }
        }, 5000);
      }
      if (!dmSyncTimer) {
        dmSyncTimer = setInterval(() => {
          try {
            spaceStore.refreshDms();
          } catch {
            // DM refresh failed — next tick retries.
          }
        }, 8000);
      }
    },

    /** Merge remote rows for a channel into the local store.
     *  Coalesced per channel: the 5 s poll, realtime events and loadMessages can
     *  all race into here, and overlapping IPC bursts were a major source of UI
     *  stalls. One in-flight sync per channel is enough. */
    async syncChannel(channelId: string) {
      const existing = syncInFlight.get(channelId);
      if (existing) return existing;
      const run = this.syncChannelOnce(channelId).finally(() => {
        syncInFlight.delete(channelId);
      });
      syncInFlight.set(channelId, run);
      return run;
    },

    async syncChannelOnce(channelId: string) {
      try {
        const fresh = await invoke<Message[]>('sync_messages', { channelId });
        if (!fresh.length) return;
        const state = get({ subscribe });
        const existing = state.byChannel[channelId] ?? [];
        const known = new Map<string, Message>(existing.map((m: Message) => [m.id, m]));

        let currentUserId: string | null = null;
        let currentUsername: string | null = null;
        try {
          const auth = get(authStore);
          currentUserId = auth.identity?.id ?? null;
          currentUsername = auth.identity?.username?.toLowerCase() ?? null;
        } catch { /* ignored */ }

        // Never notify for own rows (including optimistic ones reconciled by id
        // or by the content heuristic).
        const incomingForNotify = fresh.filter((m) => {
          if (known.has(m.id)) return false;
          if (m.senderId === 'self' || (!!currentUserId && m.senderId === currentUserId)) return false;
          const reconcilesLocal = existing.some(
            (x) =>
              LOCAL_UNCONFIRMED_STATUSES.has(x.status) &&
              (x.isOwn === true || x.senderId === 'self' || x.senderId === currentUserId) &&
              (x.content ?? '') === (m.content ?? '') &&
              Math.abs((x.createdAt || 0) - (m.createdAt || 0)) <= 60
          );
          return !reconcilesLocal;
        });

        const merged = mergeMessages(existing, fresh, {
          keepAllLocal: true,
          currentUserId,
        });

        const changed =
          merged.length !== existing.length ||
          merged.some((m, i) => {
            const prev = existing[i];
            return (
              !prev ||
              prev.id !== m.id ||
              prev.status !== m.status ||
              prev.content !== m.content ||
              prev.pinned !== m.pinned ||
              prev.editedAt !== m.editedAt ||
              prev.deletedAt !== m.deletedAt ||
              (prev.reactions?.length ?? 0) !== (m.reactions?.length ?? 0) ||
              (prev.attachments?.length ?? 0) !== (m.attachments?.length ?? 0)
            );
          });
        if (!changed) return;

        saveChannelCache(channelId, merged);

        update(s => ({
          ...s,
          byChannel: {
            ...s.byChannel,
            [channelId]: merged,
          },
        }));

        // Notification and unread badge dispatch
        const ui = get(uiStore);
        const isCurrentActiveChannel = (ui.activeChannelId === channelId || ui.activeDmId === channelId);

        const spaces = get(spaceStore);
        let channelName = '';
        let isDm = false;
        const foundDm = spaces.dmChannels.find(d => d.id === channelId);
        if (foundDm) {
          isDm = true;
          channelName = foundDm.name;
        } else {
          for (const spaceId in spaces.channelsBySpace) {
            const ch = spaces.channelsBySpace[spaceId].find(c => c.id === channelId);
            if (ch) {
              channelName = ch.name;
              break;
            }
          }
        }
        if (!channelName) {
          void spaceStore.refreshDms();
        }

        for (const msg of incomingForNotify) {
          const text = msg.content ?? '';
          const isMention = currentUsername
            ? text.toLowerCase().includes(`@${currentUsername}`) || text.includes('@everyone') || text.includes('@here')
            : text.includes('@everyone') || text.includes('@here');

          if (!isCurrentActiveChannel) {
            spaceStore.incrementUnread(channelId, isMention);
          }

          void toastStore.notifyMessage({
            senderName: msg.senderName || 'Kullanıcı',
            content: text,
            channelName,
            isMention,
            isDm,
            channelId,
          });
        }
      } catch (err) {
        // Sync failed (offline, key not ready, server error). Never silent: the
        // poll retries, but the failure must be visible in devtools/logs.
        console.warn('[messages] sync failed for channel', channelId, err);
      }
    },

    /**
     * Send a message. `existing` lets "Tekrar dene" reuse the same bubble id
     * instead of deleting the row and creating a duplicate.
     */
    async sendMessage(
      channelId: string,
      content: string,
      replyToId?: string,
      attachments: Message['attachments'] = [],
      existing?: Message,
    ) {
      // Optimistic update
      let currentUser: { id: string; displayName: string; username: string; avatarHash: string | null } | null = null;
      try {
        const { authStore } = await import('$lib/stores/auth');
        const auth = get(authStore);
        if (auth.identity) {
          currentUser = {
            id: auth.identity.id,
            displayName: auth.identity.displayName,
            username: auth.identity.username,
            avatarHash: auth.identity.avatarHash ?? null,
          };
        }
      } catch { /* ignored */ }

      const tempId = existing?.id ?? crypto.randomUUID();
      const tempMsg: Message = existing
        ? {
            ...existing,
            channelId,
            content,
            attachments,
            replyToId: replyToId ?? null,
            status: 'sending',
            sendError: null,
            isOwn: true,
          }
        : {
            id: tempId,
            channelId,
            senderId: currentUser?.id ?? 'self',
            senderName: currentUser?.displayName || currentUser?.username || 'Sen',
            senderAvatarHash: currentUser?.avatarHash ?? null,
            content,
            messageType: 'text',
            status: 'sending',
            replyToId: replyToId ?? null,
            pinned: false,
            reactions: [],
            attachments,
            editedAt: null,
            createdAt: Date.now() / 1000,
            disappearsAt: null,
            isOwn: true,
          };

      update(s => {
        const list = (s.byChannel[channelId] ?? []).filter((m: Message) => m.id !== tempId);
        const nextList = [...list, tempMsg].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        saveChannelCache(channelId, nextList);
        return {
          ...s,
          byChannel: {
            ...s.byChannel,
            [channelId]: nextList,
          },
        };
      });

      try {
        // No pre-send MLS gate: `send_message` performs its own bounded (8 s)
        // MLS sync. Awaiting a serialized, unbounded sync here was what showed
        // a ~60 s spinner before the send even started. A `waiting_key` result
        // is a valid, retryable outcome — the bubble stays.
        const sent = await withTimeout(
          invoke<Message>('send_message', {
            input: { channelId, content, replyToId, attachments, messageId: tempId }
          }),
          CLIENT_SEND_TIMEOUT_MS,
          'Zaman aşımı: sunucu 15 saniye içinde yanıt vermedi.'
        );

        // Replace the optimistic bubble with the confirmed server row. The row
        // id is shared now, so this is a direct id match; keep a fallback append
        // in case a background sync already dropped/re-added the row.
        update(s => {
          const list = s.byChannel[channelId] ?? [];
          let replaced = false;
          let nextList: Message[] = list.map((m: Message) => {
            if (m.id !== tempId && m.id !== sent.id) return m;
            replaced = true;
            return {
              ...m,
              ...sent,
              attachments: (sent.attachments && sent.attachments.length > 0) ? sent.attachments : (m.attachments ?? attachments),
              isOwn: true,
              sendError: null,
            };
          });
          if (!replaced) {
            nextList = [...nextList, {
              ...sent,
              attachments: (sent.attachments && sent.attachments.length > 0) ? sent.attachments : attachments,
              isOwn: true,
              sendError: null,
            }];
          }
          const byId = new Map<string, Message>(nextList.map((m) => [m.id, m]));
          nextList = [...byId.values()].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
          saveChannelCache(channelId, nextList);
          return {
            ...s,
            byChannel: {
              ...s.byChannel,
              [channelId]: nextList,
            },
          };
        });
      } catch (err) {
        const errMsg = shortSendError(err);
        const pending = isMlsPendingError(err);
        // Backend timeouts already carry a precise typed reason
        // ("… sunucu yanıt vermedi (zaman aşımı)."); show it verbatim.
        const sendError = pending
          ? 'Şifreli anahtar el sıkışması bekleniyor — mesaj sırada.'
          : errMsg;
        if (pending) {
          setMlsPendingState(channelId, errMsg);
        }
        // NEVER remove the bubble. It becomes `waiting_key` or `failed` in
        // place and keeps the real reason for the retry tooltip. Only the user
        // can delete it.
        update(s => {
          const nextList: Message[] = (s.byChannel[channelId] ?? []).map((m: Message) => {
            if (m.id !== tempId) return m;
            // A late sync already confirmed it — never downgrade a sent bubble.
            if (m.status === 'sent' || m.status === 'delivered' || m.status === 'read') return m;
            return {
              ...m,
              status: pending ? ('waiting_key' as const) : ('failed' as const),
              sendError,
            };
          });
          saveChannelCache(channelId, nextList);
          return {
            ...s,
            byChannel: {
              ...s.byChannel,
              [channelId]: nextList,
            },
          };
        });
        if (pending) {
          toastStore.info('Şifreli anahtar el sıkışması bekleniyor — mesaj sırada, hazır olunca otomatik gönderilecek.');
          return;
        }
        throw err;
      }
    },

    /** Retry a failed/waiting send in place. The bubble and its id are kept
     *  (no filtering, no local-row delete): a failed message must stay visible. */
    async retrySend(channelId: string, message: Message) {
      const content = message.content ?? '';
      if (!content.trim() && (!message.attachments || message.attachments.length === 0)) return;
      const replyToId = message.replyToId ?? undefined;
      const attachments = message.attachments ?? [];
      await this.sendMessage(channelId, content, replyToId, attachments, message);
    },

    async loadMessages(channelId: string, beforeId?: string) {
      // Optimistic cache load: if channel is empty in memory, immediately load from local cache
      const curr = get({ subscribe });
      if (!beforeId && (!curr.byChannel[channelId] || curr.byChannel[channelId].length === 0)) {
        const cached = loadChannelCache(channelId);
        if (cached.length > 0) {
          update(s => ({
            ...s,
            byChannel: {
              ...s.byChannel,
              [channelId]: cached,
            },
          }));
        }
      }

      update(s => ({ ...s, loading: { ...s.loading, [channelId]: true } }));
      try {
        if (!beforeId) {
          // Best-effort key readiness, bounded: a hung MLS sync must never keep
          // the message list (or the send path) waiting. The poll retries it.
          await withTimeout(
            ensureChannelMlsSynced(channelId),
            10_000,
            'MLS sync timeout'
          ).catch(() => { /* proceed with local rows */ });
        }
        const messages = await invoke<Message[]>('load_messages', {
          channelId,
          beforeId,
          limit: 50,
        });

        let currentUserId: string | null = null;
        try {
          currentUserId = get(authStore).identity?.id ?? null;
        } catch { /* ignored */ }

        update(s => {
          const currentList = s.byChannel[channelId] ?? [];
          // Never drop local `sending`/`failed`/`queued`/`waiting_key` bubbles.
          // Older-page loads keep every local row; first page keeps the
          // unconfirmed ones that the server page does not know about yet.
          const finalMessages = mergeMessages(currentList, messages, {
            keepAllLocal: Boolean(beforeId),
            currentUserId,
          });

          if (finalMessages.length > 0) {
            saveChannelCache(channelId, finalMessages);
          }

          return {
            ...s,
            byChannel: {
              ...s.byChannel,
              [channelId]: finalMessages,
            },
            hasMore: { ...s.hasMore, [channelId]: messages.length === 50 },
            loading: { ...s.loading, [channelId]: false },
          };
        });

        // Trigger background sync to guarantee latest messages from Supabase
        if (!beforeId) {
          void this.syncChannel(channelId);
        }
      } catch {
        update(s => ({ ...s, loading: { ...s.loading, [channelId]: false } }));
      }
    },

    appendMessage(channelId: string, message: Message) {
      update(s => {
        const nextList = [...(s.byChannel[channelId] ?? []), message];
        saveChannelCache(channelId, nextList);
        return {
          ...s,
          byChannel: {
            ...s.byChannel,
            [channelId]: nextList,
          },
        };
      });
    },

    setTyping(channelId: string, users: Array<TypingUser | string>) {
      const typingList: TypingUser[] = users.map((u) =>
        typeof u === 'string' ? { userId: u, name: u } : u
      );
      update((s) => ({
        ...s,
        typingUsers: { ...s.typingUsers, [channelId]: typingList },
      }));
    },

    async deleteMessage(channelId: string, messageId: string) {
      await invoke('delete_message', { messageId });
      update(s => {
        const nextList = (s.byChannel[channelId] ?? []).filter((m: Message) => m.id !== messageId);
        saveChannelCache(channelId, nextList);
        return {
          ...s,
          byChannel: {
            ...s.byChannel,
            [channelId]: nextList,
          },
        };
      });
    },

    async clearChannel(channelId: string) {
      await invoke('clear_channel_messages', { channelId });
      saveChannelCache(channelId, []);
      update(s => ({
        ...s,
        byChannel: {
          ...s.byChannel,
          [channelId]: [],
        },
      }));
    },

    /** Local patch after edit/pin — server state already updated via API. */
    patchMessage(channelId: string, messageId: string, patch: Partial<Message>) {
      update(s => {
        const nextList = (s.byChannel[channelId] ?? []).map((m: Message) =>
          m.id === messageId ? { ...m, ...patch } : m
        );
        saveChannelCache(channelId, nextList);
        return {
          ...s,
          byChannel: {
            ...s.byChannel,
            [channelId]: nextList,
          },
        };
      });
    },

    /** Local reaction update (server round-trip already done). */
    patchReaction(channelId: string, messageId: string, emoji: string, add: boolean) {
      update(s => {
        const nextList = (s.byChannel[channelId] ?? []).map((m: Message) => {
          if (m.id !== messageId) return m;
          const reactions = [...m.reactions];
          const idx = reactions.findIndex(r => r.emoji === emoji);
          if (add) {
            if (idx >= 0) {
              const r = reactions[idx];
              if (!r.userIds.includes('self')) r.userIds.push('self');
              r.count = r.userIds.length;
            } else {
              reactions.push({ emoji, userIds: ['self'], count: 1 });
            }
          } else if (idx >= 0) {
            const r = reactions[idx];
            r.userIds = r.userIds.filter((u: string) => u !== 'self');
            r.count = r.userIds.length;
            if (r.userIds.length === 0) reactions.splice(idx, 1);
          }
          return { ...m, reactions };
        });
        saveChannelCache(channelId, nextList);
        return {
          ...s,
          byChannel: {
            ...s.byChannel,
            [channelId]: nextList,
          },
        };
      });
    },

    setMlsPending(channelId: string, message: string | null) {
      setMlsPendingState(channelId, message);
    },

    async retryMlsHandshake(channelId: string) {
      await withTimeout(
        ensureChannelMlsSynced(channelId),
        10_000,
        'MLS sync timeout'
      ).catch(() => { /* keep the pending banner; poll retries */ });
      if (!get({ subscribe }).mlsPending[channelId]) {
        await this.loadMessages(channelId);
      }
    },

    getForChannel: (channelId: string) =>
      derived({ subscribe }, s => s.byChannel[channelId] ?? []),

    reset() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (dmSyncTimer) {
        clearInterval(dmSyncTimer);
        dmSyncTimer = null;
      }
      if (mlsSessionUnlisten) {
        try { mlsSessionUnlisten(); } catch { /* ignore */ }
        mlsSessionUnlisten = null;
      }
      if (mlsPendingUnlisten) {
        try { mlsPendingUnlisten(); } catch { /* ignore */ }
        mlsPendingUnlisten = null;
      }
      for (const unlisten of [dmKeyReadyUnlisten, keyWaitingUnlisten, messageFailedUnlisten, messageStatusUnlisten]) {
        try { unlisten?.(); } catch { /* ignore */ }
      }
      dmKeyReadyUnlisten = null;
      keyWaitingUnlisten = null;
      messageFailedUnlisten = null;
      messageStatusUnlisten = null;
      if (typeof window !== 'undefined') {
        try {
          const keysToRemove: string[] = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.startsWith(CACHE_KEY_PREFIX)) {
              keysToRemove.push(k);
            }
          }
          for (const k of keysToRemove) {
            localStorage.removeItem(k);
          }
        } catch { /* ignore */ }
      }
      update(() => ({
        byChannel: {},
        loading: {},
        hasMore: {},
        typingUsers: {},
        mlsPending: {},
      }));
    },
  };
}

export const messageStore = createMessageStore();
