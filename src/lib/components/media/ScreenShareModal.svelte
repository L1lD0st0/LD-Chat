<script lang="ts">
  import { mediaStore, type ScreenShareOptions } from '$lib/stores/media';
  import Icon from '../ui/Icon.svelte';

  let {
    open = false,
    onClose,
  }: {
    open?: boolean;
    onClose?: () => void;
  } = $props();

  let selectedResolution = $state<'1080p' | '720p' | '480p'>('1080p');
  let selectedFps = $state<60 | 45 | 30 | 15>(60);
  let shareAudio = $state(true);
  let starting = $state(false);

  const resMap: Record<string, { width: number; height: number }> = {
    '1080p': { width: 1920, height: 1080 },
    '720p': { width: 1280, height: 720 },
    '480p': { width: 854, height: 480 },
  };

  const resolutions: Array<{ id: '480p' | '720p' | '1080p'; sub: string }> = [
    { id: '480p', sub: 'SD' },
    { id: '720p', sub: 'HD' },
    { id: '1080p', sub: 'Full HD' },
  ];
  const fpsOptions: Array<15 | 30 | 45 | 60> = [15, 30, 45, 60];

  async function startShare() {
    starting = true;
    try {
      const res = resMap[selectedResolution];
      const opts: ScreenShareOptions = {
        resolution: res,
        frameRate: selectedFps,
        audio: shareAudio,
      };
      await mediaStore.startScreenShare(opts);
      onClose?.();
    } catch {
      // toast shown in store
    } finally {
      starting = false;
    }
  }

  function onOverlayClick(e: MouseEvent) {
    if (e.target === e.currentTarget && !starting) onClose?.();
  }
</script>

{#if open}
  <div class="ld-ss-overlay" role="presentation" onclick={onOverlayClick}>
    <div class="ld-ss-modal" role="dialog" aria-modal="true" aria-labelledby="ss-modal-title">
      <div class="ld-ss-header">
        <div>
          <h3 id="ss-modal-title" class="ld-ss-title">Ekran Paylaşımı</h3>
          <p class="ld-ss-subtitle">Yayın kalitesi ve ses ayarlarını seçin</p>
        </div>
        <button
          type="button"
          class="ld-ss-close"
          onclick={onClose}
          disabled={starting}
          title="Kapat"
          aria-label="Kapat"
        >
          <Icon name="x" size={16} />
        </button>
      </div>

      <div class="ld-ss-body">
        <div class="ld-ss-section">
          <div class="ld-ss-label">Çözünürlük</div>
          <div class="ld-ss-seg cols-3" role="radiogroup" aria-label="Çözünürlük">
            {#each resolutions as r (r.id)}
              <button
                type="button"
                class="ld-ss-seg-btn"
                class:active={selectedResolution === r.id}
                role="radio"
                aria-checked={selectedResolution === r.id}
                onclick={() => (selectedResolution = r.id)}
              >
                <span class="ld-ss-seg-main">{r.id}</span>
                <span class="ld-ss-seg-sub">{r.sub}</span>
              </button>
            {/each}
          </div>
        </div>

        <div class="ld-ss-section">
          <div class="ld-ss-label">Kare Hızı</div>
          <div class="ld-ss-seg cols-4" role="radiogroup" aria-label="Kare hızı">
            {#each fpsOptions as fps (fps)}
              <button
                type="button"
                class="ld-ss-seg-btn single"
                class:active={selectedFps === fps}
                role="radio"
                aria-checked={selectedFps === fps}
                onclick={() => (selectedFps = fps)}
              >
                <span class="ld-ss-seg-main">{fps} FPS</span>
              </button>
            {/each}
          </div>
        </div>

        <div class="ld-ss-audio-row">
          <div class="ld-ss-audio-info">
            <span class="ld-ss-audio-icon" aria-hidden="true"><Icon name="volume" size={16} /></span>
            <div class="ld-ss-audio-text">
              <span class="ld-ss-audio-title">Sistem Sesini Dahil Et</span>
              <span class="ld-ss-audio-desc">Uygulama ve oyun seslerini stereo olarak iletir.</span>
            </div>
          </div>
          <button
            type="button"
            class="ld-ss-switch"
            class:on={shareAudio}
            role="switch"
            aria-checked={shareAudio}
            aria-label="Sistem sesini dahil et"
            onclick={() => (shareAudio = !shareAudio)}
          >
            <span class="ld-ss-switch-knob"></span>
          </button>
        </div>
      </div>

      <div class="ld-ss-footer">
        <button type="button" class="ld-ss-cancel" onclick={onClose} disabled={starting}>İptal</button>
        <button type="button" class="ld-ss-start" onclick={startShare} disabled={starting}>
          <Icon name="broadcast" size={15} />
          <span>{starting ? 'Başlatılıyor…' : `Yayını Başlat • ${selectedResolution} ${selectedFps}fps`}</span>
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .ld-ss-overlay {
    position: fixed;
    inset: 0;
    z-index: 1000;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: rgba(0, 0, 0, 0.6);
    backdrop-filter: blur(2px);
    -webkit-backdrop-filter: blur(2px);
  }

  .ld-ss-modal {
    width: 100%;
    max-width: 440px;
    background: #11141a;
    border: 1px solid #222732;
    border-radius: 12px;
    box-shadow: 0 20px 48px rgba(0, 0, 0, 0.5);
    overflow: hidden;
  }

  .ld-ss-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 18px 20px 4px;
  }

  .ld-ss-title {
    margin: 0;
    font-size: 16px;
    font-weight: 650;
    color: #f3f4f6;
    letter-spacing: -0.01em;
  }

  .ld-ss-subtitle {
    margin: 3px 0 0;
    font-size: 12px;
    color: #9ca3af;
  }

  .ld-ss-close {
    width: 28px;
    height: 28px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    color: #9ca3af;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
    flex-shrink: 0;
  }
  .ld-ss-close:hover:not(:disabled) {
    background: #1a1f28;
    color: #f3f4f6;
  }

  .ld-ss-body {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 16px 20px 20px;
  }

  .ld-ss-section {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }

  .ld-ss-label {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #6b7280;
  }

  .ld-ss-seg {
    display: grid;
    gap: 2px;
    padding: 4px;
    background: #0b0d11;
    border: 1px solid #1e232d;
    border-radius: 8px;
  }
  .ld-ss-seg.cols-3 { grid-template-columns: repeat(3, 1fr); }
  .ld-ss-seg.cols-4 { grid-template-columns: repeat(4, 1fr); }

  .ld-ss-seg-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    min-height: 40px;
    padding: 5px 6px;
    background: transparent;
    border: 1px solid transparent;
    border-radius: 6px;
    color: #9ca3af;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  }
  .ld-ss-seg-btn.single { min-height: 34px; }
  .ld-ss-seg-btn:hover:not(.active) {
    background: #161b24;
    color: #e5e7eb;
  }
  .ld-ss-seg-btn.active {
    background: rgba(16, 185, 129, 0.15);
    border-color: rgba(16, 185, 129, 0.6);
    color: #10b981;
  }

  .ld-ss-seg-main {
    font-size: 13px;
    font-weight: 650;
    line-height: 1.2;
  }
  .ld-ss-seg-sub {
    font-size: 11px;
    font-weight: 500;
    line-height: 1.2;
    opacity: 0.75;
  }

  .ld-ss-audio-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    border-top: 1px solid #1e232d;
    padding-top: 16px;
  }

  .ld-ss-audio-info {
    display: flex;
    align-items: center;
    gap: 11px;
    min-width: 0;
  }

  .ld-ss-audio-icon {
    display: inline-flex;
    color: #9ca3af;
    flex-shrink: 0;
  }

  .ld-ss-audio-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .ld-ss-audio-title {
    font-size: 13px;
    font-weight: 600;
    color: #f3f4f6;
  }

  .ld-ss-audio-desc {
    font-size: 11px;
    color: #6b7280;
  }

  .ld-ss-switch {
    position: relative;
    width: 38px;
    height: 22px;
    border-radius: 999px;
    background: #272e3b;
    border: none;
    padding: 0;
    cursor: pointer;
    flex-shrink: 0;
    transition: background-color 0.15s ease;
  }
  .ld-ss-switch.on { background: #10b981; }
  .ld-ss-switch-knob {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: #f3f4f6;
    transition: transform 0.15s ease;
  }
  .ld-ss-switch.on .ld-ss-switch-knob { transform: translateX(16px); }

  .ld-ss-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 14px 20px;
    background: #0d1015;
    border-top: 1px solid #1e232d;
  }

  .ld-ss-cancel {
    height: 34px;
    padding: 0 12px;
    border-radius: 6px;
    background: transparent;
    border: none;
    color: #9ca3af;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  .ld-ss-cancel:hover:not(:disabled) {
    background: #1a1f28;
    color: #ffffff;
  }

  .ld-ss-start {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 34px;
    padding: 0 14px;
    border-radius: 6px;
    background: #10b981;
    border: none;
    color: #050807;
    font-size: 13px;
    font-weight: 650;
    cursor: pointer;
    transition: background-color 0.15s ease;
  }
  .ld-ss-start:hover:not(:disabled) { background: #059669; }
  .ld-ss-start:disabled,
  .ld-ss-cancel:disabled,
  .ld-ss-close:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
</style>
