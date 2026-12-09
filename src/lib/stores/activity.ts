import { invoke } from '@tauri-apps/api/core';
import type { ActivitySummary } from '$lib/api/tauri';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { writable, type Readable } from 'svelte/store';
import { settingsApi, type AppSettings } from '$lib/api/tauri';

/** Mirrors `LocalActivity` in `src-tauri/src/commands/activity.rs`. */
export interface LocalActivity {
  kind: 'playing' | 'listening';
  name: string;
  detail?: string | null;
  imageUrl?: string | null;
  /** Unix seconds. */
  startedAt?: number | null;
}

/** `AppSettings` in `src/lib/api/tauri.ts` gains `showActivity` when the lead wires it. */
type ActivityAwareSettings = AppSettings & { showActivity?: boolean };

const POLL_MS = 10_000;
const REBROADCAST_MS = 20_000;

const local = writable<LocalActivity | null>(null);
const peers = writable<Map<string, LocalActivity>>(new Map());
const peerSummaries = writable<Map<string, ActivitySummary>>(new Map());
const artworkCache = new Map<string, string | null>();

/** My own activity ("Şu An Dinliyor / Oynuyor"). */
export const localActivity: Readable<LocalActivity | null> = { subscribe: local.subscribe };
/** Peer activities keyed by user id. */
export const peerActivity: Readable<Map<string, LocalActivity>> = { subscribe: peers.subscribe };
/** Peer activity showcase summaries keyed by user id. */
export const peerActivitySummaries: Readable<Map<string, ActivitySummary>> = { subscribe: peerSummaries.subscribe };

export function formatActivityElapsedShort(
  startedAt: number | null | undefined,
  nowSec: number,
): string {
  if (!startedAt || startedAt <= 0) return '';
  const totalSec = Math.max(0, Math.floor(nowSec - startedAt));
  if (totalSec < 60) return '< 1 dk';
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin} dk`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hours} sa ${mins} dk` : `${hours} sa`;
}

export function formatActivityElapsedLong(
  startedAt: number | null | undefined,
  kind: 'playing' | 'listening',
  nowSec: number,
): string {
  const verb = kind === 'listening' ? 'dinliyor' : 'oynuyor';
  if (!startedAt || startedAt <= 0) return verb === 'dinliyor' ? 'Şu an dinliyor' : 'Şu an oynuyor';
  const totalSec = Math.max(0, Math.floor(nowSec - startedAt));
  if (totalSec < 60) return 'Az önce başladı';
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin} dakikadır ${verb}`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hours} sa ${mins} dk · ${verb}` : `${hours} saattir ${verb}`;
}

export async function fetchActivityArtwork(activity: LocalActivity | null | undefined): Promise<string | null> {
  if (!activity || !activity.name) return null;
  if (activity.imageUrl) return activity.imageUrl;
  const key = `${activity.kind}|${activity.name.trim().toLowerCase()}|${(activity.detail ?? '').trim().toLowerCase()}`;
  if (artworkCache.has(key)) {
    return artworkCache.get(key) ?? null;
  }
  if (!isTauri()) return null;
  try {
    const url = await invoke<string | null>('get_activity_artwork', {
      kind: activity.kind,
      name: activity.name,
      detail: activity.detail ?? null,
    });
    const clean = url && url.trim() ? url.trim() : null;
    artworkCache.set(key, clean);
    return clean;
  } catch {
    artworkCache.set(key, null);
    return null;
  }
}

let watcher: ReturnType<typeof setInterval> | null = null;
let enabled = true;
let currentLocal: LocalActivity | null = null;
let lastSignature = '';
let session: { sig: string; kind: string; name: string; detail: string; imageUrl: string | null; seconds: number; lastAt: number; checkpointed: boolean } | null = null;

function checkpointGame(): void {
  const s = session;
  if (!s || s.kind !== 'playing' || s.seconds < 60) return;
  const seconds = Math.floor(s.seconds);
  s.seconds -= seconds;
  s.checkpointed = true;
  invoke('record_game_activity', {
    name: s.name,
    seconds,
    coverUrl: s.imageUrl,
    appId: null,
  }).catch(() => {});
}

function flushSession(): void {
  if (!session) return;
  const s = session;
  session = null;
  if (s.kind === 'playing' && (s.seconds >= 60 || (s.checkpointed && s.seconds >= 1))) {
    invoke('record_game_activity', {
      name: s.name,
      seconds: Math.max(1, Math.round(s.seconds)),
      coverUrl: s.imageUrl,
      appId: null,
    }).catch(() => {});
  } else if (s.kind === 'listening' && (s.seconds >= 15 || (s.checkpointed && s.seconds >= 1))) {
    invoke('record_track_activity', {
      title: s.name,
      artist: s.detail,
      artUrl: s.imageUrl,
      seconds: Math.max(1, Math.round(s.seconds)),
    }).catch(() => {});
  }
}

function trackActivity(activity: LocalActivity | null): void {
  const now = Date.now();
  const sig = signature(activity);
  if (session && session.sig === sig) {
    session.seconds += Math.min(30, (now - session.lastAt) / 1000);
    session.lastAt = now;
    if (activity?.imageUrl) session.imageUrl = activity.imageUrl;
    checkpointGame();
    if (session.kind === 'listening' && session.seconds >= 15) {
      const seconds = Math.floor(session.seconds);
      session.seconds -= seconds;
      session.checkpointed = true;
      invoke('record_track_activity', {
        title: session.name,
        artist: session.detail,
        artUrl: session.imageUrl,
        seconds,
      }).catch(() => {});
    }
    return;
  }
  flushSession();
  if (!activity || !activity.name) return;
  session = {
    sig,
    kind: activity.kind,
    name: activity.name,
    detail: activity.detail ?? '',
    imageUrl: activity.imageUrl ?? null,
    seconds: 0,
    lastAt: now,
    checkpointed: false,
  };
}
let lastBroadcastAt = 0;
let inFlight = false;
let settingsListening = false;
let peerListener: Promise<UnlistenFn> | null = null;

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function signature(activity: LocalActivity | null): string {
  if (!activity) return '';
  // Exclude `startedAt` so 1-2s Windows SMTC timeline jitter never triggers spurious broadcasts.
  return [activity.kind, activity.name, activity.detail ?? '', activity.imageUrl ?? ''].join('|');
}

export function setPeerActivity(userId: string, activity: LocalActivity | null, summary?: ActivitySummary | null): void {
  if (summary) peerSummaries.update((map) => new Map(map).set(userId, summary));
  peers.update((map) => {
    const next = new Map(map);
    if (activity && activity.name) {
      const prev = map.get(userId);
      const sameItem =
        prev &&
        prev.kind === activity.kind &&
        prev.name === activity.name &&
        (prev.detail ?? '') === (activity.detail ?? '');
      const resolvedStart =
        activity.startedAt && activity.startedAt > 0
          ? activity.startedAt
          : sameItem && prev?.startedAt
            ? prev.startedAt
            : Math.floor(Date.now() / 1000);
      next.set(userId, { ...activity, startedAt: resolvedStart });
    } else {
      next.delete(userId);
      peerSummaries.update((map) => { const copy = new Map(map); copy.delete(userId); return copy; });
    }
    return next;
  });
}

function broadcast(activity: LocalActivity | null): void {
  invoke('broadcast_activity', { activity }).catch(() => {});
}

async function poll(): Promise<void> {
  if (!isTauri() || !enabled || inFlight) return;
  inFlight = true;
  try {
    const activity = await invoke<LocalActivity | null>('get_local_activity');
    const next = activity && activity.name ? activity : null;
    trackActivity(next);
    const sig = signature(next);
    const changed = sig !== lastSignature;
    if (changed) {
      lastSignature = sig;
      currentLocal = next;
      local.set(next);
    }
    // Re-broadcast periodically so peers that joined later still see it.
    if (changed || Date.now() - lastBroadcastAt >= REBROADCAST_MS) {
      lastBroadcastAt = Date.now();
      broadcast(next);
    }
  } catch {
    // Best effort: keep the last known value on a failed probe.
  } finally {
    inFlight = false;
  }
}

function applyEnabled(next: boolean): void {
  if (next === enabled) return;
  enabled = next;
  if (!next) {
    flushSession();
    lastSignature = '';
    lastBroadcastAt = 0;
    currentLocal = null;
    local.set(null);
    broadcast(null);
  } else {
    void poll();
  }
}

function onSettingsUpdated(): void {
  settingsApi
    .get()
    .then((settings) => applyEnabled((settings as ActivityAwareSettings).showActivity !== false))
    .catch(() => {});
}

/** Lazy, idempotent listener for peers' activity broadcasts. */
export function initPeerActivityListener(): void {
  if (!isTauri() || peerListener) return;
  peerListener = listen<{ type?: string; user_id?: string; status?: string; activity?: LocalActivity | null; summary?: ActivitySummary | null }>(
    'veilanon:broadcast',
    (event) => {
      const payload = event.payload;
      if (!payload?.user_id) return;
      if (payload.type === 'presence_activity') {
        setPeerActivity(payload.user_id, payload.activity ?? null, payload.summary ?? null);
      } else if (payload.type === 'presence') {
        if (payload.status === 'offline') {
          setPeerActivity(payload.user_id, null);
        } else if (enabled && currentLocal && Date.now() - lastBroadcastAt >= 3000) {
          // Promptly share our active status when a peer comes online instead of
          // making them wait up to 20s for the periodic rebroadcast.
          lastBroadcastAt = Date.now();
          broadcast(currentLocal);
        }
      }
    }
  );
  peerListener.catch(() => {
    peerListener = null;
  });
}

export async function startActivityWatcher(): Promise<void> {
  if (!isTauri()) return;
  initPeerActivityListener();

  if (!settingsListening) {
    settingsListening = true;
    window.addEventListener('veilanon:settings-updated', onSettingsUpdated);
  }
  if (watcher !== null) return;

  try {
    const settings = await settingsApi.get();
    enabled = (settings as ActivityAwareSettings).showActivity !== false;
  } catch {
    enabled = true;
  }

  void poll();
  watcher = setInterval(() => void poll(), POLL_MS);
}

export function stopActivityWatcher(): void {
  flushSession();
  if (watcher !== null) {
    clearInterval(watcher);
    watcher = null;
  }
  if (settingsListening) {
    settingsListening = false;
    window.removeEventListener('veilanon:settings-updated', onSettingsUpdated);
  }
  if (peerListener) {
    const pending = peerListener;
    peerListener = null;
    pending.then((unlisten) => unlisten()).catch(() => {});
  }
  lastSignature = '';
  lastBroadcastAt = 0;
  currentLocal = null;
  local.set(null);
}
