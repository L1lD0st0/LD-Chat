<script lang="ts">
  import { onDestroy } from 'svelte';
  import Icon, { type IconName } from '../ui/Icon.svelte';
  import {
    keybindsStore,
    keyboardEventToAccelerator,
    type KeybindAction,
  } from '$lib/stores/keybinds';

  const keybinds = $derived($keybindsStore);
  let capturingAction = $state<KeybindAction | null>(null);
  let savingAction = $state<KeybindAction | null>(null);

  const ACTIONS: Array<{
    id: KeybindAction;
    title: string;
    description: string;
    icon: IconName;
  }> = [
    {
      id: 'toggleMute',
      title: 'Mikrofonu Sustur / Aç',
      description: 'Aktif ses kanalında mikrofonunuzu tek tuşla susturur veya açar.',
      icon: 'mic-off',
    },
    {
      id: 'toggleDeafen',
      title: 'Sağırlaştır / Aç',
      description: 'Gelen sesleri ve mikrofonunuzu aynı anda susturur veya geri açar.',
      icon: 'volume-x',
    },
    {
      id: 'pushToTalk',
      title: 'Bas-Konuş (Push-to-Talk)',
      description: 'Tuşa basılı tuttuğunuz sürece mikrofonu açar, bıraktığınızda kapatır.',
      icon: 'mic',
    },
  ];

  function stopCapture() {
    capturingAction = null;
    keybindsStore.setCapturing(false);
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onCaptureKeyDown, true);
      window.removeEventListener('blur', stopCapture);
    }
  }

  async function onCaptureKeyDown(e: KeyboardEvent) {
    if (!capturingAction) return;
    e.preventDefault();
    e.stopPropagation();

    if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      stopCapture();
      return;
    }

    const accelerator = keyboardEventToAccelerator(e);
    if (!accelerator) return;

    const target = capturingAction;
    stopCapture();
    savingAction = target;
    try {
      await keybindsStore.setBinding(target, accelerator);
    } finally {
      savingAction = null;
    }
  }

  function startCapture(action: KeybindAction) {
    if (capturingAction === action) {
      stopCapture();
      return;
    }
    stopCapture();
    capturingAction = action;
    keybindsStore.setCapturing(true);
    window.addEventListener('keydown', onCaptureKeyDown, true);
    window.addEventListener('blur', stopCapture);
  }

  async function clearShortcut(action: KeybindAction) {
    if (capturingAction === action) stopCapture();
    savingAction = action;
    try {
      await keybindsStore.clearBinding(action);
    } finally {
      savingAction = null;
    }
  }

  onDestroy(() => {
    stopCapture();
  });
</script>

<section aria-labelledby="keybinds-title">
  <h2 class="veil-settings-title" id="keybinds-title">Tuş Atamaları</h2>
  <p class="veil-keybinds-intro">
    Global tuş atamaları uygulama arka plandayken veya oyun içindeyken de çalışır. Atama yapmak için
    <strong>Tuş Ata</strong> butonuna basıp istediğiniz kombinasyonu tuşlayın.
  </p>

  <div class="veil-settings-group">
    <div class="veil-settings-group-label">Global Ses Kısayolları</div>

    {#each ACTIONS as item (item.id)}
      {@const current = keybinds[item.id]}
      {@const isCapturing = capturingAction === item.id}
      {@const isBusy = savingAction === item.id}

      <div class="veil-keybind-card" class:capturing={isCapturing}>
        <div class="veil-keybind-info">
          <div class="veil-keybind-title-row">
            <span class="veil-keybind-icon"><Icon name={item.icon} size={16} /></span>
            <span class="veil-settings-row-label">{item.title}</span>
          </div>
          <div class="veil-settings-row-desc">{item.description}</div>
        </div>

        <div class="veil-keybind-controls">
          <span class="veil-keybind-pill" class:empty={!current && !isCapturing} class:recording={isCapturing}>
            {#if isCapturing}
              Tuşa basın… (ESC)
            {:else if current}
              {current}
            {:else}
              Atanmadı
            {/if}
          </span>

          <button
            type="button"
            class="btn btn-sm"
            class:btn-primary={isCapturing}
            class:btn-secondary={!isCapturing}
            disabled={isBusy}
            onclick={() => startCapture(item.id)}
          >
            <Icon name="key" size={13} />
            <span>{isCapturing ? 'İptal' : 'Tuş Ata'}</span>
          </button>

          {#if current}
            <button
              type="button"
              class="btn-icon veil-keybind-clear"
              title="Kısayolu temizle"
              aria-label="{item.title} kısayolunu temizle"
              disabled={isBusy}
              onclick={() => void clearShortcut(item.id)}
            >
              <Icon name="x" size={14} />
            </button>
          {/if}
        </div>
      </div>
    {/each}
  </div>

  <p class="veil-settings-row-desc veil-note">
    İpucu: Tek başına harf yerine <code>Ctrl+Shift+M</code>, <code>Alt+D</code> veya <code>F9</code>
    gibi kombinasyonlar kullanmanız yazı yazarken çakışmaları önler.
  </p>
</section>

<style>
  .veil-keybinds-intro {
    font-size: var(--text-sm);
    color: var(--veil-text-secondary);
    line-height: 1.5;
    margin: 0 0 var(--space-4);
  }

  .veil-keybind-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    padding: var(--space-3) var(--space-4);
    border-radius: var(--radius-lg);
    border: 1px solid var(--veil-border-subtle);
    background: var(--veil-bg-surface);
    margin-bottom: var(--space-2);
    transition: border-color var(--t-fast), background var(--t-fast);
  }

  .veil-keybind-card.capturing {
    border-color: var(--veil-brand);
    background: color-mix(in srgb, var(--veil-brand) 8%, var(--veil-bg-surface));
  }

  .veil-keybind-info {
    min-width: 0;
    flex: 1;
  }

  .veil-keybind-title-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-bottom: 2px;
  }

  .veil-keybind-icon {
    color: var(--veil-brand);
    display: inline-flex;
    align-items: center;
  }

  .veil-keybind-controls {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-shrink: 0;
  }

  .veil-keybind-pill {
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    font-weight: 600;
    padding: 5px 10px;
    border-radius: var(--radius-md);
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-default);
    color: var(--veil-text-primary);
    min-width: 96px;
    text-align: center;
    user-select: none;
  }

  .veil-keybind-pill.empty {
    color: var(--veil-text-muted);
    font-family: var(--font-sans);
    font-weight: 500;
  }

  .veil-keybind-pill.recording {
    color: var(--veil-brand);
    border-color: var(--veil-brand);
    font-family: var(--font-sans);
  }

  .veil-keybind-clear {
    width: 28px;
    height: 28px;
    border-radius: var(--radius-md);
    border: 1px solid var(--veil-border-subtle);
    background: transparent;
    color: var(--veil-text-muted);
  }

  .veil-keybind-clear:hover {
    color: var(--veil-danger);
    border-color: color-mix(in srgb, var(--veil-danger) 40%, transparent);
  }

  @media (max-width: 680px) {
    .veil-keybind-card {
      flex-direction: column;
      align-items: stretch;
    }
    .veil-keybind-controls {
      justify-content: flex-end;
    }
  }
</style>
