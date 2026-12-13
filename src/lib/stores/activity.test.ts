import { describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import {
  localActivities,
  localActivity,
  peerActivities,
  peerActivity,
  peerActivitySummaries,
  setPeerActivity,
  getCachedPeerActivitySummary,
  cachePeerActivitySummary,
  resetActivityStore,
} from './activity';

const summary = {
  recentGames: [{ name: 'Stardew Valley', totalMinutes: 27, lastPlayedAt: 1, coverUrl: null }],
  topGames: [],
  recentTracks: [],
  topTracks: [],
};

describe('peer activity history', () => {
  it('keeps the persisted summary after the live game session ends', () => {
    resetActivityStore();
    setPeerActivity('u1', { kind: 'playing', name: 'Stardew Valley' }, summary);
    expect(get(peerActivitySummaries).get('u1')?.recentGames[0].name).toBe('Stardew Valley');
    setPeerActivity('u1', null);
    expect(get(peerActivitySummaries).get('u1')?.recentGames[0].name).toBe('Stardew Valley');
  });

  it('does not cache empty summaries so persisted history is re-fetched', () => {
    cachePeerActivitySummary('u2', { recentGames: [], topGames: [], recentTracks: [], topTracks: [] });
    expect(getCachedPeerActivitySummary('u2')).toBeNull();
    cachePeerActivitySummary('u3', summary);
    expect(getCachedPeerActivitySummary('u3')?.recentGames[0].name).toBe('Stardew Valley');
  });

  it('tracks simultaneous game and music without overwriting each other and supports legacy single payloads', () => {
    resetActivityStore();
    const game = { kind: 'playing' as const, name: 'Counter-Strike 2', startedAt: 100 };
    const music = { kind: 'listening' as const, name: 'Nightcall', detail: 'Kavinsky', startedAt: 200 };

    setPeerActivity('u4', game, undefined, { game, music });
    expect(get(peerActivities).get('u4')).toEqual({ game, music });
    expect(get(peerActivity).get('u4')).toEqual(game);

    // Stopping game promotes music to primary while preserving music slot
    setPeerActivity('u4', music, undefined, { game: null, music });
    expect(get(peerActivities).get('u4')).toEqual({ game: null, music });
    expect(get(peerActivity).get('u4')).toEqual(music);

    // Legacy single-activity payload routing by kind
    setPeerActivity('u5', { kind: 'listening', name: 'Starboy', detail: 'The Weeknd', startedAt: 300 });
    expect(get(peerActivities).get('u5')?.game).toBeNull();
    expect(get(peerActivities).get('u5')?.music?.name).toBe('Starboy');

    setPeerActivity('u6', { kind: 'playing', name: 'Minecraft', startedAt: 400 });
    expect(get(peerActivities).get('u6')?.game?.name).toBe('Minecraft');
    expect(get(peerActivities).get('u6')?.music).toBeNull();

    resetActivityStore();
    expect(get(peerActivities).size).toBe(0);
    expect(get(peerActivity).size).toBe(0);
    expect(get(localActivities)).toEqual({ game: null, music: null });
    expect(get(localActivity)).toBeNull();
  });
});
