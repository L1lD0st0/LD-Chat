<script lang="ts">
  import type { ActivitySummary } from '$lib/api/tauri';
  import ActivityCover from './ActivityCover.svelte';
  import Icon from '$lib/components/ui/Icon.svelte';

  let { summary }: { summary: ActivitySummary | null } = $props();
  let selectedTab = $state<'games' | 'music'>('games');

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

  const activeTab = $derived(
    !hasGames && hasMusic ? 'music' : !hasMusic && hasGames ? 'games' : selectedTab,
  );
</script>

{#if hasGames || hasMusic}
  <section class="activity-showcase" aria-label="Oyun ve müzik aktivitesi">
    <div class="activity-tabs" role="tablist">
      <button type="button" class="activity-tab" class:active={activeTab === 'games'} disabled={!hasGames} onclick={() => (selectedTab = 'games')}>
        <Icon name="gamepad" size={14} /><span>Oyun</span>
      </button>
      <button type="button" class="activity-tab" class:active={activeTab === 'music'} disabled={!hasMusic} onclick={() => (selectedTab = 'music')}>
        <Icon name="music" size={14} /><span>Müzik</span>
      </button>
    </div>

    {#if activeTab === 'games'}
      {#if hasGames}
        <div class="activity-section">
          <div class="activity-heading">Son Oynananlar</div>
          <div class="activity-grid">
            {#each (summary?.recentGames ?? []).slice(0, 3) as game (game.name)}
              <div class="game-card">
                <div class="game-poster"><ActivityCover url={game.coverUrl} name={game.name} kind="game" /></div>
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
                  <div class="game-poster"><ActivityCover url={game.coverUrl} name={game.name} kind="game" /></div>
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
  .activity-showcase { margin-top: 12px; display: flex; flex-direction: column; gap: 10px; color: inherit; }
  .activity-tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px;
    padding: 4px;
    border-radius: 12px;
    border: 1px solid color-mix(in srgb, currentColor 12%, transparent);
    background: color-mix(in srgb, currentColor 7%, transparent);
    backdrop-filter: blur(10px);
  }
  .activity-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 30px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: color-mix(in srgb, currentColor 70%, transparent);
    font-size: 13px;
    font-weight: 600;
    letter-spacing: -.01em;
    cursor: pointer;
    transition: background .15s ease, color .15s ease;
  }
  .activity-tab:hover:not(:disabled) { color: currentColor; background: color-mix(in srgb, currentColor 7%, transparent); }
  .activity-tab.active { background: color-mix(in srgb, currentColor 14%, transparent); color: inherit; box-shadow: 0 1px 3px rgba(0, 0, 0, .25); }
  .activity-tab:disabled { opacity: .35; cursor: not-allowed; }
  .activity-section { display: flex; flex-direction: column; gap: 0; }
  .activity-heading {
    margin: 16px 0 10px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: .08em;
    text-transform: uppercase;
    color: color-mix(in srgb, currentColor 58%, transparent);
  }
  .activity-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; align-items: start; }
  .game-card { position: relative; min-width: 0; }
  .game-poster {
    border-radius: 12px;
    overflow: hidden;
    box-shadow: 0 0 0 1px rgba(255, 255, 255, .10), 0 4px 14px rgba(0, 0, 0, .35);
    transition: transform .18s ease, box-shadow .18s ease;
  }
  .game-card:hover .game-poster { transform: scale(1.02); box-shadow: 0 8px 22px rgba(0, 0, 0, .45); }
  .game-name {
    margin-top: 7px;
    font-size: 13px;
    font-weight: 600;
    line-height: 1.3;
    color: inherit;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .game-time { margin-top: 2px; font-size: 11.5px; font-weight: 500; color: color-mix(in srgb, currentColor 65%, transparent); font-variant-numeric: tabular-nums; }
  .rank-badge {
    position: absolute;
    top: 7px;
    left: 7px;
    z-index: 2;
    min-width: 20px;
    height: 20px;
    padding: 0 5px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: color-mix(in srgb, currentColor 22%, transparent);
    border: 1px solid color-mix(in srgb, currentColor 22%, transparent);
    color: inherit;
    font-size: 10px;
    font-weight: 700;
    backdrop-filter: blur(6px);
  }
  .track-list { display: flex; flex-direction: column; gap: 6px; }
  .track-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px;
    border-radius: 12px;
    border: 1px solid color-mix(in srgb, currentColor 10%, transparent);
    background: color-mix(in srgb, currentColor 6%, transparent);
    transition: background .15s ease;
  }
  .track-row:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
  .track-cover { width: 40px; height: 40px; flex-shrink: 0; }
  .track-cover :global(.activity-cover) { width: 40px; height: 40px; border-radius: 8px; }
  .track-meta { min-width: 0; flex: 1; }
  .track-title {
    font-size: 13px;
    font-weight: 600;
    color: inherit;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .track-artist {
    margin-top: 1px;
    font-size: 11.5px;
    color: color-mix(in srgb, currentColor 65%, transparent);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .play-count {
    flex-shrink: 0;
    padding: 2px 8px;
    border-radius: 6px;
    background: color-mix(in srgb, currentColor 10%, transparent);
    color: color-mix(in srgb, currentColor 82%, transparent);
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
</style>