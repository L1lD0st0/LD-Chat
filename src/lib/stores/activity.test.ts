import { describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { peerActivitySummaries, setPeerActivity, getCachedPeerActivitySummary, cachePeerActivitySummary } from './activity';

const summary = {
  recentGames: [{ name: 'Stardew Valley', totalMinutes: 27, lastPlayedAt: 1, coverUrl: null }],
  topGames: [],
  recentTracks: [],
  topTracks: [],
};

describe('peer activity history', () => {
  it('keeps the persisted summary after the live game session ends', () => {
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
});
