<script lang="ts">
  import Icon from '$lib/components/ui/Icon.svelte';
  import {
    type ScreenShareQuality,
    type ScreenShareResolution,
    type ScreenShareFps,
    type ScreenShareContentHint,
  } from '$lib/utils/screenShareQuality';

  interface Props {
    open: boolean;
    quality: ScreenShareQuality;
    onchange: (quality: ScreenShareQuality) => void;
  }

  let { open, quality, onchange }: Props = $props();

  const RESOLUTIONS: Array<{ value: ScreenShareResolution; label: string }> = [
    { value: '720p', label: '720p' },
    { value: '1080p', label: '1080p' },
    { value: 'source', label: 'Kaynak (Orijinal)' },
  ];
  const FPS: ScreenShareFps[] = [30, 60];
  const HINTS: Array<{ value: ScreenShareContentHint; label: string; hint: string }> = [
    { value: 'motion', label: 'Akıcı', hint: 'Oyun / Video' },
    { value: 'detail', label: 'Keskin Metin', hint: 'Kod / Ekran' },
  ];

  function patch(partial: Partial<ScreenShareQuality>) {
    onchange({ ...quality, ...partial });
  }
</script>

{#if open}
  <div
    class="ssq-pop"
    role="dialog"
    aria-label="Yayın Kalitesi"
    tabindex="-1"
    data-popover-root
    onmousedown={(e) => e.stopPropagation()}
  >
    <div class="ssq-title">
      <Icon name="monitor" size={14} />
      <span>Yayın Kalitesi</span>
    </div>

    <div class="ssq-label">Çözünürlük</div>
    <div class="ssq-seg">
      {#each RESOLUTIONS as opt (opt.value)}
        <button
          type="button"
          class="ssq-seg-btn"
          class:active={quality.resolution === opt.value}
          aria-pressed={quality.resolution === opt.value}
          onclick={() => patch({ resolution: opt.value })}
        >
          {opt.label}
        </button>
      {/each}
    </div>

    <div class="ssq-label">Kare Hızı</div>
    <div class="ssq-seg two">
      {#each FPS as fps (fps)}
        <button
          type="button"
          class="ssq-seg-btn"
          class:active={quality.fps === fps}
          aria-pressed={quality.fps === fps}
          onclick={() => patch({ fps })}
        >
          {fps} FPS
        </button>
      {/each}
    </div>

    <div class="ssq-label">İçerik İpucu</div>
    <div class="ssq-list">
      {#each HINTS as hint (hint.value)}
        <button
          type="button"
          class="ssq-row"
          class:active={quality.contentHint === hint.value}
          aria-pressed={quality.contentHint === hint.value}
          onclick={() => patch({ contentHint: hint.value })}
        >
          <span class="ssq-row-text">
            <span class="ssq-row-label">{hint.label}</span>
            <span class="ssq-row-hint">({hint.hint})</span>
          </span>
          {#if quality.contentHint === hint.value}
            <span class="ssq-check"><Icon name="check" size={13} /></span>
          {/if}
        </button>
      {/each}
    </div>

    <button
      type="button"
      class="ssq-row audio"
      role="switch"
      aria-checked={quality.audio}
      onclick={() => patch({ audio: !quality.audio })}
    >
      <span class="ssq-row-text">
        <span class="ssq-row-label">Sistem Sesi</span>
        <span class="ssq-row-hint">(Stereo, 48 kHz)</span>
      </span>
      <span class="ssq-switch" class:on={quality.audio}><span class="ssq-knob"></span></span>
    </button>
  </div>
{/if}

<style>
  .ssq-pop {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    width: 240px;
    padding: 10px;
    background: #14181f;
    border: 1px solid #252b36;
    border-radius: 12px;
    box-shadow: 0 18px 40px rgba(0, 0, 0, 0.55);
    z-index: 9999;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .ssq-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: #9ca3af;
    padding: 2px 4px 4px;
  }
  .ssq-label {
    font-size: 11px;
    font-weight: 600;
    color: #9ca3af;
    padding: 0 4px;
  }
  .ssq-seg {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px;
    padding: 3px;
    background: #0b0d11;
    border: 1px solid #1e232d;
    border-radius: 8px;
  }
  .ssq-seg.two {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ssq-seg-btn {
    height: 26px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: #9ca3af;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
  }
  .ssq-seg-btn:hover {
    background: #1c212b;
    color: #e5e7eb;
  }
  .ssq-seg-btn.active {
    background: rgba(16, 185, 129, 0.15);
    border-color: rgba(16, 185, 129, 0.6);
    color: #ffffff;
  }
  .ssq-list {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .ssq-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    padding: 6px 8px;
    border: 1px solid transparent;
    border-radius: 8px;
    background: transparent;
    color: #d1d5db;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.12s ease, color 0.12s ease;
  }
  .ssq-row:hover {
    background: #1c212b;
    color: #ffffff;
  }
  .ssq-row.active {
    background: rgba(16, 185, 129, 0.1);
    border-color: rgba(16, 185, 129, 0.45);
    color: #ffffff;
  }
  .ssq-row-text {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .ssq-row-label {
    font-size: 12px;
    font-weight: 600;
  }
  .ssq-row-hint {
    font-size: 10px;
    color: #9ca3af;
  }
  .ssq-check {
    color: #10b981;
    display: inline-flex;
  }
  .ssq-switch {
    width: 32px;
    height: 17px;
    border-radius: 999px;
    background: #272e3b;
    display: inline-flex;
    align-items: center;
    padding: 2px;
    transition: background-color 0.15s ease;
  }
  .ssq-switch.on {
    background: #10b981;
  }
  .ssq-knob {
    width: 13px;
    height: 13px;
    border-radius: 50%;
    background: #ffffff;
    transition: transform 0.15s ease;
  }
  .ssq-switch.on .ssq-knob {
    transform: translateX(15px);
  }
</style>
