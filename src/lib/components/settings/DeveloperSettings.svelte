<script lang="ts">
  /**
   * DeveloperSettings — Discord Developer Portal tarzı bot paneli:
   * bot oluştur, token yönet, .env kopyala, sunucuya ekle, sil.
   */
  import { onMount } from 'svelte';
  import Icon from '../ui/Icon.svelte';
  import Avatar from '../ui/Avatar.svelte';
  import Toggle from '../ui/Toggle.svelte';
  import GifPicker from '../chat/GifPicker.svelte';
  import type { GiphyGif } from '$lib/utils/giphy';
  import { uiStore } from '$lib/stores/ui';
  import { spaceStore } from '$lib/stores/spaces';
  import { permissionsStore } from '$lib/stores/permissions';
  import { toastStore } from '$lib/stores/notifications';
  import { copyText } from '$lib/utils/clipboard';
  import { isDevMode, setDevMode } from '$lib/utils/devMode';
  import {
    ALL_BOT_PERMISSIONS,
    BOT_PERMISSIONS,
    BotApiError,
    botErrorMessage,
    createBot,
    deleteBot,
    inviteBot,
    listMyBots,
    resetBotToken,
    type MyBot,
  } from '$lib/bots/api';

  /** Same base URL the Tauri bridge uses for every bot-api call. */
  const API_URL = 'https://api.80-253-246-50.sslip.io/functions/v1/bot-api';
  const TOKEN_PLACEHOLDER = '<BOT_TOKEN>';
  const MASKED_TOKEN = '••••••••••••';

  let devMode = $state(true);

  let bots = $state<MyBot[]>([]);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let selectedId = $state<string | null>(null);
  const selected = $derived(bots.find((bot) => bot.id === selectedId) ?? null);

  /** Session-only avatar previews: bot-api stores no avatar column. */
  let botAvatars = $state<Record<string, string>>({});

  // ── Yeni bot ─────────────────────────────────────────────────────────────
  let createOpen = $state(false);
  let nameDraft = $state('');
  let descDraft = $state('');
  let avatarPreview = $state<string | null>(null);
  let gifOpen = $state(false);
  let creating = $state(false);
  let createError = $state<string | null>(null);

  // ── Token & .env ─────────────────────────────────────────────────────────
  let freshToken = $state<string | null>(null);
  let tokenVisible = $state(false);
  let tokenCopied = $state(false);
  let envCopied = $state(false);
  let copiedId = $state<string | null>(null);
  let busy = $state(false);

  // ── Sunucuya ekleme ──────────────────────────────────────────────────────
  let inviteSpaceId = $state('');
  let inviteMask = $state(0);
  let inviteBusy = $state(false);

  const spaces = $derived($spaceStore);
  const perms = $derived($permissionsStore);

  /** Owner of the space, or manage_space on the one being viewed. */
  const adminSpaces = $derived(
    spaces.spaces.filter(
      (space) => space.isOwner || (space.id === $uiStore.activeSpaceId && perms.has('manage_space')),
    ),
  );

  const inviteTotal = $derived(inviteMask & ALL_BOT_PERMISSIONS);

  const envBlock = $derived(
    [
      `LD_BOT_API_URL=${API_URL}`,
      `LD_BOT_TOKEN=${freshToken ?? TOKEN_PLACEHOLDER}`,
      `LD_BOT_ID=${selected?.id ?? '<BOT_ID>'}`,
    ].join('\n'),
  );

  onMount(() => {
    devMode = isDevMode();
    if (devMode) void loadBots();
  });

  async function loadBots() {
    loading = true;
    error = null;
    try {
      bots = await listMyBots();
      if (selectedId && !bots.some((bot) => bot.id === selectedId)) selectedId = null;
    } catch (err) {
      bots = [];
      // An unreachable IPC bridge is the one case worth naming explicitly.
      error = err instanceof BotApiError ? botErrorMessage(err) : 'Bot servisi kullanılamıyor.';
    } finally {
      loading = false;
    }
  }

  function applyDevMode(enabled: boolean) {
    devMode = enabled;
    setDevMode(enabled);
    if (enabled && bots.length === 0 && !loading) void loadBots();
  }

  function selectBot(bot: MyBot) {
    selectedId = bot.id;
    freshToken = null;
    tokenVisible = false;
    tokenCopied = false;
    envCopied = false;
    copiedId = null;
    inviteMask = 0;
  }

  function openCreate() {
    createOpen = true;
    createError = null;
    nameDraft = '';
    descDraft = '';
    avatarPreview = null;
    gifOpen = false;
  }

  function closeCreate() {
    if (creating) return;
    createOpen = false;
    gifOpen = false;
  }

  function onAvatarFile(event: Event) {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      createError = 'Yalnızca görsel dosyaları seçilebilir.';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      avatarPreview = typeof reader.result === 'string' ? reader.result : null;
      createError = null;
    };
    reader.onerror = () => (createError = 'Görsel okunamadı.');
    reader.readAsDataURL(file);
  }

  function onGifSelected(gif: GiphyGif) {
    avatarPreview = gif.fixedWidthUrl ?? gif.originalUrl ?? gif.previewUrl;
    gifOpen = false;
  }

  async function submitCreate() {
    const name = nameDraft.trim();
    if (creating) return;
    if (name.length < 2) {
      createError = 'Bot adı en az 2 karakter olmalı.';
      return;
    }
    creating = true;
    createError = null;
    try {
      const created = await createBot({ name, description: descDraft });
      bots = [created.bot, ...bots.filter((bot) => bot.id !== created.bot.id)];
      if (avatarPreview) botAvatars = { ...botAvatars, [created.bot.id]: avatarPreview };
      selectBot(created.bot);
      freshToken = created.token || null;
      createOpen = false;
      gifOpen = false;
      toastStore.success('Bot oluşturuldu — token yalnızca bir kez gösterilir.');
    } catch (err) {
      createError = botErrorMessage(err);
    } finally {
      creating = false;
    }
  }

  async function copyId(id: string) {
    if (!id) return;
    if (!(await copyText(id))) {
      toastStore.error('Kopyalanamadı.');
      return;
    }
    copiedId = id;
    setTimeout(() => {
      if (copiedId === id) copiedId = null;
    }, 1600);
    toastStore.success('Bot ID kopyalandı.');
  }

  async function copyToken() {
    if (!freshToken) return;
    if (!(await copyText(freshToken))) {
      toastStore.error('Kopyalanamadı.');
      return;
    }
    tokenCopied = true;
    setTimeout(() => (tokenCopied = false), 1600);
    toastStore.success('Token kopyalandı.');
  }

  async function copyEnv() {
    if (!(await copyText(envBlock))) {
      toastStore.error('Kopyalanamadı.');
      return;
    }
    envCopied = true;
    setTimeout(() => (envCopied = false), 1600);
    toastStore.success('.env kopyalandı.');
  }

  async function resetToken() {
    if (!selected || busy) return;
    const ok = await uiStore.confirm(
      'Token yenilenince botun eski tokenı hemen geçersiz olur. Devam et?',
      { title: 'Token Yenile', confirmLabel: 'Yenile', danger: true },
    );
    if (!ok) return;
    busy = true;
    try {
      const result = await resetBotToken(selected.id);
      freshToken = result.token || null;
      tokenVisible = false;
      tokenCopied = false;
      envCopied = false;
      toastStore.success('Yeni token oluşturuldu.');
    } catch (err) {
      toastStore.error(botErrorMessage(err));
    } finally {
      busy = false;
    }
  }

  async function inviteSelectedBot() {
    if (!selected || !inviteSpaceId || inviteBusy) return;
    inviteBusy = true;
    try {
      await inviteBot(inviteSpaceId, selected.id, inviteTotal, {
        name: selected.displayName || selected.username,
        description: selected.description,
      });
      const serverName = adminSpaces.find((space) => space.id === inviteSpaceId)?.name ?? 'Sunucu';
      toastStore.success(`Bot "${serverName}" sunucusuna eklendi.`);
    } catch (err) {
      toastStore.error(botErrorMessage(err));
    } finally {
      inviteBusy = false;
    }
  }

  async function removeSelectedBot() {
    if (!selected || busy) return;
    const name = selected.displayName || selected.username || 'Bot';
    const ok = await uiStore.confirm(
      `"${name}" botu, tokenları ve komutları kalıcı olarak silinecek. Emin misin?`,
      { title: 'Botu Sil', confirmLabel: 'Sil', danger: true },
    );
    if (!ok) return;
    const botId = selected.id;
    busy = true;
    try {
      await deleteBot(botId);
      bots = bots.filter((bot) => bot.id !== botId);
      if (selectedId === botId) selectedId = null;
      freshToken = null;
      const avatars = { ...botAvatars };
      delete avatars[botId];
      botAvatars = avatars;
      toastStore.success('Bot silindi.');
    } catch (err) {
      toastStore.error(botErrorMessage(err));
    } finally {
      busy = false;
    }
  }

  function toggleBit(mask: number, bit: number): number {
    return (mask ^ bit) >>> 0;
  }

  function formatDate(iso: string | null): string {
    if (!iso) return '—';
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('tr-TR');
  }

  function formatLastSeen(iso: string | null | undefined): string {
    if (!iso) return 'hiç bağlanmadı';
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? 'hiç bağlanmadı' : `son görülme ${date.toLocaleString('tr-TR')}`;
  }
</script>

<div class="ds-pane">
  <div class="ds-master" class:enabled={devMode}>
    <div class="ds-master-left">
      <div class="ds-master-icon" class:enabled={devMode}>
        <Icon name="terminal" size={20} />
      </div>
      <div>
        <div class="ds-master-title">Geliştirici Modu</div>
        <div class="ds-master-sub">
          Bot panelini ve sağ tık menülerindeki "ID kopyala" seçeneklerini açar.
        </div>
      </div>
    </div>
    <Toggle checked={devMode} onChange={applyDevMode} label="Geliştirici Modu" />
  </div>

  {#if !devMode}
    <p class="ds-hint">Geliştirici modu kapalı — açtığında bot yönetimi yeniden görünür.</p>
  {:else}
    <div class="ds-section">
      <div class="ds-section-head">
        <span class="ds-section-title">Botlarım</span>
        <button type="button" class="ds-create-btn" onclick={openCreate}>
          <Icon name="plus" size={14} />
          <span>Yeni Bot Oluştur</span>
        </button>
      </div>

      {#if loading && bots.length === 0}
        <div class="ds-status">
          <span class="veil-spinner veil-spinner-sm" aria-hidden="true"></span>
          Botlar yükleniyor…
        </div>
      {:else if error}
        <p class="ds-error" role="alert">{error}</p>
        <button type="button" class="btn btn-secondary btn-sm" onclick={() => void loadBots()}>
          <Icon name="refresh-cw" size={13} />
          <span>Tekrar dene</span>
        </button>
      {:else if bots.length === 0}
        <p class="ds-hint">Henüz botun yok. "Yeni Bot Oluştur" ile ilk botunu oluştur.</p>
      {:else}
        <div class="ds-bot-grid">
          {#each bots as bot (bot.id)}
            <button
              type="button"
              class="ds-bot-card"
              class:selected={selectedId === bot.id}
              onclick={() => selectBot(bot)}
            >
              <Avatar
                name={bot.displayName || bot.username || 'Bot'}
                size="sm"
                src={botAvatars[bot.id] ?? null}
              />
              <span class="ds-bot-card-info">
                <span class="ds-bot-card-name">
                  {bot.displayName || bot.username || 'Bot'}
                  <span class="ds-bot-badge">BOT</span>
                </span>
                <span class="ds-bot-card-meta">
                  {formatDate(bot.createdAt)} · {formatLastSeen(bot.lastUsedAt)}
                </span>
              </span>
            </button>
          {/each}
        </div>
      {/if}
    </div>

    {#if selected}
      <div class="ds-section ds-detail">
        <div class="ds-detail-head">
          <Avatar
            name={selected.displayName || selected.username || 'Bot'}
            size="lg"
            src={botAvatars[selected.id] ?? null}
          />
          <div class="ds-detail-title">
            <div class="ds-detail-name">
              {selected.displayName || selected.username || 'Bot'}
              <span class="ds-bot-badge">BOT</span>
            </div>
            <p>{selected.description || 'Açıklama yok.'}</p>
          </div>
        </div>

        <div class="ds-field">
          <span class="ds-field-label">Bot ID</span>
          <div class="ds-field-row">
            <code class="ds-code">{selected.id}</code>
            <button type="button" class="btn btn-secondary btn-sm" onclick={() => void copyId(selected.id)}>
              {copiedId === selected.id ? 'Kopyalandı ✓' : 'Kopyala'}
            </button>
          </div>
        </div>

        <div class="ds-field">
          <span class="ds-field-label">Bot Token</span>
          {#if freshToken}
            <div class="ds-token-box">
              <div class="ds-token-warn">
                <Icon name="shield" size={13} />
                Bu token bir daha gösterilmeyecek — şimdi kopyala.
              </div>
              <div class="ds-field-row">
                <code class="ds-code ds-token">{tokenVisible ? freshToken : MASKED_TOKEN}</code>
                <button type="button" class="btn btn-secondary btn-sm" onclick={() => (tokenVisible = !tokenVisible)}>
                  {tokenVisible ? 'Gizle' : 'Göster'}
                </button>
                <button type="button" class="btn btn-secondary btn-sm" onclick={() => void copyToken()}>
                  {tokenCopied ? 'Kopyalandı ✓' : 'Kopyala'}
                </button>
              </div>
              <div>
                <button type="button" class="btn btn-ghost btn-sm" onclick={() => void resetToken()} disabled={busy}>
                  <Icon name="refresh-cw" size={13} />
                  <span>Token Yenile</span>
                </button>
              </div>
            </div>
          {:else}
            <div class="ds-field-row">
              <code class="ds-code ds-token">{MASKED_TOKEN}</code>
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                onclick={() => void resetToken()}
                disabled={busy}
              >
                <Icon name="refresh-cw" size={13} />
                <span>{busy ? 'Yenileniyor…' : 'Token Yenile'}</span>
              </button>
            </div>
          {/if}
        </div>

        <div class="ds-field">
          <div class="ds-field-row ds-field-row-between">
            <span class="ds-field-label">Hazır .env</span>
            <button type="button" class="btn btn-secondary btn-sm" onclick={() => void copyEnv()}>
              <Icon name="copy" size={13} />
              <span>{envCopied ? 'Kopyalandı ✓' : '.env Kopyala'}</span>
            </button>
          </div>
          <pre class="ds-env">{envBlock}</pre>
          {#if !freshToken}
            <p class="ds-hint">
              Token yalnızca oluşturma/yenileme anında görünür — elindeki tokenı yerleştir veya "Token Yenile".
            </p>
          {/if}
        </div>

        <div class="ds-field">
          <span class="ds-field-label">Sunucuya Ekle</span>
          {#if adminSpaces.length === 0}
            <p class="ds-hint">Bot ekleyebileceğin bir sunucu yok — sahip veya yönetici olman gerekir.</p>
          {:else}
            <div class="ds-field-row">
              <select class="veil-input ds-select" bind:value={inviteSpaceId} aria-label="Sunucu seç">
                <option value="">Sunucu seç…</option>
                {#each adminSpaces as space (space.id)}
                  <option value={space.id}>{space.name}{space.isOwner ? ' (sahip)' : ''}</option>
                {/each}
              </select>
              <button
                type="button"
                class="btn btn-primary btn-sm"
                onclick={() => void inviteSelectedBot()}
                disabled={!inviteSpaceId || inviteBusy}
              >{inviteBusy ? 'Ekleniyor…' : 'Seçili Sunucuya Ekle'}</button>
              <button type="button" class="btn btn-secondary btn-sm" onclick={() => void copyId(selected.id)}>
                Bot ID / Davet Kodu Kopyala
              </button>
            </div>

            <div class="ds-perm-grid">
              {#each BOT_PERMISSIONS as permission (permission.key)}
                <label class="ds-perm">
                  <input
                    type="checkbox"
                    checked={(inviteMask & permission.bit) !== 0}
                    onchange={() => (inviteMask = toggleBit(inviteMask, permission.bit))}
                  />
                  <span>{permission.label}</span>
                  <span class="ds-perm-bit">{permission.bit}</span>
                </label>
              {/each}
            </div>
            <div class="ds-mask-total">
              <span>Bitmask toplamı</span>
              <code class="ds-code">{inviteTotal}</code>
            </div>
          {/if}
        </div>

        <div class="ds-danger-row">
          <div>
            <div class="ds-field-label">Botu Sil</div>
            <p class="ds-hint">Bot, tokenları, komutları ve sunucu kurulumları kalıcı olarak silinir.</p>
          </div>
          <button type="button" class="btn btn-danger btn-sm" onclick={() => void removeSelectedBot()} disabled={busy}>
            <Icon name="trash" size={13} />
            <span>Botu Sil</span>
          </button>
        </div>
      </div>
    {/if}
  {/if}
</div>

{#if createOpen}
  <div
    class="ds-overlay"
    role="presentation"
    onclick={(e) => {
      if (e.target === e.currentTarget) closeCreate();
    }}
  >
    <div class="ds-modal" role="dialog" aria-modal="true" aria-label="Yeni bot oluştur">
      <div class="ds-modal-head">
        <span>Yeni Bot Oluştur</span>
        <button type="button" class="btn-icon" aria-label="Kapat" onclick={closeCreate}>
          <Icon name="x" size={14} />
        </button>
      </div>

      <label class="ds-label" for="ds-bot-name">Bot Adı</label>
      <input
        id="ds-bot-name"
        class="veil-input"
        bind:value={nameDraft}
        maxlength={32}
        placeholder="Örn. GuardBot"
        autocomplete="off"
      />

      <label class="ds-label" for="ds-bot-desc">Açıklama</label>
      <textarea
        id="ds-bot-desc"
        class="veil-input ds-textarea"
        bind:value={descDraft}
        maxlength={512}
        rows={3}
        placeholder="Bot ne yapıyor? (isteğe bağlı)"
      ></textarea>

      <label class="ds-label" for="ds-bot-avatar">Avatar (isteğe bağlı)</label>
      <div class="ds-avatar-row">
        <Avatar name={nameDraft || 'Bot'} size="md" src={avatarPreview} />
        <label class="btn btn-secondary btn-sm ds-file-btn">
          <Icon name="upload" size={13} />
          <span>Dosya Seç</span>
          <input id="ds-bot-avatar" type="file" accept="image/*" onchange={onAvatarFile} />
        </label>
        <button type="button" class="btn btn-secondary btn-sm" onclick={() => (gifOpen = !gifOpen)}>
          <Icon name="film" size={13} />
          <span>GIF Seç</span>
        </button>
        {#if gifOpen}
          <GifPicker quality="avatar" onSelect={onGifSelected} onClose={() => (gifOpen = false)} />
        {/if}
      </div>
      <p class="ds-hint">Avatar bu oturumdaki önizleme içindir — bot-api avatar alanı saklamaz.</p>

      {#if createError}
        <p class="ds-error" role="alert">{createError}</p>
      {/if}

      <div class="ds-modal-actions">
        <button type="button" class="btn btn-ghost btn-sm" onclick={closeCreate} disabled={creating}>Vazgeç</button>
        <button
          type="button"
          class="ds-create-btn"
          onclick={() => void submitCreate()}
          disabled={creating || nameDraft.trim().length < 2}
        >{creating ? 'Oluşturuluyor…' : 'Oluştur'}</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .ds-pane {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    padding-bottom: var(--space-4);
  }

  /* ── Master toggle ─────────────────────────────────────────────────── */
  .ds-master {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    padding: var(--space-4) var(--space-5);
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-xl);
    transition: border-color var(--t-fast), background var(--t-fast);
  }
  .ds-master.enabled {
    border-color: #10b981;
    background: color-mix(in srgb, #10b981 5%, var(--veil-bg-elevated));
  }
  .ds-master-left {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-width: 0;
  }
  .ds-master-icon {
    width: 36px;
    height: 36px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-lg);
    background: var(--veil-bg-surface);
    color: var(--veil-text-muted);
    flex-shrink: 0;
  }
  .ds-master-icon.enabled {
    background: color-mix(in srgb, #10b981 15%, transparent);
    color: #10b981;
  }
  .ds-master-title {
    font-size: var(--text-sm);
    font-weight: 700;
    color: var(--veil-text-primary);
  }
  .ds-master-sub {
    font-size: 11.5px;
    color: var(--veil-text-muted);
    line-height: 1.45;
  }

  /* ── Sections ──────────────────────────────────────────────────────── */
  .ds-section {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .ds-section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
  }
  .ds-section-title {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--veil-text-muted);
  }

  .ds-create-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 14px;
    background: #10b981;
    color: #0e1116;
    font-weight: 600;
    font-size: var(--text-sm);
    font-family: var(--font-sans);
    border: none;
    border-radius: var(--radius-lg);
    cursor: pointer;
    transition: opacity var(--t-fast), transform var(--t-fast);
  }
  .ds-create-btn:hover:not(:disabled) {
    opacity: 0.92;
  }
  .ds-create-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .ds-status {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12.5px;
    color: var(--veil-text-muted);
  }
  .ds-hint {
    margin: 0;
    font-size: 11.5px;
    color: var(--veil-text-muted);
    line-height: 1.5;
  }
  .ds-error {
    margin: 0;
    font-size: 12px;
    color: var(--veil-danger, #f87171);
  }

  /* ── Bot cards ─────────────────────────────────────────────────────── */
  .ds-bot-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
    gap: var(--space-2);
  }
  .ds-bot-card {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-3);
    background: #14181f;
    border: 1px solid #252b36;
    border-radius: 10px;
    cursor: pointer;
    text-align: left;
    transition: border-color var(--t-fast), background var(--t-fast);
  }
  .ds-bot-card:hover {
    border-color: #3a4150;
  }
  .ds-bot-card.selected {
    border-color: #10b981;
    background: color-mix(in srgb, #10b981 7%, #14181f);
  }
  .ds-bot-card-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .ds-bot-card-name {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13.5px;
    font-weight: 600;
    color: var(--veil-text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ds-bot-card-meta {
    font-size: 11px;
    color: var(--veil-text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ds-bot-badge {
    background: rgba(16, 185, 129, 0.15);
    color: #10b981;
    font-size: 9.5px;
    font-weight: 700;
    padding: 1px 5px;
    border-radius: 4px;
    letter-spacing: 0.04em;
    flex-shrink: 0;
  }

  /* ── Detail ────────────────────────────────────────────────────────── */
  .ds-detail {
    padding: var(--space-4);
    background: #14181f;
    border: 1px solid #1e2430;
    border-radius: 12px;
  }
  .ds-detail-head {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding-bottom: var(--space-3);
    border-bottom: 1px solid #252b36;
  }
  .ds-detail-title {
    min-width: 0;
  }
  .ds-detail-name {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 15px;
    font-weight: 700;
    color: var(--veil-text-primary);
  }
  .ds-detail-title p {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--veil-text-muted);
  }

  .ds-field {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding-top: var(--space-3);
  }
  .ds-field-label {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--veil-text-muted);
  }
  .ds-field-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
  }
  .ds-field-row-between {
    justify-content: space-between;
  }
  .ds-code {
    flex: 1;
    min-width: 180px;
    padding: 7px 10px;
    background: #0b0d11;
    border: 1px solid #1e2430;
    border-radius: 8px;
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: #d1d5db;
    word-break: break-all;
  }
  .ds-token {
    letter-spacing: 0.08em;
  }
  .ds-token-box {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    background: #0b0d11;
    border: 1px solid #10b981;
    border-radius: 10px;
  }
  .ds-token-warn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    font-weight: 600;
    color: #10b981;
  }
  .ds-env {
    margin: 0;
    padding: var(--space-3);
    background: #0b0d11;
    border: 1px solid #1e2430;
    border-radius: 8px;
    font-family: var(--font-mono);
    font-size: 11.5px;
    line-height: 1.7;
    color: #a7f3d0;
    overflow-x: auto;
    white-space: pre;
  }
  .ds-select {
    flex: 1;
    min-width: 180px;
    max-width: 320px;
  }

  .ds-perm-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px 12px;
    padding-top: var(--space-2);
  }
  .ds-perm {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12.5px;
    color: var(--veil-text-secondary);
    cursor: pointer;
  }
  .ds-perm input {
    accent-color: #10b981;
  }
  .ds-perm-bit {
    margin-left: auto;
    font-family: var(--font-mono);
    font-size: 10.5px;
    color: var(--veil-text-disabled);
  }
  .ds-mask-total {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding-top: var(--space-2);
    font-size: 12px;
    color: var(--veil-text-muted);
  }
  .ds-mask-total .ds-code {
    flex: 0 0 auto;
    min-width: 60px;
    text-align: right;
  }

  .ds-danger-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    margin-top: var(--space-4);
    padding-top: var(--space-3);
    border-top: 1px solid #252b36;
  }

  /* ── Create modal ──────────────────────────────────────────────────── */
  .ds-overlay {
    position: fixed;
    inset: 0;
    z-index: 400;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--space-4);
    background: rgba(5, 7, 10, 0.72);
    backdrop-filter: blur(6px);
  }
  .ds-modal {
    width: min(460px, 100%);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-4);
    background: #14181f;
    border: 1px solid #252b36;
    border-radius: 14px;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
  }
  .ds-modal-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: var(--text-base);
    font-weight: 700;
    color: var(--veil-text-primary);
    margin-bottom: var(--space-2);
  }
  .ds-label {
    margin-top: var(--space-2);
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--veil-text-muted);
  }
  .ds-textarea {
    resize: vertical;
    min-height: 64px;
    font-family: var(--font-sans);
  }
  .ds-avatar-row {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
  }
  .ds-file-btn {
    position: relative;
    overflow: hidden;
  }
  .ds-file-btn input {
    position: absolute;
    inset: 0;
    opacity: 0;
    cursor: pointer;
  }
  .ds-modal-actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-2);
    margin-top: var(--space-3);
  }
</style>
