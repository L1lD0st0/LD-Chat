<script lang="ts">
  import { detectDomains } from '$lib/utils/domainDetector';
  import { linkGuardStore } from '$lib/stores/linkGuard';
  import { privacyToolsApi, type EmbedResult } from '$lib/api/tauri';
  import { richEmbedsEnabled } from '$lib/stores/richEmbeds';
  import { trustedDomainsStore } from '$lib/stores/trustedDomains';
  import { isKnownPlatform } from '$lib/utils/richEmbeds';
  import VideoEmbedCard from './VideoEmbedCard.svelte';
  import SocialEmbedCard from './SocialEmbedCard.svelte';
  import AudioEmbedCard from './AudioEmbedCard.svelte';
  import Icon from '$lib/components/ui/Icon.svelte';
  import { parseYouTubeUrl } from '$lib/utils/youtube';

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
  const inflight = new Map<string, Promise<EmbedResult>>();
  let items = $state<Item[]>([]);
  let lastContent = '';

  const KNOWN = [
    'youtube.com', 'youtu.be', 'x.com', 'twitter.com', 'tiktok.com', 'vm.tiktok.com',
    'instagram.com', 'reddit.com', 'redd.it', 'v.redd.it', 'twitch.tv', 'clips.twitch.tv',
    'kick.com', 'steamcommunity.com', 'store.steampowered.com', 'spotify.com',
    'soundcloud.com', 'github.com', 'gitlab.com',
  ];
  const DIRECT = /\.(mp4|webm|mov|mp3|wav|ogg|gif)(\?|#|$)/i;
  const MEDIA_ONLY = /\.(gif|gifv|webp|png|jpe?g|mp4|webm)(\?|#|$)/i;
  const GIF_HOSTS = ['giphy.com', 'tenor.com'];

  function isMediaOrGif(url: string): boolean {
    if (MEDIA_ONLY.test(url)) return true;
    try {
      const host = new URL(url).hostname.toLowerCase();
      return GIF_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
    } catch {
      return true;
    }
  }

  function isKnown(url: string): boolean {
    if (DIRECT.test(url)) return true;
    return isKnownPlatform(url);
  }

  function level(url: string): string {
    return linkGuardStore.level(url);
  }

  function patch(url: string, fn: (item: Item) => Item): void {
    items = items.map((item) => (item.url === url ? fn(item) : item));
  }

  async function resolve(url: string, enrich = false): Promise<void> {
    if (isMediaOrGif(url)) return;
    const current = items.find((item) => item.url === url);
    if (!current || current.loading || (current.embed && !enrich)) return;
    patch(url, (item) => ({ ...item, loading: !item.embed, error: false }));
    const cached = cache.get(url);
    if (cached && Date.now() - cached.at < CACHE_TTL) {
      patch(url, (item) => ({ ...item, embed: cached.embed, loading: false }));
      return;
    }
    try {
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('embed timeout')), 6000),
      );
      let pending = inflight.get(url);
      if (!pending) {
        pending = privacyToolsApi.resolveEmbed(url);
        inflight.set(url, pending);
        void pending.finally(() => inflight.delete(url)).catch(() => {});
      }
      const embed = await Promise.race([pending, timeout]);
      if (embed.blocked || embed.empty) {
        // No usable metadata: silently keep/hide the card, never show an error box.
        patch(url, (item) => ({ ...item, embed: item.embed, unknown: false, error: false, loading: false }));
        return;
      }
      cache.set(url, { at: Date.now(), embed });
      patch(url, (item) => ({ ...item, embed, loading: false, error: false }));
    } catch {
      patch(url, (item) => ({ ...item, unknown: false, error: false, loading: false }));
    }
  }

  $effect(() => {
    const text = content;
    const trustedRevision = $trustedDomainsStore;
    void trustedRevision;
    if (text === lastContent) {
      // A domain may become trusted after the first render; auto-load it now.
      for (const item of items) {
        if (!item.embed && !item.loading && level(item.url) === 'safe') void resolve(item.url);
      }
      return;
    }
    lastContent = text;
    items = [];
    if (!$richEmbedsEnabled || !text) return;
    const urls: string[] = [];
    for (const domain of detectDomains(text)) {
      if (domain.suppressed || isMediaOrGif(domain.url)) continue;
      if (!urls.includes(domain.url)) urls.push(domain.url);
      if (urls.length >= 2) break;
    }
    const next: Item[] = [];
    const pending: Array<{ url: string; enrich: boolean }> = [];
    for (const url of urls) {
      if (level(url) === 'dangerous') continue;
      const known = isKnown(url);
      const safe = level(url) === 'safe';
      const yt = parseYouTubeUrl(url);
      const fastEmbed: EmbedResult | null = yt
        ? {
            kind: 'youtube',
            url,
            title: 'YouTube videosu',
            author: 'YouTube',
            image: `https://i.ytimg.com/vi/${yt.videoId}/hqdefault.jpg`,
            videoId: yt.videoId,
            start: yt.start,
            embedUrl: `https://www.youtube-nocookie.com/embed/${yt.videoId}?autoplay=1&rel=0`,
            blocked: false,
            empty: false,
          }
        : null;
      next.push({ url, embed: fastEmbed, loading: false, unknown: !known && !safe, error: false });
      if (known || safe) pending.push({ url, enrich: Boolean(fastEmbed) });
    }
    items = next;
    for (const { url, enrich } of pending) void resolve(url, enrich);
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
        <button type="button" class="embed-load" onclick={() => void resolve(item.url)}>
          <Icon name="link" size={12} /> Önizlemeyi yükle
        </button>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .message-embeds { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; }
  .embed-pending { display: inline-flex; align-items: center; gap: 6px; margin-top: 7px; padding: 7px 9px; border: 1px solid #252b36; border-radius: 8px; background: #0f1218; color: #8b93a1; font-size: 10.5px; }
  .embed-load { display: inline-flex; align-items: center; gap: 5px; margin-top: 7px; padding: 5px 9px; border: 1px solid #2b3340; border-radius: 7px; background: #141a22; color: #9ca3af; font-size: 10.5px; cursor: pointer; }
  .embed-load:hover { color: #e5e7eb; border-color: #3b4555; }
</style>
