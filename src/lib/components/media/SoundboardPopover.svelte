<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '$lib/components/ui/Icon.svelte';
  import { mediaStore } from '$lib/stores/media';
  import { toastStore } from '$lib/stores/notifications';
  import {
    BUILTIN_EFFECTS,
    addCustomSound,
    initSoundboard,
    removeCustomSound,
    setSoundboardEnabled,
    setSoundboardVolume,
    soundboardCooldownUntil,
    soundboardState,
    triggerBuiltin,
    triggerCustom,
    MAX_CUSTOM_BYTES,
    MAX_CUSTOM_SECONDS,
  } from '$lib/stores/soundboard';

  interface Props {
    open: boolean;
    onclose?: () => void;
    align?: 'start' | 'center' | 'end';
  }

  let { open, onclose, align = 'start' }: Props = $props();

  const media = $derived($mediaStore);
  const board = $derived($soundboardState);
  const inCall = $derived(media.isInCall);

  let nowTick = $state(Date.now());
  let fileInput = $state<HTMLInputElement | null>(null);
  let adding = $state(false);

  const cooldownLeft = $derived(Math.max(0, $soundboardCooldownUntil - nowTick));
  const disabled = $derived(!inCall || cooldownLeft > 0);

  onMount(() => {
    initSoundboard();
    const timer = setInterval(() => {
      nowTick = Date.now();
    }, 250);
    return () => clearInterval(timer);
  });

  function playBuiltin(id: string) {
    if (disabled) return;
    void triggerBuiltin(id);
  }

  function playCustom(id: string) {
    if (disabled) return;
    void triggerCustom(id);
  }

  async function onFilePicked(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    adding = true;
    try {
      const result = await addCustomSound(file);
      if (result.ok) {
        toastStore.success(`"${result.sound.name}" ses tahtasına eklendi.`);
      } else {
        toastStore.error(result.error);
      }
    } finally {
      adding = false;
    }
  }
</script>

{#if open}
  <div
    class="sb-pop"
    class:align-center={align === 'center'}
    class:align-end={align === 'end'}
    role="dialog"
    aria-label="Ses Tahtası"
    tabindex="-1"
    data-popover-root
    onmousedown={(e) => e.stopPropagation()}
  >
    <div class="sb-head">
      <span class="sb-title">
        <Icon name="music" size={14} />
        <span>Ses Tahtası</span>
      </span>
      <div class="sb-head-actions">
        <button
          type="button"
          class="sb-power"
          class:on={board.enabled}
          role="switch"
          aria-checked={board.enabled}
          title={board.enabled ? 'Ses tahtasını sustur' : 'Ses tahtasını aç'}
          aria-label={board.enabled ? 'Ses tahtasını sustur' : 'Ses tahtasını aç'}
          onclick={() => setSoundboardEnabled(!board.enabled)}
        >
          <Icon name={board.enabled ? 'volume' : 'volume-x'} size={14} />
        </button>
        {#if onclose}
          <button type="button" class="sb-close" title="Kapat" aria-label="Kapat" onclick={onclose}>
            <Icon name="x" size={14} />
          </button>
        {/if}
      </div>
    </div>

    <div class="sb-volume">
      <Icon name={board.volume === 0 ? 'volume-x' : 'volume'} size={13} />
      <input
        type="range"
        min="0"
        max="100"
        value={Math.round(board.volume * 100)}
        class="sb-slider"
        aria-label="Ses tahtası düzeyi"
        oninput={(e) => setSoundboardVolume(Number((e.target as HTMLInputElement).value) / 100)}
      />
      <span class="sb-volume-val">%{Math.round(board.volume * 100)}</span>
    </div>

    <div class="sb-grid" role="group" aria-label="Hazır sesler">
      {#each BUILTIN_EFFECTS as effect (effect.id)}
        <button
          type="button"
          class="sb-btn"
          {disabled}
          title={inCall ? effect.name : 'Sesli aramada değilsin'}
          onclick={() => playBuiltin(effect.id)}
        >
          {effect.name}
        </button>
      {/each}
    </div>

    {#if board.custom.length > 0}
      <div class="sb-custom-head">Özel Sesler</div>
      <div class="sb-custom-list">
        {#each board.custom as sound (sound.id)}
          <div class="sb-custom-row">
            <button
              type="button"
              class="sb-custom-play"
              {disabled}
              title={inCall ? sound.name : 'Sesli aramada değilsin'}
              onclick={() => playCustom(sound.id)}
            >
              <Icon name="play" size={12} />
              <span>{sound.name}</span>
            </button>
            <button
              type="button"
              class="sb-custom-del"
              title="Kaldır"
              aria-label={`${sound.name} sesini kaldır`}
              onclick={() => removeCustomSound(sound.id)}
            >
              <Icon name="x" size={12} />
            </button>
          </div>
        {/each}
      </div>
    {/if}

    <button
      type="button"
      class="sb-add"
      disabled={adding}
      title={`En fazla ${MAX_CUSTOM_SECONDS} sn, ${Math.round(MAX_CUSTOM_BYTES / 1024)} KB (.mp3 / .wav)`}
      onclick={() => fileInput?.click()}
    >
      <Icon name="plus" size={13} />
      <span>{adding ? 'Ekleniyor…' : 'Özel Ses Ekle'}</span>
    </button>
    <input
      bind:this={fileInput}
      type="file"
      class="sb-file"
      accept=".mp3,.wav,audio/mpeg,audio/wav"
      aria-label="Özel ses dosyası seç"
      onchange={onFilePicked}
    />

    {#if !inCall}
      <p class="sb-hint">Ses göndermek için önce sesli kanala katıl.</p>
    {:else if cooldownLeft > 0}
      <p class="sb-hint">Bekleme: {Math.ceil(cooldownLeft / 1000)} sn</p>
    {/if}
  </div>
{/if}

<style>
  .sb-pop {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    width: 300px;
    max-width: calc(100vw - 24px);
    max-height: min(70vh, 460px);
    overflow-y: auto;
    background: #14181f;
    border: 1px solid #252b36;
    border-radius: 12px;
    padding: 10px;
    z-index: 9999;
    box-sizing: border-box;
    box-shadow: 0 18px 40px rgba(0, 0, 0, 0.55);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .sb-pop.align-center {
    left: 50%;
    transform: translateX(-50%);
  }
  .sb-pop.align-end {
    left: auto;
    right: 0;
  }

  .sb-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 2px;
  }
  .sb-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: #9ca3af;
  }
  .sb-head-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .sb-power,
  .sb-close {
    width: 24px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: #9ca3af;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  }
  .sb-power:hover,
  .sb-close:hover {
    background: #1e2430;
    color: #f3f4f6;
  }
  .sb-power.on {
    color: #10b981;
  }

  .sb-volume {
    display: flex;
    align-items: center;
    gap: 8px;
    color: #9ca3af;
    padding: 0 2px;
  }
  .sb-slider {
    flex: 1;
    height: 4px;
    accent-color: #10b981;
    cursor: pointer;
  }
  .sb-volume-val {
    font-family: var(--font-mono, monospace);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: #d1d5db;
    min-width: 30px;
    text-align: right;
  }

  .sb-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
  }
  .sb-btn {
    height: 34px;
    min-width: 0;
    padding: 0 4px;
    border: 1px solid #252b36;
    border-radius: 8px;
    background: #1c212b;
    color: #e5e7eb;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }
  .sb-btn:hover:not(:disabled) {
    background: #252b38;
    border-color: #343d4e;
    color: #ffffff;
  }
  .sb-btn:active:not(:disabled) {
    border-color: rgba(16, 185, 129, 0.6);
    color: #10b981;
  }
  .sb-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .sb-custom-head {
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: #6b7280;
    padding: 2px 2px 0;
  }
  .sb-custom-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 132px;
    overflow-y: auto;
  }
  .sb-custom-row {
    display: flex;
    align-items: stretch;
    gap: 4px;
  }
  .sb-custom-play {
    flex: 1;
    min-width: 0;
    height: 30px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    border: 1px solid #252b36;
    border-radius: 7px;
    background: #1c212b;
    color: #d1d5db;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  .sb-custom-play span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sb-custom-play:hover:not(:disabled) {
    background: #252b38;
    color: #ffffff;
  }
  .sb-custom-play:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .sb-custom-del {
    width: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid #252b36;
    border-radius: 7px;
    background: transparent;
    color: #9ca3af;
    cursor: pointer;
  }
  .sb-custom-del:hover {
    background: rgba(220, 38, 38, 0.16);
    color: #fca5a5;
  }

  .sb-add {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 30px;
    border: 1px dashed #2f3745;
    border-radius: 8px;
    background: transparent;
    color: #9ca3af;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }
  .sb-add:hover:not(:disabled) {
    border-color: rgba(16, 185, 129, 0.6);
    color: #10b981;
  }
  .sb-add:disabled {
    opacity: 0.5;
    cursor: wait;
  }
  .sb-file {
    display: none;
  }
  .sb-hint {
    margin: 0;
    padding: 0 2px;
    font-size: 11px;
    color: #6b7280;
  }
</style>
