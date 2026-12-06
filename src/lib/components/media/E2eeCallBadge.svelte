<script lang="ts">
  import { onDestroy } from 'svelte';
  import { mediaStore } from '$lib/stores/media';
  import Icon from '../ui/Icon.svelte';

  const media = $derived($mediaStore);
  let showDetails = $state(false);
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;

  function clearHoverTimer() {
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
  }

  function onMouseEnter() {
    clearHoverTimer();
    hoverTimer = setTimeout(() => {
      showDetails = true;
    }, 140);
  }

  function onMouseLeave() {
    clearHoverTimer();
    hoverTimer = setTimeout(() => {
      showDetails = false;
    }, 220);
  }

  onDestroy(() => {
    clearHoverTimer();
  });
</script>

<div
  class="veil-e2ee-container"
  onmouseenter={onMouseEnter}
  onmouseleave={onMouseLeave}
  role="region"
  aria-label="Görüşme Güvenliği"
>
  <button
    type="button"
    class="veil-e2ee-badge"
    onclick={() => (showDetails = !showDetails)}
    aria-expanded={showDetails}
    class:off={!media.isE2ee}
    title={media.isE2ee ? 'Uçtan uca şifreli görüşme (E2EE)' : 'Medya şifrelemesi bu görüşmede etkin değil'}
  >
    <span class="veil-e2ee-lock" aria-hidden="true">
      <Icon name={media.isE2ee ? 'lock' : 'unlock'} size={11} />
    </span>
    <span class="veil-e2ee-text">{media.isE2ee ? 'E2EE' : 'Şifresiz'}</span>
  </button>

  {#if showDetails}
    <div class="veil-e2ee-backdrop" onclick={() => (showDetails = false)} aria-hidden="true"></div>
    <div class="veil-e2ee-popover" class:off={!media.isE2ee} role="tooltip">
      <div class="veil-e2ee-pop-header">
        <div class="veil-e2ee-icon-circle">
          <Icon name={media.isE2ee ? 'lock' : 'unlock'} size={14} />
        </div>
        <div class="veil-e2ee-header-titles">
          <div class="veil-e2ee-title">{media.isE2ee ? 'Uçtan Uca Şifreli Görüşme' : 'Medya Şifrelemesi Kapalı'}</div>
          <div class="veil-e2ee-subtitle">{media.isE2ee ? 'Sıfır Bilgi (Zero-Knowledge)' : 'Yalnızca taşıma katmanı (DTLS-SRTP)'}</div>
        </div>
      </div>

      <p class="veil-e2ee-desc">
        {media.isE2ee
          ? 'Bu görüşmedeki tüm ses, görüntü ve ekran akışları katılımcı cihazlarında uçtan uca şifrelenir.'
          : 'Bu görüşmede uçtan uca medya şifrelemesi etkinleştirilemedi. Akışlar yalnızca taşıma katmanında (DTLS-SRTP) korunur.'}
      </p>

      <div class="veil-e2ee-specs">
        <div class="veil-e2ee-spec-row">
          <span>Protokol</span>
          <span class="val">{media.isE2ee ? (media.e2eeScope || 'Uçtan Uca Şifreli') : 'Kapalı'}</span>
        </div>
        <div class="veil-e2ee-spec-row">
          <span>Şifreleme</span>
          <span class="val">{media.isE2ee ? 'SFrame / AES-256-GCM' : '—'}</span>
        </div>
        <div class="veil-e2ee-spec-row">
          <span>Gecikme</span>
          <span class="val">{media.latencyMs != null ? `${media.latencyMs} ms` : '—'}</span>
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .veil-e2ee-container {
    position: relative;
    display: inline-flex;
    align-items: center;
    z-index: var(--z-popover);
  }

  .veil-e2ee-badge.off {
    color: #f59e0b;
    border-color: #3a2c14;
    background: #171208;
  }

  .veil-e2ee-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px;
    border-radius: 6px;
    border: 1px solid #222732;
    background: #14181f;
    color: #9ca3af;
    font-size: 11px;
    font-weight: 500;
    letter-spacing: 0.02em;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
    user-select: none;
    line-height: 1.2;
  }

  .veil-e2ee-badge:hover {
    border-color: #323946;
    background: #1a1f28;
    color: #f3f4f6;
  }

  .veil-e2ee-lock {
    display: inline-flex;
    align-items: center;
    color: #10b981;
  }

  .veil-e2ee-badge.off .veil-e2ee-lock,
  .veil-e2ee-popover.off .veil-e2ee-icon-circle {
    color: #f59e0b;
    background: rgba(245, 158, 11, 0.14);
  }

  .veil-e2ee-text {
    font-size: 10.5px;
    letter-spacing: 0.03em;
  }

  .veil-e2ee-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-popover);
  }

  .veil-e2ee-popover {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    width: 256px;
    background: #14181f;
    border: 1px solid #222732;
    border-radius: 10px;
    padding: 10px 12px;
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.55);
    z-index: var(--z-popover);
    display: flex;
    flex-direction: column;
    gap: 8px;
    animation: veilPop 0.14s cubic-bezier(0.16, 1, 0.3, 1);
  }

  @keyframes veilPop {
    from { opacity: 0; transform: translateY(-3px) scale(0.98); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }

  .veil-e2ee-pop-header {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .veil-e2ee-icon-circle {
    width: 26px;
    height: 26px;
    border-radius: 6px;
    background: rgba(16, 185, 129, 0.12);
    color: #10b981;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .veil-e2ee-header-titles {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .veil-e2ee-title {
    font-size: 11px;
    font-weight: 700;
    color: var(--veil-text-primary, #fff);
  }

  .veil-e2ee-subtitle {
    font-size: 9px;
    color: var(--veil-text-muted, #80848e);
  }

  .veil-e2ee-desc {
    font-size: 11px;
    line-height: 1.4;
    color: var(--veil-text-secondary, #dbdee1);
    margin: 0;
  }

  .veil-e2ee-specs {
    display: flex;
    flex-direction: column;
    gap: 3px;
    background: var(--veil-bg-void, #111214);
    border-radius: var(--radius-sm, 6px);
    padding: 6px 8px;
  }

  .veil-e2ee-spec-row {
    display: flex;
    justify-content: space-between;
    font-size: 10px;
    color: var(--veil-text-muted, #80848e);
  }

  .veil-e2ee-spec-row .val {
    color: var(--veil-text-primary, #fff);
    font-weight: 600;
    font-family: var(--font-mono, monospace);
  }
</style>
