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
const REBROADCAST_MS = 30_000;

const local = writable<LocalActivity | null>(null);
const peers = writable<Map<string, LocalActivity>>(new Map());

/** My own activity ("Şu An Dinliyor / Oynuyor"). */
export const localActivity: Readable<LocalActivity | null> = { subscribe: local.subscribe };
/** Peer activities keyed by user id. */
export const peerActivity: Readable<Map<string, LocalActivity>> = { subscribe: peers.subscribe };

let watcher: ReturnType<typeof setInterval> | null = null;
let enabled = true;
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
  return [activity.kind, activity.name, activity.detail ?? '', activity.imageUrl ?? '', activity.startedAt ?? ''].join('|');
}

export function setPeerActivity(userId: string, activity: LocalActivity | null): void {
  peers.update((map) => {
    const next = new Map(map);
    if (activity && activity.name) next.set(userId, activity);
    else next.delete(userId);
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
      } else if (payload.type === 'presence' && payload.status === 'offline') {
        setPeerActivity(payload.user_id, null);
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
  local.set(null);
}
