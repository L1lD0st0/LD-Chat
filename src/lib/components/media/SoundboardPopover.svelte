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
  let popStyle = $state('');
  let activeId = $state<string | null>(null);

  $effect(() => {
    if (!open) return;
    const place = () => {
      const btn = document.querySelector<HTMLElement>('[data-soundboard-trigger][aria-expanded="true"]')
        ?? document.querySelector<HTMLElement>('[data-soundboard-trigger]');
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      const width = Math.min(460, window.innerWidth - 24);
      const left = Math.max(12, Math.min(r.left + r.width / 2 - width / 2, window.innerWidth - width - 12));
      const bottom = Math.max(12, window.innerHeight - r.top + 10);
      popStyle = `left:${Math.round(left)}px; bottom:${Math.round(bottom)}px; width:${Math.round(width)}px;`;
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  });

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
    class="sb"
    style={popStyle}
    class:center={align === 'center'}
    class:end={align === 'end'}
    role="dialog"
    aria-label="Ses Tahtası"
    tabindex="-1"
    data-popover-root
    onmousedown={(e) => e.stopPropagation()}
  >
    <div class="sb-head">
      <span class="sb-title"><Icon name="music" size={15} /> SES TAHTASI</span>
      <div class="sb-head-actions">
        <button type="button" class="sb-ghost" title="Çalan sesi durdur" onclick={() => stopExternalPreview()}>
          <Icon name="square" size={13} /> Durdur
        </button>
        <button type="button" class="sb-icon" title="Kapat" aria-label="Kapat" onclick={onclose}>
          <Icon name="x" size={14} />
        </button>
      </div>
    </div>

    <div class="sb-search">
      <Icon name="search" size={14} />
      <input
        type="search"
        placeholder="Ses ara…"
        value={query}
        oninput={(e) => onSearchInput((e.currentTarget as HTMLInputElement).value)}
      />
      {#if searching}<span class="sb-spin"></span>{/if}
    </div>

    {#if !query.trim()}
      <div class="sb-tabs" role="tablist">
        <button class="sb-tab" class:active={tab === 'top'} onclick={() => selectTab('top')}>Popüler</button>
        <button class="sb-tab" class:active={tab === 'favorites'} onclick={() => selectTab('favorites')}>Favoriler</button>
        <button class="sb-tab" class:active={tab === 'trending'} onclick={() => selectTab('trending')}>Trendler</button>
        <button class="sb-tab" class:active={tab === 'custom'} onclick={() => selectTab('custom')}>Özel</button>
      </div>
    {/if}

    <div class="sb-body">
      {#if error}
        <div class="sb-empty">{error}</div>
      {:else if loading || searching}
        <div class="sb-empty">Yükleniyor…</div>
      {:else if tab === 'custom' && !query.trim()}
        <button type="button" class="sb-add" onclick={openFilePicker} disabled={adding}>
          <Icon name="plus" size={14} /> {adding ? 'Ekleniyor…' : 'Özel Ses Ekle (.mp3 / .wav)'}
        </button>
        <div class="sb-grid">
          {#each board.custom as sound (sound.id)}
            <div class="sb-card" class:active={activeId === sound.id}>
              <button class="sb-card-main" onclick={() => { if (!inCall) return; activeId = sound.id; void triggerCustom(sound.id); }} title={sound.name}>
                <span class="sb-card-icon" class:playing={activeId === sound.id}><Icon name={activeId === sound.id ? 'volume' : 'play'} size={13} /></span>
                <span class="sb-name">{sound.name}</span>
              </button>
              {#if (stats[sound.id]?.count ?? 0) > 0}<span class="sb-count">{stats[sound.id]?.count}</span>{/if}
              <button class="sb-star" class:on={stats[sound.id]?.favorite} title="Favori" onclick={() => toggleSoundboardFavorite(sound.id)}>★</button>
              <button class="sb-del" title="Kaldır" onclick={() => removeCustomSound(sound.id)}>×</button>
            </div>
          {/each}
        </div>
        {#if board.custom.length === 0}<div class="sb-empty">Henüz özel ses eklenmedi.</div>{/if}
      {:else if activeList.length === 0}
        <div class="sb-empty">{tab === 'favorites' && !query.trim() ? 'Henüz favori ses yok.' : 'Sonuç bulunamadı.'}</div>
      {:else}
        <div class="sb-grid">
          {#each activeList as sound (sound.id)}
            <div class="sb-card" class:active={activeId === sound.id}>
              <button class="sb-card-main" onclick={() => play(sound)} title={sound.name}>
                <span class="sb-card-icon" class:playing={activeId === sound.id}><Icon name={activeId === sound.id ? 'volume' : 'play'} size={13} /></span>
                <span class="sb-name">{sound.name}</span>
              </button>
              {#if (stats[sound.id]?.count ?? 0) > 0}<span class="sb-count">{stats[sound.id]?.count}</span>{/if}
              <button class="sb-star" class:on={isFavorite(sound.id)} title="Favori" onclick={() => toggleFavorite(sound)}>★</button>
            </div>
          {/each}
        </div>
      {/if}
    </div>

    <div class="sb-footer">
      <button type="button" class="sb-volicon" onclick={() => setSoundboardVolume(board.volume > 0 ? 0 : 0.8)} aria-label="Sesi aç/kapat">
        <Icon name={board.volume === 0 ? 'volume-x' : 'volume'} size={14} />
      </button>
      <input type="range" min="0" max="100" value={Math.round(board.volume * 100)}
        aria-label="Ses seviyesi"
        oninput={(e) => setSoundboardVolume(Number((e.currentTarget as HTMLInputElement).value) / 100)} />
      <b>%{Math.round(board.volume * 100)}</b>
    </div>
    <input bind:this={fileInput} type="file" accept=".mp3,.wav,audio/mpeg,audio/wav" hidden onchange={onFilePicked} />
  </div>
{/if}

<style>
  .sb {
    position: fixed;
    z-index: 9999;
    width: min(460px, calc(100vw - 24px)); max-height: min(560px, calc(100vh - 140px));
    display: flex; flex-direction: column;
    background: #111317; border: 1px solid rgba(255,255,255,.08);
    border-radius: 14px; box-shadow: 0 24px 60px rgba(0,0,0,.55);
    z-index: 9999; overflow: hidden; color: #e2e8f0;
  }
  .sb.center { left: 0; transform: none; }
  .sb.end { left: 0; right: auto; }
  .sb-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px 8px; gap: 8px; }
  .sb-title { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; letter-spacing: .06em; color: #f8fafc; }
  .sb-head-actions { display: flex; align-items: center; gap: 4px; }
  .sb-ghost, .sb-icon {
    display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 8px;
    border-radius: 7px; border: 1px solid rgba(255,255,255,.08); background: transparent;
    color: #94a3b8; font-size: 11px; cursor: pointer;
  }
  .sb-ghost:hover, .sb-icon:hover { color: #f8fafc; border-color: rgba(16,185,129,.5); }
  .sb-icon { width: 26px; padding: 0; justify-content: center; }
  .sb-search {
    display: flex; align-items: center; gap: 8px; margin: 0 14px 8px; padding: 0 10px;
    height: 34px; border-radius: 9px; background: #0d1015;
    border: 1px solid rgba(255,255,255,.06); color: #64748b;
  }
  .sb-search input { flex: 1; background: transparent; border: 0; outline: 0; color: #f1f5f9; font-size: 12.5px; }
  .sb-spin { width: 12px; height: 12px; border: 2px solid #2f3745; border-top-color: #10b981; border-radius: 50%; animation: sbspin .8s linear infinite; }
  .sb-tabs {
    display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px;
    padding: 4px; margin: 10px 14px; background: #0d1015;
    border: 1px solid rgba(255,255,255,.06); border-radius: 10px;
  }
  .sb-tab {
    padding: 7px 6px; border: none; border-radius: 7px; background: transparent;
    color: #94a3b8; font-size: 12px; font-weight: 500; cursor: pointer;
    text-align: center; transition: all .15s; white-space: nowrap;
    overflow: hidden; text-overflow: ellipsis;
  }
  .sb-tab.active { background: rgba(255,255,255,.09); color: #f8fafc; font-weight: 600; }
  .sb-body { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  .sb-grid {
    display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px;
    padding: 4px 14px 12px; overflow-y: auto;
  }
  .sb-card {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    height: 46px; padding: 0 10px; background: #161920;
    border: 1px solid rgba(255,255,255,.07); border-radius: 10px;
    cursor: pointer; text-align: left; transition: all .15s;
  }
  .sb-card:hover { background: #1d212b; border-color: rgba(255,255,255,.14); }
  .sb-card.active { background: rgba(16,185,129,.12); border-color: rgba(16,185,129,.55); }
  .sb-card-main {
    display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1;
    background: transparent; border: 0; color: inherit; cursor: pointer; padding: 0;
  }
  .sb-card-icon {
    width: 18px; height: 18px; flex-shrink: 0; display: inline-flex;
    align-items: center; justify-content: center; color: #94a3b8;
  }
  .sb-card.active .sb-card-icon { color: #34d399; animation: sbpulse 1.4s ease-in-out infinite; }
  .sb-name {
    font-size: 12.5px; color: #e2e8f0; white-space: nowrap;
    overflow: hidden; text-overflow: ellipsis; min-width: 0;
  }
  .sb-count { font-size: 11px; color: #64748b; font-family: ui-monospace, monospace; flex-shrink: 0; }
  .sb-star {
    padding: 2px; background: none; border: none; color: #475569;
    font-size: 12px; line-height: 1; cursor: pointer; flex-shrink: 0;
  }
  .sb-star:hover { color: #cbd5e1; }
  .sb-star.on { color: #fbbf24; }
  .sb-del { padding: 0 2px; background: none; border: none; color: #475569; font-size: 13px; cursor: pointer; flex-shrink: 0; }
  .sb-del:hover { color: #ef4444; }
  .sb-add {
    display: flex; align-items: center; justify-content: center; gap: 6px;
    margin: 0 14px 8px; height: 34px; border-radius: 9px;
    border: 1px dashed rgba(255,255,255,.12); background: transparent;
    color: #94a3b8; font-size: 12px; cursor: pointer;
  }
  .sb-add:hover { border-color: rgba(16,185,129,.55); color: #34d399; }
  .sb-empty { padding: 26px 14px; text-align: center; font-size: 11.5px; color: #64748b; }
  .sb-footer {
    display: flex; align-items: center; gap: 10px;
    padding: 10px 14px; border-top: 1px solid rgba(255,255,255,.07); background: #111317;
  }
  .sb-volicon {
    width: 24px; height: 24px; padding: 0; border: 0; background: transparent;
    color: #94a3b8; cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
  }
  .sb-volicon:hover { color: #34d399; }
  .sb-footer input[type='range'] { flex: 1; accent-color: #10b981; height: 3px; }
  .sb-footer b { flex: 0 0 34px; font-family: ui-monospace, monospace; font-size: 11px; color: #cbd5e1; text-align: right; }
  @keyframes sbspin { to { transform: rotate(360deg); } }
  @keyframes sbpulse { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: .7; transform: scale(1.15); } }
</style>


