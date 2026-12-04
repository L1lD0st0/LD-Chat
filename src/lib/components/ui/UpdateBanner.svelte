<script lang="ts">
  import { updaterStore } from '$lib/stores/updater';
  import Icon from '$lib/components/ui/Icon.svelte';

  const updater = $derived($updaterStore);
</script>

{#if updater.isBannerVisible && updater.updateInfo}
  <div class="ld-update-banner" role="region" aria-label="Güncelleme bildirimi">
    <button
      type="button"
      class="ld-update-banner-info"
      onclick={() => updaterStore.openModal()}
    >
      <span class="ld-update-banner-badge">
        <Icon name="sparkle" size={14} />
      </span>
      <span class="ld-update-banner-text">
        <span class="ld-update-banner-title">
          Yeni sürüm yayınlandı: v{updater.updateInfo.version}
        </span>
        <span class="ld-update-banner-sub">
          Sürüm notlarını görüntülemek ve güncellemek için tıklayın
        </span>
      </span>
    </button>

    <div class="ld-update-banner-actions">
      <button
        type="button"
        class="ld-update-banner-btn"
        onclick={() => updaterStore.openModal()}
      >
        <span>Güncelle</span>
        <Icon name="arrow-right" size={13} />
      </button>

      <button
        type="button"
        class="ld-update-banner-close"
        onclick={() => updaterStore.dismissBanner()}
        title="Kapat"
        aria-label="Güncelleme bildirimini kapat"
      >
        <Icon name="x" size={14} />
      </button>
    </div>
  </div>
{/if}

<style>
  .ld-update-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 7px 14px;
    background: #0f1622;
    border-bottom: 1px solid var(--veil-border);
    z-index: 90;
    flex-shrink: 0;
  }

  .ld-update-banner-info {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    flex: 1;
    text-align: left;
    cursor: pointer;
  }

  .ld-update-banner-badge {
    width: 26px;
    height: 26px;
    border-radius: 6px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    background: rgba(56, 189, 248, 0.12);
    border: 1px solid rgba(143, 227, 245, 0.28);
    color: #67c7e8;
  }

  .ld-update-banner-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .ld-update-banner-title {
    font-size: 12px;
    font-weight: 600;
    color: #8fe3f5;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .ld-update-banner-info:hover .ld-update-banner-title {
    text-decoration: underline;
  }

  .ld-update-banner-sub {
    font-size: 11px;
    color: var(--veil-text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .ld-update-banner-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  .ld-update-banner-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 11px;
    border-radius: 6px;
    background: var(--veil-brand);
    border: 1px solid var(--veil-brand-border);
    color: var(--veil-brand-foreground);
    font-size: 12px;
    font-weight: 600;
    transition: background var(--t-fast);
  }

  .ld-update-banner-btn:hover {
    background: var(--veil-brand-hover);
  }

  .ld-update-banner-close {
    width: 26px;
    height: 26px;
    border-radius: 6px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--veil-text-muted);
    transition: background var(--t-fast), color var(--t-fast);
  }

  .ld-update-banner-close:hover {
    background: var(--veil-bg-surface);
    color: var(--veil-text-primary);
  }
</style>
