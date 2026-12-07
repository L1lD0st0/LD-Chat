/**
 * 1:1 call signaling — ringing / accept / decline / end.
 *
 * Transport: the existing Supabase realtime broadcast bridge
 * (`veilanon:broadcast`, topic `realtime:broadcast:veilanon`). Payloads are
 * ephemeral, client-filtered by `targetId`, exactly like `friend_request`.
 *
 * Event shapes (see `broadcast_call_signal` in src-tauri/src/commands/media.rs):
 *   call_invite  { channelId, targetId, fromUserId, fromUsername, fromDisplayName,
 *                  fromAvatarHash, video, sentAt }
 *   call_decline / call_end — same shape, `video` carries the original call mode.
 *
 * The callee never went through `mediaStore.startDirectCall()`, so it has no
 * `callPeerId`; this store tracks the accepted peer itself so both sides can
 * always broadcast `call_end` to each other and close exactly once.
 */
import { writable, get } from 'svelte/store';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { RoomEvent, type Room } from 'livekit-client';
import { mediaStore } from './media';
import { authStore } from './auth';
import { uiStore } from './ui';
import { toastStore } from './notifications';
import { humanizeError } from '$lib/utils/humanizeError';
import { settingsApi } from '$lib/api/tauri';
import { startRing, stopRing } from '$lib/utils/soundEngine';

export interface IncomingCall {
  channelId: string;
  fromUserId: string;
  fromUsername: string;
  fromDisplayName: string;
  fromAvatarHash: string | null;
  video: boolean;
  sentAt: number;
}

export const incomingCall = writable<IncomingCall | null>(null);

const RING_TIMEOUT_MS = 30_000;

interface ActiveCall {
  channelId: string;
  peerId: string;
  video: boolean;
}

let unlisten: (() => void) | null = null;
let ringTimer: ReturnType<typeof setTimeout> | null = null;
let mediaUnsubscribe: (() => void) | null = null;
let activeCall: ActiveCall | null = null;
let watchedRoom: Room | null = null;
let roomUnsubscribe: (() => void) | null = null;
let closingLocally = false;

function currentUserId(): string | null {
  return get(authStore).identity?.id ?? null;
}

function clearRingTimer() {
  if (ringTimer) {
    clearTimeout(ringTimer);
    ringTimer = null;
  }
}

function closeBanner() {
  clearRingTimer();
  // Answer / decline / timeout / remote end / reject all stop any active ring
  // immediately (both incoming and outgoing).
  stopRing();
  incomingCall.set(null);
}

async function ringtoneEnabled(): Promise<boolean> {
  try {
    const settings = await settingsApi.get();
    return settings.soundCalls !== false;
  } catch {
    return true;
  }
}

function sendSignal(
  kind: 'call_decline' | 'call_end',
  channelId: string,
  peerId: string,
  video: boolean,
): void {
  if (!channelId || !peerId) return;
  invoke('broadcast_call_signal', { input: { kind, channelId, peerId, video } }).catch((err) => {
    console.warn(`[call] ${kind} broadcast failed:`, err);
  });
}

/** The 1:1 call this client is in, whichever side started it. */
function resolveActiveCall(): ActiveCall | null {
  if (activeCall) return activeCall;
  const state = get(mediaStore);
  const peer = mediaStore.getCallPeerId();
  if (state.isInCall && state.channelId && peer) {
    return { channelId: state.channelId, peerId: peer, video: state.isCameraOn };
  }
  return null;
}

/**
 * End the call locally (leave the room, reset state) exactly once. Used for
 * remote `call_decline` / `call_end` and for the peer leaving the room.
 * Returns false when another close is already in flight (duplicate signals).
 */
function closeCallLocally(): boolean {
  if (closingLocally) return false;
  closingLocally = true;
  closeBanner();
  activeCall = null;
  void mediaStore.leaveVoice().catch(() => {}).finally(() => {
    closingLocally = false;
  });
  return true;
}

function teardownRoomWatch() {
  if (roomUnsubscribe) {
    try {
      roomUnsubscribe();
    } catch { /* listener already gone */ }
    roomUnsubscribe = null;
  }
  watchedRoom = null;
}

/** End the call when the only remote participant (the 1:1 peer) leaves. */
function watchRoom() {
  const room = mediaStore.getRoom();
  if (room === watchedRoom) return;
  teardownRoomWatch();
  watchedRoom = room;
  if (!room) return;

  const onParticipantDisconnected = (participant: { identity: string }) => {
    // Stale room (we switched channels / are tearing down) must not end a call.
    if (mediaStore.getRoom() !== room) return;
    // `resolveActiveCall()` also covers the caller, whose peer id lives in the
    // media store rather than in `activeCall`.
    if (!resolveActiveCall()) return;
    // The map can still contain the leaving participant when this fires, so
    // check by identity instead of trusting `remoteParticipants.size`.
    for (const remote of room.remoteParticipants.values()) {
      if (remote.identity !== participant.identity) return;
    }
    if (!closeCallLocally()) return;
    toastStore.info('Karşı taraf aramadan ayrıldı.');
  };

  room.on(RoomEvent.ParticipantDisconnected, onParticipantDisconnected);
  roomUnsubscribe = () => room.off(RoomEvent.ParticipantDisconnected, onParticipantDisconnected);
}

/** Keep local call bookkeeping in sync with the media store. */
function syncCallState(state = get(mediaStore)): void {
  if (!state.isInCall) {
    // Any local teardown we did not originate (tray, a store-level leave, a
    // failed join, a channel switch) still has to tell the peer. `end()` and
    // `closeCallLocally()` clear `activeCall` before leaving, so a normal local
    // hang-up or an already-handled remote end never double-broadcasts.
    if (activeCall) {
      const call = activeCall;
      activeCall = null;
      sendSignal('call_end', call.channelId, call.peerId, call.video);
    }
    teardownRoomWatch();
    return;
  }

  // A different voice room means the previous 1:1 call is over.
  if (activeCall && activeCall.channelId !== state.channelId) {
    activeCall = null;
  }
  if (!activeCall) {
    const peer = mediaStore.getCallPeerId();
    if (peer && state.channelId) {
      activeCall = { channelId: state.channelId, peerId: peer, video: state.isCameraOn };
    }
  }
  watchRoom();
}

function handleBroadcast(p: Record<string, unknown> | null | undefined) {
  if (!p || typeof p !== 'object') return;
  const me = currentUserId();
  if (!me) return;
  const fromUserId = typeof p.fromUserId === 'string' ? p.fromUserId : '';
  if (!fromUserId || fromUserId === me) return; // ignore own echo

  const type = p.type;
  const channelId = typeof p.channelId === 'string' ? p.channelId : '';
  const video = p.video === true;

  if (type === 'call_invite') {
    if (p.targetId !== me || !channelId) return;
    if (get(mediaStore).isInCall) {
      // Busy: tell the caller immediately instead of ringing over an active call.
      sendSignal('call_decline', channelId, fromUserId, video);
      return;
    }
    if (get(incomingCall)) {
      // Already ringing for another call: decline the second caller so they aren't stranded.
      sendSignal('call_decline', channelId, fromUserId, video);
      return;
    }
    incomingCall.set({
      channelId,
      fromUserId,
      fromUsername: typeof p.fromUsername === 'string' ? p.fromUsername : '',
      fromDisplayName:
        (typeof p.fromDisplayName === 'string' && p.fromDisplayName) ||
        (typeof p.fromUsername === 'string' && p.fromUsername) ||
        'Bilinmeyen kullanıcı',
      fromAvatarHash: typeof p.fromAvatarHash === 'string' ? p.fromAvatarHash : null,
      video,
      sentAt: typeof p.sentAt === 'number' ? p.sentAt : Date.now(),
    });
    void (async () => {
      if (!(await ringtoneEnabled())) return;
      const current = get(incomingCall);
      if (!current || current.fromUserId !== fromUserId) return;
      startRing('incoming');
    })();

    clearRingTimer();
    ringTimer = setTimeout(() => {
      const call = get(incomingCall);
      if (!call) return;
      closeBanner();
      sendSignal('call_decline', call.channelId, call.fromUserId, call.video);
      toastStore.info(`${call.fromDisplayName} araması yanıtlanmadı.`);
    }, RING_TIMEOUT_MS);
    return;
  }

  if (type === 'call_decline') {
    const current = get(mediaStore);
    if (!current.isInCall || current.channelId !== channelId) return;
    const expected = resolveActiveCall()?.peerId ?? null;
    if (expected && fromUserId !== expected) return;
    closeBanner();
    const name =
      (typeof p.fromDisplayName === 'string' && p.fromDisplayName) ||
      (typeof p.fromUsername === 'string' && p.fromUsername) ||
      'Karşı taraf';
    if (closeCallLocally()) {
      toastStore.warning(`${name} aramayı reddetti.`);
    }
    return;
  }

  if (type === 'call_end') {
    // A caller may hang up while this side is still ringing — stop the banner.
    const ringing = get(incomingCall);
    if (ringing && ringing.channelId === channelId && ringing.fromUserId === fromUserId) {
      closeBanner();
    }
    const current = get(mediaStore);
    if (!current.isInCall || current.channelId !== channelId) return;
    const expected = resolveActiveCall()?.peerId ?? null;
    if (expected && fromUserId !== expected) return;
    if (closeCallLocally()) {
      toastStore.info('Arama sonlandırıldı.');
    }
  }
}

export const callStore = {
  /** Attach the realtime listener (idempotent, Tauri only). */
  async init(): Promise<void> {
    if (mediaUnsubscribe || !('__TAURI_INTERNALS__' in window)) return;
    mediaUnsubscribe = mediaStore.subscribe((state) => syncCallState(state));
    syncCallState();
    try {
      unlisten = await listen<Record<string, unknown>>('veilanon:broadcast', (event) =>
        handleBroadcast(event.payload),
      );
    } catch (err) {
      console.warn('[call] realtime listener unavailable:', err);
    }
  },

  dispose(): void {
    closeBanner();
    teardownRoomWatch();
    activeCall = null;
    if (mediaUnsubscribe) {
      mediaUnsubscribe();
      mediaUnsubscribe = null;
    }
    if (unlisten) {
      try {
        unlisten();
      } catch { /* already detached */ }
      unlisten = null;
    }
  },

  /** Accept the ringing invite: join the DM room, camera on for video calls. */
  async accept(): Promise<void> {
    const call = get(incomingCall);
    if (!call) return;
    closeBanner();
    try {
      // Render the call stage: open the DM this room belongs to.
      uiStore.navigateDm(call.channelId);
      await mediaStore.joinVoice(call.channelId, call.video, false, true);
      // The caller may have hung up while we were connecting — a `call_end`
      // handler already tore the room down; don't resurrect a dead call.
      const live = get(mediaStore);
      if (!live.isInCall || live.channelId !== call.channelId) return;
      // Callee side: the store never set callPeerId, remember the caller here.
      activeCall = { channelId: call.channelId, peerId: call.fromUserId, video: call.video };
      watchRoom();
      toastStore.success(call.video ? 'Görüntülü arama kabul edildi.' : 'Sesli arama kabul edildi.');
    } catch (err) {
      activeCall = null;
      sendSignal('call_decline', call.channelId, call.fromUserId, call.video);
      // The join may have announced presence before failing.
      void invoke('leave_voice_channel').catch(() => {});
      toastStore.error(humanizeError(err, 'Aramaya katılınamadı.'));
    }
  },

  /** Decline the ringing invite (also used by the 30 s timeout). */
  decline(): void {
    const call = get(incomingCall);
    if (!call) return;
    closeBanner();
    sendSignal('call_decline', call.channelId, call.fromUserId, call.video);
  },

  /** Hang up an active 1:1 call: tell the peer once, then leave. */
  end(): void {
    const call = resolveActiveCall();
    closeBanner();
    if (call) {
      sendSignal('call_end', call.channelId, call.peerId, call.video);
    }
    // Clear before leaving so the ParticipantDisconnected event fired during our
    // own teardown can never trigger a second local close / toast.
    activeCall = null;
    teardownRoomWatch();
    void mediaStore.leaveVoice();
  },
};
