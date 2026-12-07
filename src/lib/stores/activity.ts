import { invoke } from '@tauri-apps/api/core';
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
const artworkCache = new Map<string, string | null>();

/** My own activity ("Şu An Dinliyor / Oynuyor"). */
export const localActivity: Readable<LocalActivity | null> = { subscribe: local.subscribe };
/** Peer activities keyed by user id. */
export const peerActivity: Readable<Map<string, LocalActivity>> = { subscribe: peers.subscribe };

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

export function setPeerActivity(userId: string, activity: LocalActivity | null): void {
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
  peerListener = listen<{ type?: string; user_id?: string; status?: string; activity?: LocalActivity | null }>(
    'veilanon:broadcast',
    (event) => {
      const payload = event.payload;
      if (!payload?.user_id) return;
      if (payload.type === 'presence_activity') {
        setPeerActivity(payload.user_id, payload.activity ?? null);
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
