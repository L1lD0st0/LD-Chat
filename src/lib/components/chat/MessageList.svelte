<script lang="ts" module>
  const dayDateFormatter = new Intl.DateTimeFormat('tr-TR', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  function dayKey(d: Date): number {
    return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();
  }
</script>

<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { messageStore } from '$lib/stores/messages';
  import { spaceStore } from '$lib/stores/spaces';
  import { authStore } from '$lib/stores/auth';
  import MessageItem from './MessageItem.svelte';
  import type { Message } from '$lib/stores/messages';

  let { channelId, channelName = 'kanal' } = $props<{ channelId: string; channelName?: string }>();

  // Kanal adı UUID'ye benziyorsa (kanal bilgisi henüz yüklenmediyse) ham kimlik
  // yerine okunabilir etiket göster — ad yüklenince otomatik güncellenir.
  const safeName = $derived(
    channelName && channelName.length === 36 && channelName.includes('-')
      ? 'kanal'
      : (channelName || 'kanal')
  );

  const auth = $derived($authStore);
  const store = $derived($messageStore);
  const rawMessages = $derived(store.byChannel[channelId] ?? []);
  const messages = $derived(rawMessages.filter(m => !m.deletedAt));
  const hasMore = $derived(store.hasMore[channelId] ?? false);

  let scrollEl = $state<HTMLDivElement | null>(null);
  let isAtBottom = $state(true);
  let loadingOlder = false;
  let lastScrolledChannelId: string | null = null;
  let lastTailMessageId: string | null = null;
  let lastMessageCount = 0;
  // Unread arrivals while the user is scrolled up. Drives the "Yeni mesajlar"
  // label; 0 means the jump control is a neutral "En alta in".
  let unreadWhileAway = $state(0);
  const BOTTOM_TOLERANCE_PX = 24;

  function measureBottom(): boolean {
    const el = scrollEl;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_TOLERANCE_PX;
  }

  function settleAtBottom() {
    isAtBottom = measureBottom();
    if (isAtBottom) {
      unreadWhileAway = 0;
      spaceStore.markRead(channelId);
    }
  }

  onMount(() => {
    tick().then(() => {
      if (scrollEl) {
        scrollEl.scrollTop = scrollEl.scrollHeight;
      }
      settleAtBottom();
    });
    if (typeof ResizeObserver === 'undefined') return;
    const el = scrollEl;
    if (!el) return;
    // Deleting/purging messages or toggling embeds changes scrollHeight without
    // a scroll event; keep the jump control's visibility honest.
    const ro = new ResizeObserver(() => {
      settleAtBottom();
    });
    ro.observe(el);
    return () => ro.disconnect();
  });

  // Auto-scroll when switching channels / initial load (instant) or when a new message arrives while at bottom
  $effect(() => {
    const ch = channelId;
    const count = messages.length;
    const tailId = count > 0 ? messages[count - 1].id : null;
    if (!scrollEl) return;

    if (ch !== lastScrolledChannelId) {
      lastScrolledChannelId = ch;
      lastTailMessageId = tailId;
      lastMessageCount = count;
      isAtBottom = true;
      unreadWhileAway = 0;
      loadingOlder = false;
      tick().then(() => {
        if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
        settleAtBottom();
      });
      return;
    }

    const shrank = count < lastMessageCount;
    lastMessageCount = count;

    if (tailId && tailId !== lastTailMessageId) {
      const wasEmpty = lastTailMessageId === null;
      lastTailMessageId = tailId;
      if (shrank) {
        // A delete/tombstone changed the tail: never treat it as a new message.
        tick().then(settleAtBottom);
      } else if (isAtBottom) {
        unreadWhileAway = 0;
        spaceStore.markRead(channelId);
        tick().then(() => {
          if (!scrollEl) return;
          if (wasEmpty) {
            scrollEl.scrollTop = scrollEl.scrollHeight;
          } else {
            scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: 'smooth' });
          }
          settleAtBottom();
        });
      } else {
        const selfId = auth.identity?.id ?? null;
        const tail = messages[count - 1];
        if (!(tail?.isOwn || tail?.senderId === 'self' || (selfId && tail?.senderId === selfId))) {
          unreadWhileAway += 1;
        }
      }
    } else if (shrank) {
      tick().then(settleAtBottom);
    }
  });

  function onScroll() {
    if (!scrollEl) return;
    const { scrollTop } = scrollEl;
    isAtBottom = measureBottom();
    if (isAtBottom) {
      unreadWhileAway = 0;
      spaceStore.markRead(channelId);
    }

    // Load more when scrolled to top (guarded to prevent overlapping IPC bursts)
    if (scrollTop < 100 && hasMore && !loadingOlder) {
      const oldest = messages[0]?.id;
      if (oldest) {
        loadingOlder = true;
        Promise.resolve(messageStore.loadMessages(channelId, oldest)).finally(() => {
          loadingOlder = false;
        });
      }
    }
  }

  interface RenderedMessageItem {
    msg: Message;
    showDivider: boolean;
    dayText: string;
    grouped: boolean;
    groupStart: boolean;
    isOwn: boolean;
  }

  // Single O(n) pass for day dividers, message grouping, and ownership flags
  const renderedItems = $derived.by<RenderedMessageItem[]>(() => {
    const len = messages.length;
    if (len === 0) return [];

    const selfId = auth.identity?.id ?? null;
    const today = new Date();
    const todayKey = dayKey(today);
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    const yesterdayKey = dayKey(yesterday);

    const out: RenderedMessageItem[] = new Array(len);
    let prevDayKey = -1;
    let prevSender = '';
    let prevTs = 0;

    for (let i = 0; i < len; i++) {
      const msg = messages[i];
      const d = new Date(msg.createdAt * 1000);
      const dk = dayKey(d);
      const showDivider = i === 0 || dk !== prevDayKey;

      let dayText = '';
      if (showDivider) {
        if (dk === todayKey) dayText = 'Bugün';
        else if (dk === yesterdayKey) dayText = 'Dün';
        else dayText = dayDateFormatter.format(d);
      }

      const isOwn = Boolean(msg.isOwn || (selfId && msg.senderId === selfId) || msg.senderId === 'self');
      const effectiveSender = isOwn ? (selfId || 'self') : msg.senderId;

      const grouped =
        i > 0 &&
        !showDivider &&
        !msg.replyToId &&
        effectiveSender === prevSender &&
        Math.abs(msg.createdAt - prevTs) < 300;

      const groupStart = i > 0 && !grouped && !showDivider;

      out[i] = { msg, showDivider, dayText, grouped, groupStart, isOwn };
      prevDayKey = dk;
      prevSender = effectiveSender;
      prevTs = msg.createdAt;
    }

    return out;
  });
</script>

<div
  class="veil-messages veil-selectable"
  bind:this={scrollEl}
  onscroll={onScroll}
  role="log"
  aria-label="Mesajlar"
  aria-live="polite"
>
  {#if hasMore}
    <div class="veil-load-more">
      <button
        class="btn btn-secondary btn-sm"
        onclick={() => messageStore.loadMessages(channelId, messages[0]?.id)}
      >
        Daha fazla yükle
      </button>
    </div>
  {/if}

  <!-- Welcome message for empty channel -->
  {#if messages.length === 0}
    <div class="veil-channel-welcome">
      <div class="veil-welcome-icon" aria-hidden="true">
        <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.5 0-3-.4-4.2-1.1L3 20l1.1-5.3a8.5 8.5 0 1 1 16.9-3.2Z"/>
          <path d="M8 11.5h.01M12 11.5h.01M16 11.5h.01"/>
        </svg>
      </div>
      <h3>Burası #{safeName} kanalının başlangıcı</h3>
      <p>İlk mesajı sen gönder — sohbeti başlat! 💬</p>
    </div>
  {/if}

  {#each renderedItems as item (item.msg.id)}
    {#if item.showDivider}
      <div class="veil-day-divider" role="separator" aria-label={item.dayText}>
        {item.dayText}
      </div>
    {/if}

    <MessageItem
      message={item.msg}
      grouped={item.grouped}
      groupStart={item.groupStart}
      isOwn={item.isOwn}
    />
  {/each}
</div>

<!-- Scroll-to-bottom button -->
{#if !isAtBottom && messages.length > 0}
  <button
    class="veil-scroll-bottom"
    class:has-new={unreadWhileAway > 0}
    onclick={() => {
      unreadWhileAway = 0;
      spaceStore.markRead(channelId);
      scrollEl?.scrollTo({ top: scrollEl.scrollHeight, behavior: 'smooth' });
      tick().then(settleAtBottom);
    }}
    aria-label={unreadWhileAway > 0 ? `${unreadWhileAway} yeni mesaj — en alta git` : 'En alta git'}
  >
    {#if unreadWhileAway > 0}
      ↓ Yeni mesajlar{unreadWhileAway > 1 ? ` (${unreadWhileAway})` : ''}
    {:else}
      En alta in
    {/if}
  </button>
{/if}

<style>
  .veil-load-more {
    display: flex;
    justify-content: center;
    padding: var(--space-4);
  }
  .veil-channel-welcome {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: var(--space-8) var(--space-6);
    color: var(--veil-text-muted);
  }
  .veil-welcome-icon {
    color: var(--veil-brand);
    background: var(--veil-brand-subtle);
    width: 72px;
    height: 72px;
    border-radius: var(--radius-2xl);
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: var(--space-1);
  }
  .veil-channel-welcome h3 {
    font-size: var(--text-xl);
    font-weight: 700;
    color: var(--veil-text-primary);
  }
  .veil-scroll-bottom {
    position: absolute;
    bottom: 5rem;
    left: 50%;
    transform: translateX(-50%);
    background: var(--veil-brand);
    color: #fff;
    border: none;
    border-radius: var(--radius-full);
    padding: var(--space-2) var(--space-4);
    font-size: var(--text-sm);
    font-weight: 600;
    cursor: pointer;
    box-shadow: var(--shadow-md);
    transition: transform var(--t-fast), opacity var(--t-fast);
  }
  .veil-scroll-bottom:hover { transform: translateX(-50%) scale(1.05); }
</style>
