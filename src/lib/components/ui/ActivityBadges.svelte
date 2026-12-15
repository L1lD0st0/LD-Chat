<script lang="ts">
  import { onDestroy } from 'svelte';
  import {
    formatDurationHoursMinutes,
    getVisibleActivityBadges,
    type ActivityBadgeProgress,
  } from '$lib/utils/activityBadges';

  let {
    totalGameSeconds = 0,
    totalMusicSeconds = 0,
    showActivityBadges = true,
    isBot = false,
    variant = 'compact',
    ignoreVisibility = false,
  }: {
    totalGameSeconds?: number | null;
    totalMusicSeconds?: number | null;
    showActivityBadges?: boolean | null;
    isBot?: boolean | null;
    variant?: 'compact' | 'profile';
    ignoreVisibility?: boolean;
  } = $props();

  const resolved = $derived(
    getVisibleActivityBadges({
      totalGameSeconds,
      totalMusicSeconds,
      showActivityBadges,
      isBot,
      ignoreVisibility,
    })
  );

  const unlockedList = $derived.by(() => {
    const items: ActivityBadgeProgress[] = [];
    if (resolved.game?.current) items.push(resolved.game);
    if (resolved.music?.current) items.push(resolved.music);
    return items;
  });

  let hovered = $state<ActivityBadgeProgress | null>(null);
  let tooltipPos = $state({ x: 0, y: 0, below: false });

  function showTooltip(item: ActivityBadgeProgress, target: HTMLElement) {
    const rect = target.getBoundingClientRect();
    const width = 236;
    const x = Math.max(10, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 10));
    const preferBottom = rect.top < 150;
    const y = preferBottom ? rect.bottom + 8 : rect.top - 8;
    hovered = item;
    tooltipPos = { x, y, below: preferBottom };
  }

  function hideTooltip() {
    hovered = null;
  }

  /**
   * Moves the hover tooltip under `document.body` so ancestors with
   * `backdrop-filter`, `transform`, or `overflow: hidden` never clip it or
   * shift its `position: fixed` coordinate box.
   */
  function portal(node: HTMLElement) {
    if (typeof document !== 'undefined' && document.body) {
      document.body.appendChild(node);
    }
    return {
      destroy() {
        node.remove();
      },
    };
  }

  onDestroy(() => {
    hovered = null;
  });
</script>

{#if resolved.visible && resolved.hasAny}
  {#if variant === 'compact'}
    <span class="ld-act-badges" onclick={(e) => e.stopPropagation()} role="presentation">
      {#each unlockedList as item (item.kind)}
        {@const tier = item.current!}
        <span
          class="ld-act-chip tone-{tier.tone}"
          class:has-glow={tier.glow}
          class:is-holo={tier.holographic}
          role="img"
          tabindex="-1"
          aria-label={`${tier.hours}+ Saat • ${tier.title}`}
          onmouseenter={(e) => showTooltip(item, e.currentTarget as HTMLElement)}
          onmouseleave={hideTooltip}
        >
          <svg viewBox="0 0 24 24" class="ld-act-svg" aria-hidden="true">
            <path
              class="ld-shield-bg"
              d="M12 2.2L20 5.7V11.8C20 16.9 16.6 20.9 12 22.3C7.4 20.9 4 16.9 4 11.8V5.7L12 2.2Z"
            />
            {#if item.kind === 'game'}
              <path
                class="ld-crest"
                d="M8.4 10.2C7.4 10.2 6.7 11.1 6.9 12.2L7.3 14.3C7.4 14.9 8.1 15.2 8.6 14.8L9.8 13.7H14.2L15.4 14.8C15.9 15.2 16.6 14.9 16.7 14.3L17.1 12.2C17.3 11.1 16.6 10.2 15.6 10.2H8.4ZM9.7 11.1V12H10.6V12.7H9.7V13.6H9V12.7H8.1V12H9V11.1H9.7ZM15.2 11.6A0.65 0.65 0 1 1 13.9 11.6A0.65 0.65 0 1 1 15.2 11.6ZM13.9 12.9A0.65 0.65 0 1 1 12.6 12.9A0.65 0.65 0 1 1 13.9 12.9Z"
              />
            {:else}
              <path
                class="ld-crest"
                d="M15.8 7.5L10.3 8.8V14.3A2 2 0 1 1 8.8 12.4V7.8C8.8 7.3 9.1 6.9 9.6 6.8L16.1 5.3C16.7 5.2 17.2 5.6 17.2 6.2V13.2A2 2 0 1 1 15.7 11.3V7.5Z"
              />
            {/if}
          </svg>
        </span>
      {/each}
    </span>
  {:else}
    <div class="ld-profile-badges">
      {#each unlockedList as item (item.kind)}
        {@const tier = item.current!}
        <div
          class="ld-profile-badge-card tone-{tier.tone}"
          class:has-glow={tier.glow}
          class:is-holo={tier.holographic}
          onmouseenter={(e) => showTooltip(item, e.currentTarget as HTMLElement)}
          onmouseleave={hideTooltip}
          role="region"
          aria-label={`${tier.title} (${tier.hours}+ Saat)`}
        >
          <div class="ld-profile-badge-emblem">
            <svg viewBox="0 0 24 24" class="ld-act-svg lg" aria-hidden="true">
              <path
                class="ld-shield-bg"
                d="M12 2.2L20 5.7V11.8C20 16.9 16.6 20.9 12 22.3C7.4 20.9 4 16.9 4 11.8V5.7L12 2.2Z"
              />
              {#if item.kind === 'game'}
                <path
                  class="ld-crest"
                  d="M8.4 10.2C7.4 10.2 6.7 11.1 6.9 12.2L7.3 14.3C7.4 14.9 8.1 15.2 8.6 14.8L9.8 13.7H14.2L15.4 14.8C15.9 15.2 16.6 14.9 16.7 14.3L17.1 12.2C17.3 11.1 16.6 10.2 15.6 10.2H8.4ZM9.7 11.1V12H10.6V12.7H9.7V13.6H9V12.7H8.1V12H9V11.1H9.7ZM15.2 11.6A0.65 0.65 0 1 1 13.9 11.6A0.65 0.65 0 1 1 15.2 11.6ZM13.9 12.9A0.65 0.65 0 1 1 12.6 12.9A0.65 0.65 0 1 1 13.9 12.9Z"
                />
              {:else}
                <path
                  class="ld-crest"
                  d="M15.8 7.5L10.3 8.8V14.3A2 2 0 1 1 8.8 12.4V7.8C8.8 7.3 9.1 6.9 9.6 6.8L16.1 5.3C16.7 5.2 17.2 5.6 17.2 6.2V13.2A2 2 0 1 1 15.7 11.3V7.5Z"
                />
              {/if}
            </svg>
          </div>
          <div class="ld-profile-badge-meta">
            <div class="ld-profile-badge-title-row">
              <span class="ld-profile-badge-title">{tier.title}</span>
              <span class="ld-profile-badge-tier">{tier.hours}+ sa</span>
            </div>
            <div class="ld-profile-badge-sub">
              {item.kind === 'game' ? 'Oyun' : 'Müzik'}: {formatDurationHoursMinutes(item.totalSeconds)}
              {#if item.next}
                · Sonraki ({item.next.hours} sa): %{item.progressPct}
              {:else}
                · Maksimum kademe
              {/if}
            </div>
            <div class="ld-profile-badge-bar" aria-hidden="true">
              <div class="ld-profile-badge-fill" style="width: {item.progressPct}%;"></div>
            </div>
          </div>
        </div>
      {/each}
    </div>
  {/if}
{/if}

{#if hovered?.current}
  {@const tier = hovered.current}
  <div
    class="ld-act-tooltip tone-{tier.tone}"
    class:below={tooltipPos.below}
    style="left: {tooltipPos.x}px; top: {tooltipPos.y}px;"
    role="tooltip"
    use:portal
  >
    <div class="ld-tt-header">
      <span class="ld-tt-tier-pill">{tier.hours}+ Saat</span>
      <span class="ld-tt-title">{tier.title}</span>
    </div>
    <div class="ld-tt-stats">
      <div class="ld-tt-stat-row">
        <span>Toplam Oyun</span>
        <strong>{formatDurationHoursMinutes(resolved.totalGameSeconds)}</strong>
      </div>
      <div class="ld-tt-stat-row">
        <span>Toplam Müzik</span>
        <strong>{formatDurationHoursMinutes(resolved.totalMusicSeconds)}</strong>
      </div>
    </div>
    {#if hovered.next}
      <div class="ld-tt-next">
        <span>Sonraki ({hovered.next.hours} sa • {hovered.next.title}): {formatDurationHoursMinutes(hovered.remainingSeconds)} kaldı</span>
        <div class="ld-tt-progress">
          <div class="ld-tt-progress-fill" style="width: {hovered.progressPct}%;"></div>
        </div>
      </div>
    {:else}
      <div class="ld-tt-next is-max">Maksimum 100 saat rozeti açıldı</div>
    {/if}
  </div>
{/if}

<style>
  .ld-act-badges {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex-shrink: 0;
    vertical-align: middle;
  }

  .ld-act-chip {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 17px;
    height: 17px;
    border-radius: 5px;
    background: color-mix(in srgb, var(--badge-accent, #94a3b8) 14%, rgba(15, 23, 42, 0.72));
    border: 1px solid color-mix(in srgb, var(--badge-accent, #94a3b8) 38%, transparent);
    cursor: default;
    transition: transform 0.14s ease, filter 0.14s ease;
  }

  .ld-act-chip:hover {
    transform: translateY(-1px) scale(1.06);
  }

  .ld-act-chip.has-glow {
    box-shadow: 0 0 8px color-mix(in srgb, var(--badge-accent, #c084fc) 38%, transparent);
  }

  .ld-act-chip.is-holo {
    background: linear-gradient(135deg, rgba(251, 113, 133, 0.25), rgba(251, 191, 36, 0.22), rgba(192, 132, 252, 0.25));
    border-color: rgba(251, 113, 133, 0.65);
    box-shadow: 0 0 10px rgba(251, 113, 133, 0.42);
  }

  .ld-act-svg {
    width: 13px;
    height: 13px;
    display: block;
  }

  .ld-act-svg.lg {
    width: 24px;
    height: 24px;
  }

  .ld-shield-bg {
    fill: color-mix(in srgb, var(--badge-accent, #94a3b8) 26%, #111318);
    stroke: var(--badge-accent, #94a3b8);
    stroke-width: 1.5;
  }

  .ld-crest {
    fill: var(--badge-accent, #f8fafc);
  }

  .tone-bronze { --badge-accent: #d4915d; }
  .tone-ice { --badge-accent: #7dd3fc; }
  .tone-emerald { --badge-accent: #34d399; }
  .tone-amethyst { --badge-accent: #c084fc; }
  .tone-gold { --badge-accent: #fbbf24; }
  .tone-ruby { --badge-accent: #fb7185; }

  .ld-profile-badges {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
    gap: 8px;
    width: 100%;
  }

  .ld-profile-badge-card {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--badge-accent, #94a3b8) 10%, rgba(15, 18, 26, 0.72));
    border: 1px solid color-mix(in srgb, var(--badge-accent, #94a3b8) 32%, rgba(255, 255, 255, 0.08));
  }

  .ld-profile-badge-card.has-glow {
    box-shadow: 0 0 14px color-mix(in srgb, var(--badge-accent, #c084fc) 20%, transparent);
  }

  .ld-profile-badge-card.is-holo {
    background: linear-gradient(135deg, rgba(251, 113, 133, 0.14), rgba(251, 191, 36, 0.1), rgba(192, 132, 252, 0.14));
    border-color: rgba(251, 113, 133, 0.45);
  }

  .ld-profile-badge-emblem {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    border-radius: 8px;
    background: rgba(0, 0, 0, 0.3);
  }

  .ld-profile-badge-meta {
    min-width: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .ld-profile-badge-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .ld-profile-badge-title {
    font-size: 12px;
    font-weight: 700;
    color: var(--veil-text-primary, #f8fafc);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .ld-profile-badge-tier {
    font-size: 10px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 999px;
    color: var(--badge-accent, #cbd5e1);
    background: color-mix(in srgb, var(--badge-accent, #94a3b8) 18%, transparent);
    flex-shrink: 0;
  }

  .ld-profile-badge-sub {
    font-size: 11px;
    color: var(--veil-text-secondary, #cbd5e1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .ld-profile-badge-bar {
    height: 4px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.08);
    overflow: hidden;
    margin-top: 2px;
  }

  .ld-profile-badge-fill {
    height: 100%;
    border-radius: 999px;
    background: var(--badge-accent, #7dd3fc);
  }

  .ld-act-tooltip {
    position: fixed;
    width: 236px;
    padding: 10px 12px;
    border-radius: 10px;
    background: rgba(12, 14, 20, 0.96);
    border: 1px solid color-mix(in srgb, var(--badge-accent, #94a3b8) 42%, rgba(255, 255, 255, 0.12));
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
    backdrop-filter: blur(12px);
    z-index: 9999;
    pointer-events: none;
    transform: translateY(-100%);
    color: #f8fafc;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }

  .ld-act-tooltip.below {
    transform: none;
  }

  .ld-tt-header {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .ld-tt-tier-pill {
    font-size: 10px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 999px;
    color: var(--badge-accent, #f8fafc);
    background: color-mix(in srgb, var(--badge-accent, #94a3b8) 20%, transparent);
    border: 1px solid color-mix(in srgb, var(--badge-accent, #94a3b8) 38%, transparent);
    flex-shrink: 0;
  }

  .ld-tt-title {
    font-size: 12.5px;
    font-weight: 700;
    color: #f8fafc;
  }

  .ld-tt-stats {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 6px 8px;
    border-radius: 7px;
    background: rgba(255, 255, 255, 0.04);
    font-size: 11px;
  }

  .ld-tt-stat-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: #94a3b8;
  }

  .ld-tt-stat-row strong {
    color: #f1f5f9;
    font-weight: 600;
  }

  .ld-tt-next {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 10.5px;
    color: #94a3b8;
  }

  .ld-tt-next.is-max {
    color: var(--badge-accent, #fb7185);
    font-weight: 600;
  }

  .ld-tt-progress {
    height: 4px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.1);
    overflow: hidden;
  }

  .ld-tt-progress-fill {
    height: 100%;
    border-radius: 999px;
    background: var(--badge-accent, #7dd3fc);
  }
</style>
