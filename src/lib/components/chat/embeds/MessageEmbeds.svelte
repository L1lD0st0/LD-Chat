<script lang="ts">
  import { detectDomains } from '$lib/utils/domainDetector';
  import { linkGuardStore } from '$lib/stores/linkGuard';
  import { privacyToolsApi, type EmbedResult } from '$lib/api/tauri';
  import { richEmbedsEnabled } from '$lib/stores/richEmbeds';
  import VideoEmbedCard from './VideoEmbedCard.svelte';
  import SocialEmbedCard from './SocialEmbedCard.svelte';
  import AudioEmbedCard from './AudioEmbedCard.svelte';
  import Icon from '$lib/components/ui/Icon.svelte';

  let { content = '' }: { content?: string } = $props();

  interface Item {
    url: string;
    embed: EmbedResult | null;
    loading: boolean;
    unknown: boolean;
    error: boolean;
  }

  const CACHE_TTL = 15 * 60 * 1000;
  const cache = new Map<string, { at: number; embed: EmbedResult }>();
  let items = $state<Item[]>([]);
  let lastContent = '';

  const KNOWN = [
    'youtube.com', 'youtu.be', 'x.com', 'twitter.com', 'tiktok.com', 'vm.tiktok.com',
    'instagram.com', 'reddit.com', 'redd.it', 'v.redd.it', 'twitch.tv', 'clips.twitch.tv',
    'kick.com', 'steamcommunity.com', 'store.steampowered.com', 'spotify.com',
    'soundcloud.com', 'github.com', 'gitlab.com',
  ];
  const DIRECT = /\.(mp4|webm|mov|mp3|wav|ogg|gif)(\?|#|$)/i;

  function isKnown(url: string): boolean {
    if (DIRECT.test(url)) return true;
    try {
      const host = new URL(url).hostname.toLowerCase();
      return KNOWN.some((domain) => host === domain || host.endsWith(`.${domain}`));
    } catch {
      return false;
    }
  }

  function level(url: string): string {
    return linkGuardStore.level(url);
  }

  async function resolve(item: Item) {
    if (item.embed || item.loading) return;
    item.loading = true;
    item.error = false;
    const cached = cache.get(item.url);
    if (cached && Date.now() - cached.at < CACHE_TTL) {
      item.embed = cached.embed;
      item.loading = false;
      return;
    }
    try {
      const embed = await privacyToolsApi.resolveEmbed(item.url);
      if (embed.blocked || embed.empty) {
        item.embed = null;
        item.error = true;
        return;
      }
      cache.set(item.url, { at: Date.now(), embed });
      item.embed = embed;
    } catch {
      item.error = true;
    } finally {
      item.loading = false;
    }
  }

  $effect(() => {
    const text = content;
    if (text === lastContent) return;
    lastContent = text;
    items = [];
    if (!$richEmbedsEnabled || !text) return;
    const urls: string[] = [];
    for (const domain of detectDomains(text)) {
      if (domain.suppressed) continue;
      if (!urls.includes(domain.url)) urls.push(domain.url);
      if (urls.length >= 2) break;
    }
    const next: Item[] = [];
    for (const url of urls) {
      if (level(url) === 'dangerous') continue;
      const known = isKnown(url);
      const item: Item = { url, embed: null, loading: false, unknown: !known, error: false };
      next.push(item);
      if (known) void resolve(item);
    }
    items = next;
  });
</script>

{#if $richEmbedsEnabled && items.length > 0}
  <div class="message-embeds">
    {#each items as item (item.url)}
      {#if item.embed}
        {#if item.embed.kind === 'youtube' || item.embed.kind === 'video' || item.embed.kind === 'twitch' || item.embed.kind === 'kick' || ((item.embed.kind === 'tiktok' || item.embed.kind === 'x' || item.embed.kind === 'reddit') && !!item.embed.videoUrl)}
          <VideoEmbedCard embed={item.embed} />
        {:else if item.embed.kind === 'spotify' || item.embed.kind === 'soundcloud' || item.embed.kind === 'audio'}
          <AudioEmbedCard embed={item.embed} />
        {:else}
          <SocialEmbedCard embed={item.embed} />
        {/if}
      {:else if item.loading}
        <div class="embed-pending"><span class="veil-spinner veil-spinner-sm"></span><span>Önizleme yükleniyor…</span></div>
      {:else if item.unknown}
        <button type="button" class="embed-load" onclick={() => void resolve(item)}>
          <Icon name="link" size={12} /> Önizlemeyi yükle
        </button>
      {:else if item.error}
        <div class="embed-pending embed-error">Önizleme yüklenemedi.</div>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .message-embeds { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; }
  .embed-pending { display: inline-flex; align-items: center; gap: 6px; margin-top: 7px; padding: 7px 9px; border: 1px solid #252b36; border-radius: 8px; background: #0f1218; color: #8b93a1; font-size: 10.5px; }
  .embed-pending.embed-error { color: #f59e0b; }
  .embed-load { display: inline-flex; align-items: center; gap: 5px; margin-top: 7px; padding: 5px 9px; border: 1px solid #2b3340; border-radius: 7px; background: #141a22; color: #9ca3af; font-size: 10.5px; cursor: pointer; }
  .embed-load:hover { color: #e5e7eb; border-color: #3b4555; }
</style>
