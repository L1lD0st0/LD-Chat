<script lang="ts">
  import Icon from '$lib/components/ui/Icon.svelte';

  let { url = null, name = '', kind = 'game' }: { url?: string | null; name?: string; kind?: 'game' | 'music' } = $props();
  let failed = $state(false);
  let useOriginal = $state(false);
  const vertical = $derived.by(() => {
    if (!url) return null;
    const match = url.match(/\/apps\/(\d+)\//);
    return match ? `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${match[1]}/library_600x900.jpg` : url;
  });
  const shownUrl = $derived(useOriginal ? url : vertical);
  const letter = $derived((name.trim()[0] ?? '?').toUpperCase());
</script>

<div class="activity-cover" class:music={kind === 'music'} class:game={kind === 'game'} aria-hidden="true">
  {#if shownUrl && !failed}
    <img class:contain={useOriginal} src={shownUrl} alt="" loading="lazy" onerror={() => { if (!useOriginal && url !== vertical) useOriginal = true; else failed = true; }} />
  {:else}
    <span class="activity-fallback">
      {#if kind === 'music'}<Icon name="music" size={18} />{:else}<span>{letter}</span>{/if}
    </span>
  {/if}
</div>

<style>
  .activity-cover {
    aspect-ratio: 1 / 1;
    width: 100%;
    overflow: hidden;
    border-radius: 9px;
    border: 1px solid var(--veil-border-subtle);
    background: var(--veil-bg-surface);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .activity-cover.game { aspect-ratio: 2 / 3; }
  .activity-cover img.contain { object-fit: contain; background: var(--veil-bg-overlay); }
  .activity-cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: center;
    display: block;
  }
  .activity-fallback {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--veil-text-muted);
    font-size: 17px;
    font-weight: 700;
    background: var(--veil-bg-overlay);
  }
</style>
