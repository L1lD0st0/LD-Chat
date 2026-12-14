<script lang="ts" module>
  // Public bucket origin. Banners are public by design, so this URL is a
  // synchronous, dependency-free render path beside the IPC/local cache.
  const bannerMemoryCache = new Map<string, string>();
  const failedPublicHashes = new Set<string>();
  const MAX_BANNER_CACHE = 128;

  export function cacheBanner(hash: string, dataUrl: string) {
    if (hash && dataUrl) {
      const key = hash.trim();
      if (bannerMemoryCache.has(key)) bannerMemoryCache.delete(key);
      while (bannerMemoryCache.size >= MAX_BANNER_CACHE) {
        const oldest = bannerMemoryCache.keys().next().value;
        if (oldest === undefined) break;
        bannerMemoryCache.delete(oldest);
      }
      bannerMemoryCache.set(key, dataUrl);
    }
  }

  export function removeBannerCache(hash: string | null | undefined) {
    if (hash) {
      bannerMemoryCache.delete(hash.trim());
    }
  }

  export function clearBannerCache() {
    bannerMemoryCache.clear();
  }
</script>

<script lang="ts">
  import { identityApi } from '$lib/api/tauri';
  import { invoke } from '@tauri-apps/api/core';
  import { getGiphyStillUrl, isAnimatedGifUrl } from '$lib/utils/giphy';

  let {
    hash = null,
    alt = '',
    class: className = '',
    animate = false,
  }: {
    hash?: string | null;
    alt?: string;
    class?: string;
    /** GIF bannerı sürekli oynat; varsayılan yalnızca durağan kare + hover. */
    animate?: boolean;
  } = $props();

  let resolvedSrc = $state<string | null>(null);
  // Only the current <img> failed to decode; the banner hash and last good
  // image are kept so a transient error can never erase the banner.
  let imgBroken = $state(false);
  let lastGoodSrc = $state<string | null>(null);
  let decodeRetried = $state(false);
  let lastHash = $state<string | null>(null);
  let hoverAnimated = $state(false);

  const stillSrc = $derived(resolvedSrc ? getGiphyStillUrl(resolvedSrc) : null);
  const isAnimated = $derived(!!resolvedSrc && isAnimatedGifUrl(resolvedSrc));
  // Render strictly from resolved memory/IPC cache (or explicit fallback on failure)
  // so the <img> does not swap src twice or loop on a broken public URL.
  const baseSrc = $derived(animate ? resolvedSrc : stillSrc);
  const displaySrc = $derived(imgBroken && lastGoodSrc ? lastGoodSrc : baseSrc);
  const showHoverAnimated = $derived(!animate && isAnimated && hoverAnimated && !!resolvedSrc && resolvedSrc !== displaySrc);

  /** Current image failed to decode: try the backend public URL once if not
   *  already failed for this hash, otherwise fall back to lastGoodSrc. */
  function tryPublicBanner(hash: string, onDone: (ok: boolean) => void): void {
    if (failedPublicHashes.has(hash)) {
      onDone(false);
      return;
    }
    console.warn('[BannerImage] IPC çözümlemesi başarısız, public URL denenecek:', hash);
    invoke<string>('banner_public_url', { hash })
      .then((url) => {
        if (!url || failedPublicHashes.has(hash) || hash !== lastHash || url === resolvedSrc) {
          onDone(false);
          return;
        }
        console.info('[BannerImage] public banner URL:', url);
        resolvedSrc = url;
        imgBroken = false;
        onDone(true);
      })
      .catch((error) => {
        failedPublicHashes.add(hash);
        console.warn('[BannerImage] public banner URL alınamadı:', hash, error);
        onDone(false);
      });
  }

  function handleImgError() {
    const hash = lastHash;
    if (hash && resolvedSrc && /^https?:\/\//i.test(resolvedSrc)) {
      failedPublicHashes.add(hash);
    }
    if (hash && !decodeRetried) {
      decodeRetried = true;
      bannerMemoryCache.delete(hash);
      identityApi.getAvatar(hash, true).then((dataUrl) => {
        if (!dataUrl || hash !== lastHash) return;
        cacheBanner(hash, dataUrl);
        resolvedSrc = dataUrl;
        imgBroken = false;
      }).catch(() => {
        if (hash && hash === lastHash && !failedPublicHashes.has(hash)) {
          tryPublicBanner(hash, (ok) => { if (!ok) imgBroken = true; });
        } else {
          imgBroken = true;
        }
      });
      return;
    }
    imgBroken = true;
  }

  $effect(() => {
    const cleanHash = (hash && typeof hash === 'string') ? hash.trim() : null;
    if (cleanHash === lastHash) {
      return;
    }
    lastHash = cleanHash;
    imgBroken = false;
    decodeRetried = false;
    hoverAnimated = false;

    if (!cleanHash) {
      resolvedSrc = null;
      lastGoodSrc = null;
      return;
    }

    if (cleanHash.startsWith('data:') || cleanHash.startsWith('http://') || cleanHash.startsWith('https://')) {
      resolvedSrc = cleanHash;
      return;
    }

    const cached = bannerMemoryCache.get(cleanHash);
    if (cached) {
      resolvedSrc = cached;
      return;
    }

    // Keep the current banner visible while fetching the new one — no flicker.
    let cancelled = false;
    let resolvedForHash = false;
    // Public URL is only a slow/offline-IPC fallback (never pre-renders alongside IPC).
    const publicFallback = setTimeout(() => {
      if (cancelled || resolvedForHash || failedPublicHashes.has(cleanHash)) return;
      tryPublicBanner(cleanHash, (ok) => {
        if (ok) resolvedForHash = true;
      });
    }, 2000);
    const load = (attempt: number) => {
      identityApi.getAvatar(cleanHash, attempt > 0).then((dataUrl) => {
        if (cancelled || !dataUrl) return;
        cacheBanner(cleanHash, dataUrl);
        if (!resolvedForHash || imgBroken) {
          resolvedSrc = dataUrl;
          imgBroken = false;
        }
        resolvedForHash = true;
      }).catch((error) => {
        if (cancelled) return;
        // Transient IPC/network/file error: keep the hash and the previous
        // image, retry once. It must never clear the banner or its cache.
        if (attempt === 0) {
          setTimeout(() => { if (!cancelled) load(1); }, 800);
        } else {
          console.warn('[banner] could not resolve banner hash', cleanHash, error);
          tryPublicBanner(cleanHash, (ok) => {
            if (ok) {
              resolvedForHash = true;
            } else {
              imgBroken = true;
            }
          });
        }
      });
    };
    load(0);
    return () => { cancelled = true; clearTimeout(publicFallback); };
  });
</script>

<div
  class="veil-banner-wrapper {className}"
  role="presentation"
  onmouseenter={() => { if (isAnimated) hoverAnimated = true; }}
  onmouseleave={() => { hoverAnimated = false; }}
>
  <div class="veil-banner-fallback" aria-hidden="true"></div>
  {#if displaySrc}
    <img
      src={displaySrc}
      {alt}
      loading="eager"
      class="veil-banner-img loaded"
      onload={() => { if (!imgBroken) lastGoodSrc = displaySrc; }}
      onerror={handleImgError}
    />
    {#if showHoverAnimated}
      <img
        src={resolvedSrc}
        alt=""
        aria-hidden="true"
        loading="eager"
        class="veil-banner-img veil-banner-anim loaded"
      />
    {/if}
  {/if}
  <div class="veil-banner-gradient" aria-hidden="true"></div>
</div>

<style>
  .veil-banner-wrapper {
    width: 100%;
    height: 100%;
    min-height: 100px;
    position: relative;
    overflow: hidden;
    display: block;
    background-color: var(--veil-bg-surface, #1e1f22);
  }
  .veil-banner-wrapper:global(.veil-channel-banner) {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    min-height: 0;
    max-height: none;
    aspect-ratio: auto;
    padding: 0;
    margin: 0;
  }
  .veil-banner-fallback {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    background:
      radial-gradient(120% 160% at 15% 0%, var(--veil-brand-subtle, rgba(88, 101, 242, 0.15)), transparent 55%),
      linear-gradient(160deg, var(--veil-bg-surface, #2b2d31), var(--veil-bg-void, #111214));
    z-index: var(--z-base);
  }
  .veil-banner-wrapper img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    max-width: none;
    max-height: none;
    object-fit: cover;
    object-position: center center;
    display: block;
    opacity: 1;
    z-index: var(--z-base);
    transition: opacity 0.2s ease;
  }
  .veil-banner-wrapper img.veil-banner-anim {
    position: absolute;
    inset: 0;
    z-index: calc(var(--z-base) + 1);
  }
  .veil-banner-gradient {
    position: absolute;
    inset: 0;
    z-index: var(--z-base);
    pointer-events: none;
    background: linear-gradient(to top, rgba(20, 24, 31, 0.8), transparent);
  }
  .veil-banner-wrapper:global(.veil-channel-banner) .veil-banner-gradient {
    display: none;
  }
</style>
