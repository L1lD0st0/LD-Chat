<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Icon from '../ui/Icon.svelte';
  import { toastStore } from '$lib/stores/notifications';
  import { mediaStore } from '$lib/stores/media';
  import {
    addCustomSound,
    initSoundboard,
    playExternal,
    removeCustomSound,
    setSoundboardVolume,
    soundboardState,
    soundboardFavorites,
    soundboardStats,
    stopExternalPreview,
    toggleSoundboardFavorite,
    triggerCustom,
    type ExternalSound,
  } from '$lib/stores/soundboard';
  import { fetchBest, fetchTrending, searchSounds, type MyInstantsSound } from '$lib/utils/myinstants';

  interface Props {
    open: boolean;
    onclose?: () => void;
    align?: 'start' | 'center' | 'end';
  }
  let { open, onclose, align = 'start' }: Props = $props();

  type Tab = 'top' | 'favorites' | 'trending' | 'custom';
  const board = $derived($soundboardState);
  const stats = $derived($soundboardStats);
  const favorites = $derived($soundboardFavorites);
  const inCall = $derived($mediaStore.isInCall);

  let tab = $state<Tab>('top');
  let query = $state('');
  let searching = $state(false);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let trending: MyInstantsSound[] = $state([]);
  let best: MyInstantsSound[] = $state([]);
  let results: MyInstantsSound[] = $state([]);
  let fileInput = $state<HTMLInputElement | null>(null);
  let adding = $state(false);
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let activeId = $state<string | null>(null);

  onMount(() => {
    initSoundboard();
    void loadTab('top');
    void loadTab('trending');
  });
  onDestroy(() => { if (searchTimer) clearTimeout(searchTimer); });

  async function loadTab(next: Tab) {
    if (next === 'top' && best.length === 0) {
      loading = true;
      try { best = await fetchBest(); } catch (e) { error = String(e); } finally { loading = false; }
    }
    if (next === 'trending' && trending.length === 0) {
      loading = true;
      try { trending = await fetchTrending(); } catch (e) { error = String(e); } finally { loading = false; }
    }
  }

  function selectTab(next: Tab) {
    tab = next;
    if (next === 'top' || next === 'trending') void loadTab(next);
  }

  function onSearchInput(value: string) {
    query = value;
    if (searchTimer) clearTimeout(searchTimer);
    if (!value.trim()) { results = []; searching = false; return; }
    searching = true;
    searchTimer = setTimeout(async () => {
      try { results = await searchSounds(value.trim()); error = null; } catch (e) { error = String(e); } finally { searching = false; }
    }, 300);
  }

  function play(sound: ExternalSound) {
    if (!inCall) { toastStore.warning('Ses tahtası için önce sesli kanala katıl.'); return; }
    activeId = sound.id;
    void playExternal(sound);
  }

  function isFavorite(id: string): boolean {
    return favorites.some((f) => f.id === id);
  }

  function toggleFavorite(sound: ExternalSound) {
    toggleSoundboardFavorite(sound.id, sound.name, sound.url);
  }

  function openFilePicker() { fileInput?.click(); }

  async function onFilePicked(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    adding = true;
    try {
      const result = await addCustomSound(file);
      if (result.ok) toastStore.success(`"${result.sound.name}" eklendi.`);
      else toastStore.error(result.error);
    } finally { adding = false; }
  }

  function topList(): ExternalSound[] {
    const merged = new Map<string, ExternalSound>();
    for (const item of [...best, ...trending]) merged.set(item.id, item);
    return [...merged.values()].sort((a, b) => (stats[b.id]?.count ?? 0) - (stats[a.id]?.count ?? 0));
  }

  const activeList = $derived(
    query.trim()
      ? results
      : tab === 'top'
        ? topList()
        : tab === 'trending'
          ? trending
          : tab === 'favorites'
            ? favorites
            : []
  );
</script>

{#if open}
  <div
    class="sb2"
    class:center={align === 'center'}
    class:end={align === 'end'}
    role="dialog"
    aria-label="Ses Tahtası"
    tabindex="-1"
    data-popover-root
    onmousedown={(e) => e.stopPropagation()}
  >
    <div class="sb2-head">
      <span class="sb2-title"><Icon name="music" size={15} /> SES TAHTASI</span>
      <div class="sb2-head-actions">
        <button type="button" class="sb2-ghost" title="Çalan sesi durdur" onclick={() => stopExternalPreview()}>
          <Icon name="square" size={13} /> Durdur
        </button>
        <button type="button" class="sb2-icon" title="Kapat" aria-label="Kapat" onclick={onclose}>
          <Icon name="x" size={14} />
        </button>
      </div>
    </div>

    <div class="sb2-search">
      <Icon name="search" size={14} />
      <input
        type="search"
        placeholder="Ses ara…"
        value={query}
        oninput={(e) => onSearchInput((e.currentTarget as HTMLInputElement).value)}
      />
      {#if searching}<span class="sb2-spin"></span>{/if}
    </div>

    {#if !query.trim()}
      <div class="sb2-tabs" role="tablist">
        <button class="sb2-tab" class:active={tab === 'top'} onclick={() => selectTab('top')}>En Çok Kullanılanlar</button>
        <button class="sb2-tab" class:active={tab === 'favorites'} onclick={() => selectTab('favorites')}>Favorilerim</button>
        <button class="sb2-tab" class:active={tab === 'trending'} onclick={() => selectTab('trending')}>Trendler</button>
        <button class="sb2-tab" class:active={tab === 'custom'} onclick={() => selectTab('custom')}>Özel Sesler</button>
      </div>
    {/if}

    <div class="sb2-body">
      {#if error}
        <div class="sb2-empty">{error}</div>
      {:else if loading || searching}
        <div class="sb2-empty">Yükleniyor…</div>
      {:else if tab === 'custom' && !query.trim()}
        <button type="button" class="sb2-add" onclick={openFilePicker} disabled={adding}>
          <Icon name="plus" size={14} /> {adding ? 'Ekleniyor…' : 'Özel Ses Ekle (.mp3 / .wav)'}
        </button>
        <div class="sb2-grid">
          {#each board.custom as sound (sound.id)}
            <div class="sb2-card">
              <button class="sb2-card-main" onclick={() => { if (!inCall) return; activeId = sound.id; void triggerCustom(sound.id); }} title={sound.name}>
                <span class="sb2-name">{sound.name}</span>
                <span class="sb2-count">▶ {stats[sound.id]?.count ?? 0}</span>
              </button>
              <button class="sb2-star" class:on={stats[sound.id]?.favorite} title="Favori" onclick={() => toggleSoundboardFavorite(sound.id)}>★</button>
              <button class="sb2-del" title="Kaldır" onclick={() => removeCustomSound(sound.id)}><Icon name="x" size={11} /></button>
            </div>
          {/each}
        </div>
        {#if board.custom.length === 0}<div class="sb2-empty">Henüz özel ses eklenmedi.</div>{/if}
      {:else if activeList.length === 0}
        <div class="sb2-empty">
          {tab === 'favorites' && !query.trim() ? 'Henüz favori ses yok.' : 'Sonuç bulunamadı.'}
        </div>
      {:else}
        <div class="sb2-grid">
          {#each activeList as sound (sound.id)}
            <div class="sb2-card" class:active={activeId === sound.id}>
              <button class="sb2-card-main" onclick={() => play(sound)} title={sound.name}>
                <span class="sb2-name">{sound.name}</span>
                <span class="sb2-count">▶ {stats[sound.id]?.count ?? 0}</span>
              </button>
              <button
                class="sb2-star"
                class:on={isFavorite(sound.id)}
                title="Favori"
                onclick={() => toggleFavorite(sound)}
              >★</button>
            </div>
          {/each}
        </div>
      {/if}
    </div>

    <div class="sb2-footer">
      <Icon name={board.volume === 0 ? 'volume-x' : 'volume'} size={14} />
      <input type="range" min="0" max="100" value={Math.round(board.volume * 100)}
        aria-label="Ses seviyesi"
        oninput={(e) => setSoundboardVolume(Number((e.currentTarget as HTMLInputElement).value) / 100)} />
      <b>%{Math.round(board.volume * 100)}</b>
      <span class="sb2-powered">MyInstants</span>
    </div>
    <input bind:this={fileInput} type="file" accept=".mp3,.wav,audio/mpeg,audio/wav" hidden onchange={onFilePicked} />
    <div class="sb2-powered">MyInstants • LD Chat</div>
  </div>
{/if}

<style>
  .sb2 {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 0;
    width: min(460px, calc(100vw - 24px));
    max-height: min(560px, calc(100vh - 140px));
    display: flex;
    flex-direction: column;
    background: #14181f;
    border: 1px solid #252b36;
    border-radius: 14px;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
    z-index: 9999;
    overflow: hidden;
    color: #d1d5db;
  }
  .sb2.center { left: 0; transform: none; }
  .sb2.end { left: 0; right: auto; }
  .sb2-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: 12px 14px 8px; gap: 8px;
  }
  .sb2-title { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; letter-spacing: .06em; color: #e5e7eb; }
  .sb2-head-actions { display: flex; align-items: center; gap: 4px; }
  .sb2-ghost, .sb2-icon {
    display: inline-flex; align-items: center; gap: 4px;
    height: 26px; padding: 0 8px; border-radius: 6px;
    border: 1px solid #252b36; background: transparent; color: #9ca3af;
    font-size: 11px; cursor: pointer;
  }
  .sb2-ghost:hover, .sb2-icon:hover { color: #fff; border-color: #10b981; }
  .sb2-icon { width: 26px; padding: 0; justify-content: center; }
  .sb2-search {
    display: flex; align-items: center; gap: 8px; margin: 0 14px 8px;
    padding: 0 10px; height: 34px; border-radius: 8px;
    background: #0e1116; border: 1px solid #1e2430; color: #6b7280;
  }
  .sb2-search input { flex: 1; background: transparent; border: 0; outline: 0; color: #e5e7eb; font-size: 13px; }
  .sb2-spin { width: 12px; height: 12px; border: 2px solid #2f3745; border-top-color: #10b981; border-radius: 50%; animation: spin .8s linear infinite; }
  .sb2-tabs { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 2px; padding: 0 10px; }
  .sb2-tab {
    height: 30px; border: 0; background: transparent; color: #9ca3af;
    font-size: 9.5px; font-weight: 600; border-radius: 6px 6px 0 0; cursor: pointer;
    padding: 0 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .sb2-tab.active { color: #10b981; background: rgba(16,185,129,.08); border-bottom: 2px solid #10b981; }
  .sb2-body { flex: 1; min-height: 0; overflow-y: auto; padding: 10px 14px; }
  .sb2-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .sb2-card {
    position: relative; display: flex; align-items: stretch; height: 68px;
    background: #161920; border: 1px solid rgba(255,255,255,.07); border-radius: 9px; overflow: hidden;
  }
  .sb2-card:hover { background: #1e222b; border-color: rgba(255,255,255,.12); }
  .sb2-card.active { border-color: rgba(16,185,129,.6); background: rgba(16,185,129,.1); }
  .sb2-card-main {
    flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: space-between;
    gap: 4px; padding: 8px 6px 6px; text-align: left; background: transparent; border: 0; color: inherit; cursor: pointer;
  }
  .sb2-name { font-size: 11px; line-height: 1.25; max-height: 2.5em; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; }
  .sb2-count { font-size: 11px; color: #71717a; }
  .sb2-star {
    position: absolute; top: 2px; right: 2px; width: 18px; height: 18px;
    border: 0; background: transparent; color: #4b5563; font-size: 12px; cursor: pointer;
  }
  .sb2-star.on { color: #f59e0b; }
  .sb2-del { position: absolute; bottom: 2px; right: 2px; width: 16px; height: 16px; border: 0; background: transparent; color: #6b7280; cursor: pointer; }
  .sb2-del:hover { color: #ef4444; }
  .sb2-add {
    display: flex; align-items: center; justify-content: center; gap: 6px;
    width: 100%; height: 34px; margin-bottom: 8px; border-radius: 8px;
    border: 1px dashed #252b36; background: transparent; color: #9ca3af; font-size: 12px; cursor: pointer;
  }
  .sb2-add:hover { border-color: #10b981; color: #10b981; }
  .sb2-empty { padding: 30px 10px; text-align: center; font-size: 12px; color: #6b7280; }
  .sb2-footer {
    display: flex; align-items: center; gap: 8px;
    padding: 9px 14px; border-top: 1px solid #1e2430; background: #0e1116;
    color: #9ca3af;
  }
  .sb2-footer input[type='range'] { flex: 1; accent-color: #10b981; }
  .sb2-footer b { font-size: 10.5px; color: #e5e7eb; min-width: 32px; text-align: right; }
  .sb2-footer .sb2-powered { margin-left: auto; padding: 0; background: transparent; font-size: 9px; color: #4b5563; letter-spacing: .08em; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>


