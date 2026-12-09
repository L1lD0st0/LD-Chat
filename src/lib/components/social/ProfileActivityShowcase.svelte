<script lang="ts">
  import type { ActivitySummary } from '$lib/api/tauri';
  import ActivityCover from './ActivityCover.svelte';

  let { summary }: { summary: ActivitySummary | null } = $props();
  let activeTab = $state<'games' | 'music'>('games');

  function formatMinutes(minutes: number): string {
    if (!minutes || minutes < 1) return '1 dk’dan az';
    if (minutes < 60) return `${minutes} dk`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest > 0 ? `${hours}s ${rest}dk` : `${hours}s`;
  }

  const hasGames = $derived((summary?.recentGames?.length ?? 0) > 0 || (summary?.topGames?.length ?? 0) > 0);
  const hasMusic = $derived((summary?.recentTracks?.length ?? 0) > 0 || (summary?.topTracks?.length ?? 0) > 0);
  const showTopGames = $derived(
    (summary?.topGames?.length ?? 0) > 0 &&
    (summary?.recentGames ?? []).map((g) => g.name).join('|') !==
      (summary?.topGames ?? []).map((g) => g.name).join('|'),
  );
  const showTopTracks = $derived(
    (summary?.topTracks?.length ?? 0) > 0 &&
    (summary?.recentTracks ?? []).map((t) => t.title + '|' + t.artist).join('|') !==
      (summary?.topTracks ?? []).map((t) => t.title + '|' + t.artist).join('|'),
  );

  $effect(() => {
    if (activeTab === 'games' && !hasGames && hasMusic) activeTab = 'music';
    else if (activeTab === 'music' && !hasMusic && hasGames) activeTab = 'games';
  });
</script>

{#if hasGames || hasMusic}
  <section class="activity-showcase" aria-label="Oyun ve müzik aktivitesi">
    <div class="activity-tabs" role="tablist">
      <button type="button" class="activity-tab" class:active={activeTab === 'games'} disabled={!hasGames} onclick={() => (activeTab = 'games')}>Oyun</button>
      <button type="button" class="activity-tab" class:active={activeTab === 'music'} disabled={!hasMusic} onclick={() => (activeTab = 'music')}>Müzik</button>
    </div>

    {#if activeTab === 'games'}
      {#if hasGames}
        <div class="activity-section">
          <div class="activity-heading">Son Oynananlar</div>
          <div class="activity-grid">
            {#each (summary?.recentGames ?? []).slice(0, 3) as game (game.name)}
              <div class="game-card">
                <ActivityCover url={game.coverUrl} name={game.name} kind="game" />
                <div class="game-name" title={game.name}>{game.name}</div>
                <div class="game-time">{formatMinutes(game.totalMinutes)}</div>
              </div>
            {/each}
          </div>
        </div>
        {#if showTopGames}
          <div class="activity-section">
            <div class="activity-heading">En Çok Oynananlar</div>
            <div class="activity-grid">
              {#each (summary?.topGames ?? []).slice(0, 3) as game, index (game.name)}
                <div class="game-card">
                  <span class="rank-badge">{index + 1}</span>
                  <ActivityCover url={game.coverUrl} name={game.name} kind="game" />
                  <div class="game-name" title={game.name}>{game.name}</div>
                  <div class="game-time">{formatMinutes(game.totalMinutes)}</div>
                </div>
              {/each}
            </div>
          </div>
        {/if}
      {/if}
    {:else}
      {#if hasMusic}
        <div class="activity-section">
          <div class="activity-heading">Son Dinlenenler</div>
          <div class="track-list">
            {#each (summary?.recentTracks ?? []).slice(0, 5) as track (track.title + '|' + track.artist)}
              <div class="track-row">
                <div class="track-cover"><ActivityCover url={track.artUrl} name={track.title} kind="music" /></div>
                <div class="track-meta">
                  <div class="track-title" title={track.title}>{track.title}</div>
                  <div class="track-artist" title={track.artist}>{track.artist}</div>
                </div>
              </div>
            {/each}
          </div>
        </div>
        {#if showTopTracks}
          <div class="activity-section">
            <div class="activity-heading">En Çok Dinlenenler</div>
            <div class="track-list">
              {#each (summary?.topTracks ?? []).slice(0, 5) as track (track.title + '|' + track.artist)}
                <div class="track-row">
                  <div class="track-cover"><ActivityCover url={track.artUrl} name={track.title} kind="music" /></div>
                  <div class="track-meta">
                    <div class="track-title" title={track.title}>{track.title}</div>
                    <div class="track-artist" title={track.artist}>{track.artist}</div>
                  </div>
                  <span class="play-count">{track.playCount}x</span>
                </div>
              {/each}
            </div>
          </div>
        {/if}
      {/if}
    {/if}
  </section>
{/if}

<style>
  .activity-showcase {
    margin-top: 12px;
    display: flex;
    flex-direction: column;
    gap: 11px;
  }
  .activity-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .activity-heading {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: .08em;
    text-transform: uppercase;
    color: var(--veil-text-muted);
  }
  .activity-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 7px;
  }
  .game-card {
    position: relative;
    min-width: 0;
    padding: 6px;
    border-radius: 10px;
    border: 1px solid var(--veil-border-subtle);
    background: var(--veil-bg-surface);
    transition: border-color .15s ease, background .15s ease;
  }
  .game-card:hover { border-color: var(--veil-border-strong); background: var(--veil-bg-overlay); }
  .game-name {
    margin-top: 5px;
    font-size: 10.5px;
    font-weight: 600;
    color: var(--veil-text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .game-time { margin-top: 1px; font-size: 9.5px; color: var(--veil-text-muted); }
  .rank-badge {
    position: absolute;
    top: 9px;
    left: 9px;
    z-index: 2;
    width: 16px;
    height: 16px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-strong);
    color: var(--veil-text-primary);
    font-size: 9px;
    font-weight: 700;
  }
  .track-list { display: flex; flex-direction: column; gap: 4px; }
  .track-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 6px;
    border-radius: 8px;
    border: 1px solid var(--veil-border-subtle);
    background: var(--veil-bg-surface);
  }
  .track-row:hover { background: var(--veil-bg-overlay); }
  .track-cover { width: 30px; flex-shrink: 0; }
  .track-meta { min-width: 0; }
  .track-title {
    font-size: 10.5px;
    font-weight: 600;
    color: var(--veil-text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .track-artist {
    margin-top: 1px;
    font-size: 9.5px;
    color: var(--veil-text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .activity-tabs { display: flex; align-items: center; gap: 4px; flex-shrink: 0; border-bottom: 1px solid var(--veil-border-subtle); }
  .activity-tab { padding: 4px 8px 6px; border: 0; background: transparent; color: var(--veil-text-muted); font-size: 10px; font-weight: 700; cursor: pointer; border-bottom: 2px solid transparent; }
  .activity-tab.active { color: var(--veil-text-primary); border-bottom-color: var(--veil-brand); }
  .activity-tab:disabled { opacity: .4; cursor: not-allowed; }
  .play-count { margin-left: auto; flex-shrink: 0; font-size: 9.5px; font-weight: 700; color: var(--veil-text-muted); }
</style>
