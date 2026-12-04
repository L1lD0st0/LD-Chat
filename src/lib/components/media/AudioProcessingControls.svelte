<script lang="ts">
  import { settingsApi, type AppSettings, type NoiseSuppressionMode } from '$lib/api/tauri';
  import { mediaStore } from '$lib/stores/media';
  import { toastStore } from '$lib/stores/notifications';

  interface Props {
    open: boolean;
    /** Render inline inside an existing popover instead of a floating panel. */
    inline?: boolean;
  }

  let { open, inline = false }: Props = $props();

  let settings = $state<AppSettings | null>(null);
  let busy = $state(false);

  const NOISE_OPTIONS: Array<{ value: 'off' | 'standard' | 'ai'; label: string }> = [
    { value: 'off', label: 'Kapalı' },
    { value: 'standard', label: 'Standart' },
    { value: 'ai', label: 'AI' },
  ];

  const mode = $derived<NoiseSuppressionMode>(settings?.noiseSuppressionMode ?? 'rnnoise');
  const selected = $derived<'off' | 'standard' | 'ai'>(
    mode === 'off' ? 'off' : mode === 'deepfilternet3' ? 'ai' : 'standard'
  );

  $effect(() => {
    if (!open) return;
    void load();
  });

  async function load() {
    try {
      settings = await settingsApi.get();
    } catch { /* keep previous */ }
  }

  async function save(patch: Partial<AppSettings>) {
    if (!settings || busy) return;
    const previous = settings;
    const next = { ...settings, ...patch } as AppSettings;
    settings = next;
    busy = true;
    try {
      settings = await settingsApi.update(next);
      window.dispatchEvent(new CustomEvent('veilanon:settings-updated'));
      await mediaStore.applyAudioProcessingSettings();
    } catch {
      settings = previous;
      toastStore.error('Ses işleme ayarı uygulanamadı.');
    } finally {
      busy = false;
    }
  }

  function pickMode(value: 'off' | 'standard' | 'ai') {
    if (value === 'off') {
      void save({ noiseSuppressionMode: 'off', noiseSuppression: false });
    } else if (value === 'standard') {
      void save({ noiseSuppressionMode: 'rnnoise', noiseSuppression: true });
    } else {
      void save({ noiseSuppressionMode: 'deepfilternet3', noiseSuppression: true });
    }
  }
</script>

{#if open}
  <div class="proc-pop" class:inline role="dialog" aria-label="Ses işleme">
    <div class="proc-title">SES İŞLEME</div>

    <div class="proc-section-label">Gürültü Engelleme</div>
    <div class="proc-seg" role="radiogroup" aria-label="Gürültü engelleme modu">
      {#each NOISE_OPTIONS as opt (opt.value)}
        <button
          type="button"
          class="proc-seg-btn"
          class:active={selected === opt.value}
          aria-pressed={selected === opt.value}
          disabled={busy}
          onclick={() => pickMode(opt.value)}
        >
          {opt.label}
        </button>
      {/each}
    </div>

    <button
      type="button"
      class="proc-toggle-row"
      role="switch"
      aria-checked={settings?.echoCancellation ?? true}
      aria-label="Yankı engelleme"
      disabled={busy || !settings}
      onclick={() => void save({ echoCancellation: !(settings?.echoCancellation ?? true) })}
    >
      <span>Yankı Engelleme</span>
      <span class="proc-switch" class:on={settings?.echoCancellation ?? true}>
        <span class="proc-knob"></span>
      </span>
    </button>

    <button
      type="button"
      class="proc-toggle-row"
      role="switch"
      aria-checked={settings?.autoGainControl ?? true}
      aria-label="Otomatik kazanç"
      disabled={busy || !settings}
      onclick={() => void save({ autoGainControl: !(settings?.autoGainControl ?? true) })}
    >
      <span>Otomatik Kazanç</span>
      <span class="proc-switch" class:on={settings?.autoGainControl ?? true}>
        <span class="proc-knob"></span>
      </span>
    </button>
  </div>
{/if}

<style>
  .proc-pop {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    width: 270px;
    padding: 10px;
    background: #14181f;
    border: 1px solid #252b36;
    border-radius: 12px;
    box-shadow: 0 18px 40px rgba(0, 0, 0, 0.55);
    z-index: 120;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .proc-pop.inline {
    position: static;
    width: 100%;
    padding: 0;
    background: transparent;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }
  .proc-title {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.06em;
    color: #9ca3af;
    padding: 2px 4px;
  }
  .proc-section-label {
    font-size: 11px;
    font-weight: 600;
    color: #9ca3af;
    padding: 0 4px;
  }
  .proc-seg {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px;
    padding: 3px;
    background: #0b0d11;
    border: 1px solid #1e232d;
    border-radius: 8px;
  }
  .proc-seg-btn {
    height: 28px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: #9ca3af;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
  }
  .proc-seg-btn:hover {
    background: #14181f;
    color: #e5e7eb;
  }
  .proc-seg-btn.active {
    background: rgba(16, 185, 129, 0.15);
    border-color: rgba(16, 185, 129, 0.6);
    color: #ffffff;
  }
  .proc-toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 6px 4px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: #e5e7eb;
    font-size: 13px;
    cursor: pointer;
  }
  .proc-toggle-row:hover {
    background: #1c212b;
  }
  .proc-switch {
    width: 34px;
    height: 18px;
    border-radius: 999px;
    background: #272e3b;
    display: inline-flex;
    align-items: center;
    padding: 2px;
    transition: background-color 0.15s ease;
  }
  .proc-switch.on {
    background: #10b981;
  }
  .proc-knob {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: #ffffff;
    transition: transform 0.15s ease;
  }
  .proc-switch.on .proc-knob {
    transform: translateX(16px);
  }
</style>
