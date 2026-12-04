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
 */
import { writable, get } from 'svelte/store';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { mediaStore } from './media';
import { authStore } from './auth';
import { uiStore } from './ui';
import { toastStore } from './notifications';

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

let unlisten: (() => void) | null = null;
let ringTimer: ReturnType<typeof setTimeout> | null = null;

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
  incomingCall.set(null);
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
    if (get(incomingCall)) return;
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
    const expected = mediaStore.getCallPeerId();
    if (expected && fromUserId !== expected) return;
    closeBanner();
    const name =
      (typeof p.fromDisplayName === 'string' && p.fromDisplayName) ||
      (typeof p.fromUsername === 'string' && p.fromUsername) ||
      'Karşı taraf';
    toastStore.warning(`${name} aramayı reddetti.`);
    void mediaStore.leaveVoice();
    return;
  }

  if (type === 'call_end') {
    const current = get(mediaStore);
    if (!current.isInCall || current.channelId !== channelId) return;
    closeBanner();
    toastStore.info('Arama sonlandırıldı.');
    void mediaStore.leaveVoice();
  }
}

export const callStore = {
  /** Attach the realtime listener (idempotent, Tauri only). */
  async init(): Promise<void> {
    if (unlisten || !('__TAURI_INTERNALS__' in window)) return;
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
      toastStore.success(call.video ? 'Görüntülü arama kabul edildi.' : 'Sesli arama kabul edildi.');
    } catch (err) {
      sendSignal('call_decline', call.channelId, call.fromUserId, call.video);
      toastStore.error(`Aramaya katılınamadı: ${String(err).replace(/^Error:\s*/, '')}`);
    }
  },

  /** Decline the ringing invite (also used by the 30 s timeout). */
  decline(): void {
    const call = get(incomingCall);
    if (!call) return;
    closeBanner();
    sendSignal('call_decline', call.channelId, call.fromUserId, call.video);
  },

  /** Hang up an active 1:1 call (DM header button): tell peer, then leave. */
  end(): void {
    closeBanner();
    const current = get(mediaStore);
    const peer = mediaStore.getCallPeerId();
    if (current.isInCall && current.channelId && peer) {
      sendSignal('call_end', current.channelId, peer, current.isCameraOn);
    }
    void mediaStore.leaveVoice();
  },
};
