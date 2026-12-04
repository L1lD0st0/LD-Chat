<script lang="ts">
  import { onMount } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { uiStore } from '$lib/stores/ui';
  import { spaceStore } from '$lib/stores/spaces';
  import { toastStore } from '$lib/stores/notifications';
  import Icon from '../ui/Icon.svelte';

  type ModalMode = 'create' | 'join';
  let mode = $state<ModalMode>('create');

  // Create state
  let name = $state('');
  let isPublic = $state(true);
  let creating = $state(false);
  let error = $state<string | null>(null);

  // Join state
  let joinQuery = $state('');
  let joining = $state(false);
  let publicSpaces = $state<Array<{ id: string; name: string; description?: string | null; iconHash?: string | null; memberCount: number; customLink?: string | null }>>([]);
  let searching = $state(false);

  function formatError(err: unknown): string {
    const msg = String(err).replace(/^Error:\s*/, '');
    if (msg.includes('not authenticated') || msg.includes('Unauthenticated')) {
      return 'Oturum bilgisi doÄŸrulanamadÄ±. LÃ¼tfen uygulamayÄ± yeniden baÅŸlatÄ±n veya kimliÄŸinizi aÃ§Ä±n.';
    }
    if (msg.includes('Space name must be')) {
      return 'Topluluk adÄ± 1-64 karakter arasÄ±nda olmalÄ±dÄ±r.';
    }
    if (msg.includes('PermissionDenied') || msg.includes('permission denied')) {
      return 'Bu iÅŸlem iÃ§in yetkiniz yok veya topluluktan yasaklandÄ±nÄ±z.';
    }
    if (msg.includes('Topluluk bulunamadÄ±') || msg.includes('baÄŸlantÄ± geÃ§ersiz')) {
      return 'Topluluk bulunamadÄ± veya davet baÄŸlantÄ±sÄ± geÃ§ersiz.';
    }
    return msg;
  }

  async function create() {
    const trimmed = name.trim();
    if (trimmed.length < 2 || creating) return;
    creating = true;
    error = null;
    try {
      const space = await spaceStore.createSpace(trimmed, undefined, isPublic);
      toastStore.success('Topluluk oluÅŸturuldu.');
      await spaceStore.loadSpaces();
      uiStore.navigate(space.id, null);
      uiStore.closeModal();
    } catch (err) {
      error = formatError(err);
    } finally {
      creating = false;
    }
  }

  async function searchSpaces() {
    searching = true;
    try {
      const results = await invoke<typeof publicSpaces>('spaces_search_public', { query: joinQuery });
      publicSpaces = results;
    } catch {
      publicSpaces = [];
    } finally {
      searching = false;
    }
  }

  async function joinSpace(idOrLink: string) {
    const trimmed = idOrLink.trim();
    if (!trimmed || joining) return;
    joining = true;
    error = null;
    try {
      const space = await invoke<{ id: string; name: string }>('spaces_join_public', { spaceIdOrLink: trimmed });
      await spaceStore.loadSpaces();
      toastStore.success(`${space.name} topluluÄŸuna katÄ±ldÄ±n!`);
      uiStore.navigate(space.id, null);
      uiStore.closeModal();
    } catch (err) {
      error = formatError(err);
    } finally {
      joining = false;
    }
  }

  onMount(() => {
    void searchSpaces();
  });
</script>

<div class="veil-create-space">
  <!-- Mode Selector Tabs -->
  <div class="veil-modal-mode-tabs">
    <button
      type="button"
      class="veil-mode-tab"
      class:active={mode === 'create'}
      onclick={() => { mode = 'create'; error = null; }}
    >
      <Icon name="plus" size={15} />
      <span>Topluluk OluÅŸtur</span>
    </button>
    <button
      type="button"
      class="veil-mode-tab"
      class:active={mode === 'join'}
      onclick={() => { mode = 'join'; error = null; searchSpaces(); }}
    >
      <Icon name="search" size={15} />
      <span>TopluluÄŸa KatÄ±l & KeÅŸfet</span>
    </button>
  </div>

  {#if error}
    <div class="veil-alert-error" role="alert">{error}</div>
  {/if}

  {#if mode === 'create'}
    <div class="veil-tab-content">
      <h2 class="veil-settings-title">Yeni Bir Topluluk BaÅŸlat</h2>
      <p class="veil-create-desc">
        Topluluk; arkadaÅŸlarÄ±nla metin ve ses kanallarÄ± Ã¼zerinden uÃ§tan uca ÅŸifreli olarak iletiÅŸim kurabileceÄŸin baÄŸÄ±msÄ±z bir alandÄ±r.
      </p>

      <div class="veil-form-group">
        <label class="veil-form-label" for="space-name">Topluluk AdÄ±</label>
        <input
          id="space-name"
          class="veil-input"
          bind:value={name}
          placeholder="Ã¶rn: Siber GÃ¼venlik TopluluÄŸu"
          maxlength={64}
          autocomplete="off"
          onkeydown={(e) => { if (e.key === 'Enter') create(); }}
        />
        <span class="veil-form-desc">1-64 karakter arasÄ±. Ä°smi daha sonra deÄŸiÅŸtirebilirsin.</span>
      </div>

      <div class="veil-form-group">
        <span class="veil-form-label">KatÄ±lÄ±m ve GÃ¶rÃ¼nÃ¼rlÃ¼k</span>
        <div class="ld-vis-grid" role="radiogroup" aria-label="Topluluk gÃ¶rÃ¼nÃ¼rlÃ¼ÄŸÃ¼">
          <button
            type="button"
            class="ld-vis-option"
            class:active={isPublic}
            role="radio"
            aria-checked={isPublic}
            onclick={() => (isPublic = true)}
          >
            <div class="ld-vis-head">
              <Icon name="globe" size={15} />
              <span>Herkese AÃ§Ä±k</span>
            </div>
            <span class="ld-vis-sub">AÃ§Ä±k Topluluklar / KeÅŸfet listesinde gÃ¶rÃ¼nÃ¼r ve aranabilir.</span>
          </button>

          <button
            type="button"
            class="ld-vis-option"
            class:active={!isPublic}
            role="radio"
            aria-checked={!isPublic}
            onclick={() => (isPublic = false)}
          >
            <div class="ld-vis-head">
              <Icon name="lock" size={15} />
              <span>Sadece Davetle</span>
            </div>
            <span class="ld-vis-sub">AÃ§Ä±k topluluklarda gÃ¶rÃ¼nmez; yalnÄ±zca davet linkiyle katÄ±lÄ±nÄ±r.</span>
          </button>
        </div>
      </div>

      <div class="veil-modal-actions">
        <button class="btn btn-secondary" onclick={() => uiStore.closeModal()}>VazgeÃ§</button>
        <button class="btn btn-primary" onclick={create} disabled={name.trim().length < 2 || creating}>
          {creating ? 'OluÅŸturuluyorâ€¦' : 'OluÅŸtur'}
        </button>
      </div>
    </div>
  {:else}
    <div class="veil-tab-content">
      <h2 class="veil-settings-title">Topluluk Ara veya BaÄŸlantÄ±yla KatÄ±l</h2>
      <p class="veil-create-desc">
        Bir davet baÄŸlantÄ±sÄ± gir veya mevcut aÃ§Ä±k topluluklarÄ± arayarak katÄ±l.
      </p>

      <div class="veil-form-group">
        <label class="veil-form-label" for="join-input">Davet Kodu / Ã–zel Link veya Arama</label>
        <div class="veil-search-join-row">
          <input
            id="join-input"
            class="veil-input"
            bind:value={joinQuery}
            placeholder="Ã¶rn: https://ttmadethat.shop/join/kod veya topluluk adÄ±"
            autocomplete="off"
            oninput={() => searchSpaces()}
            onkeydown={(e) => { if (e.key === 'Enter') joinSpace(joinQuery); }}
          />
          <button
            class="btn btn-primary"
            onclick={() => joinSpace(joinQuery)}
            disabled={!joinQuery.trim() || joining}
          >
            {joining ? 'KatÄ±lÄ±nÄ±yorâ€¦' : 'KatÄ±l'}
          </button>
        </div>
      </div>

      <div class="veil-public-spaces-header">
        <span>KeÅŸfet & AÃ§Ä±k Topluluklar</span>
        {#if searching}
          <div class="veil-spinner veil-spinner-xs"></div>
        {/if}
      </div>

      <div class="veil-public-spaces-list">
        {#each publicSpaces as space (space.id)}
          <div class="veil-public-space-card">
            <div class="veil-space-avatar">
              <Icon name="hash" size={18} />
            </div>
            <div class="veil-space-info">
              <div class="veil-space-title">{space.name}</div>
              <div class="veil-space-meta">
                {#if space.description}
                  <span class="veil-space-desc">{space.description}</span>
                {/if}
                <span class="veil-space-count">{space.memberCount || 1} Ã¼ye</span>
              </div>
            </div>
            <button
              class="btn btn-secondary btn-sm"
              onclick={() => joinSpace(space.id)}
              disabled={joining}
            >
              KatÄ±l
            </button>
          </div>
        {/each}

        {#if publicSpaces.length === 0 && !searching}
          <div class="veil-no-spaces">
            AramanÄ±za uygun aÃ§Ä±k topluluk bulunamadÄ±. Davet kodunu doÄŸrudan yukarÄ±ya yapÄ±ÅŸtÄ±rabilirsiniz.
          </div>
        {/if}
      </div>

      <div class="veil-modal-actions">
        <button class="btn btn-secondary" onclick={() => uiStore.closeModal()}>Kapat</button>
      </div>
    </div>
  {/if}
</div>

<style>
  .veil-create-space {
    width: 100%;
    max-width: 460px;
  }

  .veil-modal-mode-tabs {
    display: flex;
    gap: var(--space-2);
    margin-bottom: var(--space-4);
    background: var(--veil-bg-void);
    padding: 4px;
    border-radius: var(--radius-xl);
    border: 1px solid var(--veil-border-subtle);
  }

  .veil-mode-tab {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    padding: 8px 12px;
    border: none;
    background: transparent;
    border-radius: var(--radius-lg);
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--veil-text-secondary);
    cursor: pointer;
    transition: all 0.15s ease;
  }

  .veil-mode-tab:hover {
    color: var(--veil-text-primary);
  }

  .veil-mode-tab.active {
    background: var(--veil-bg-elevated);
    color: var(--veil-brand);
    box-shadow: var(--shadow-sm);
  }

  .veil-tab-content {
    display: flex;
    flex-direction: column;
  }

  .veil-create-desc {
    color: var(--veil-text-muted);
    font-size: var(--text-sm);
    margin-bottom: var(--space-4);
    line-height: var(--leading-relaxed);
  }

  .veil-search-join-row {
    display: flex;
    gap: var(--space-2);
  }

  .veil-search-join-row .veil-input {
    flex: 1;
  }

  .veil-public-spaces-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--veil-text-muted);
    margin: var(--space-3) 0 var(--space-2);
  }

  .veil-public-spaces-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    max-height: 200px;
    overflow-y: auto;
    margin-bottom: var(--space-4);
  }

  .veil-public-space-card {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);
    background: var(--veil-bg-surface);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-lg);
    transition: border-color 0.15s ease;
  }

  .veil-public-space-card:hover {
    border-color: var(--veil-border);
  }

  .veil-space-avatar {
    width: 36px;
    height: 36px;
    border-radius: var(--radius-full);
    background: var(--veil-bg-elevated);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--veil-brand);
    flex-shrink: 0;
  }

  .veil-space-info {
    flex: 1;
    min-width: 0;
  }

  .veil-space-title {
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--veil-text-primary);
  }

  .veil-space-meta {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-xs);
    color: var(--veil-text-muted);
  }

  .veil-space-desc {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 160px;
  }

  .veil-no-spaces {
    font-size: var(--text-xs);
    color: var(--veil-text-muted);
    font-style: italic;
    padding: var(--space-3);
    text-align: center;
    background: var(--veil-bg-void);
    border-radius: var(--radius-lg);
  }

  .veil-modal-actions {
    display: flex;
    gap: var(--space-2);
    justify-content: flex-end;
    margin-top: var(--space-2);
  }

  .ld-vis-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .ld-vis-option {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 5px;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--veil-bg-surface, #14181f);
    border: 1px solid var(--veil-border, #222732);
    color: var(--veil-text-secondary, #9ca3af);
    text-align: left;
    cursor: pointer;
    transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
  }

  .ld-vis-option:hover {
    border-color: #363f4f;
    color: var(--veil-text-primary, #f3f4f6);
  }

  .ld-vis-option.active {
    background: #1a1f28;
    border-color: var(--veil-brand, #10b981);
    color: var(--veil-text-primary, #f3f4f6);
  }

  .ld-vis-head {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 13px;
    font-weight: 600;
  }

  .ld-vis-option.active .ld-vis-head {
    color: var(--veil-brand, #10b981);
  }

  .ld-vis-sub {
    font-size: 11px;
    line-height: 1.4;
    color: var(--veil-text-muted, #6b7280);
  }

  .veil-alert-error {
    background: hsl(0 72% 62% / 0.1);
    border: 1px solid hsl(0 72% 62% / 0.3);
    border-radius: var(--radius-lg);
    padding: var(--space-3) var(--space-4);
    color: var(--veil-danger);
    font-size: var(--text-sm);
    margin-bottom: var(--space-4);
  }
</style>
