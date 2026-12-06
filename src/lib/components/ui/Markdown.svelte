<script lang="ts">
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { renderMarkdown, setupSpoilerReveal } from '$lib/utils/markdown';
  import { trustedDomainsStore } from '$lib/stores/trustedDomains';
  import ExternalLinkModal from './ExternalLinkModal.svelte';

  let { content = '', onMention }: { content?: string; onMention?: (username: string) => void } = $props();

  let containerEl = $state<HTMLDivElement | null>(null);
  let linkModalOpen = $state(false);
  let selectedUrl = $state('');

  $effect(() => {
    void content;
    const el = containerEl;
    if (!el) return;
    const cleanupSpoiler = setupSpoilerReveal(el);
    const cleanupMentions = decorateMentions(el, onMention);

    const onLinkClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest('a') as HTMLAnchorElement | null;
      if (!anchor || !el.contains(anchor)) return;

      const url = anchor.getAttribute('data-external-url') || anchor.href;
      if (!url) return;

      e.preventDefault();
      e.stopPropagation();

      if (trustedDomainsStore.shouldDirectRedirect(url)) {
        openUrl(url).catch(() => {
          window.open(url, '_blank', 'noopener,noreferrer');
        });
      } else {
        selectedUrl = url;
        linkModalOpen = true;
      }
    };

    el.addEventListener('click', onLinkClick);

    return () => {
      cleanupSpoiler?.();
      cleanupMentions?.();
      el.removeEventListener('click', onLinkClick);
    };
  });

  const MENTION_RE = /(^|[\s(])(@[A-Za-z0-9_.-]{1,64})/g;

  /**
   * Replace rendered @mentions with interactive pills. Runs on text nodes only,
   * so markdown formatting/code/links keep working and no HTML is injected.
   */
  function decorateMentions(root: HTMLElement, onMention?: (username: string) => void): () => void {
    if (!onMention) return () => {};
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const targets: Text[] = [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || parent.closest('a, code, pre, .mention-pill')) continue;
      if (node.textContent && /@[A-Za-z0-9_.-]{1,64}/.test(node.textContent)) targets.push(node as Text);
    }
    for (const textNode of targets) {
      const text = textNode.textContent ?? '';
      const frag = document.createDocumentFragment();
      let last = 0;
      for (const match of text.matchAll(MENTION_RE)) {
        const idx = match.index ?? 0;
        const name = match[2].slice(1);
        if (idx > last) frag.appendChild(document.createTextNode(text.slice(last, idx)));
        if (match[1]) frag.appendChild(document.createTextNode(match[1]));
        const lower = name.toLowerCase();
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = `mention-pill${lower === 'everyone' || lower === 'here' ? ' special' : ''}`;
        pill.textContent = `@${name}`;
        pill.dataset.username = name;
        frag.appendChild(pill);
        last = idx + match[0].length;
      }
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      textNode.replaceWith(frag);
    }
    const onClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement | null)?.closest('.mention-pill') as HTMLElement | null;
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      const name = target.dataset.username;
      if (name) onMention(name);
    };
    root.addEventListener('click', onClick);
    return () => root.removeEventListener('click', onClick);
  }

</script>




<div class="veil-markdown" bind:this={containerEl}>
  <!-- renderMarkdown escapes ALL user content — never raw HTML. -->
  {@html renderMarkdown(content)}
</div>

<ExternalLinkModal
  open={linkModalOpen}
  url={selectedUrl}
  onClose={() => { linkModalOpen = false; selectedUrl = ''; }}
/>

<style>
  .veil-markdown {
    white-space: normal;
    word-break: break-word;
    overflow-wrap: anywhere;
    line-height: 1.32;
  }
  .veil-markdown :global(br) {
    display: block;
    content: '';
    margin: 0;
  }
  .veil-markdown :global(a) {
    color: var(--veil-brand);
    text-decoration: none;
    cursor: pointer;
    transition: color var(--t-fast), text-decoration var(--t-fast);
  }
  .veil-markdown :global(a:hover) {
    text-decoration: underline;
    color: var(--veil-brand-hover);
  }
  .veil-markdown :global(a.trusted) {
    color: var(--veil-brand);
  }
  .veil-markdown :global(pre) { white-space: pre; }
  .veil-markdown :global(.mention-pill) {
    display: inline;
    padding: 0 3px;
    border-radius: 4px;
    border: none;
    background: rgba(16, 185, 129, 0.16);
    color: #6ee7b7;
    font-size: inherit;
    font-weight: 600;
    cursor: pointer;
    line-height: inherit;
  }
  .veil-markdown :global(.mention-pill:hover) { background: rgba(16, 185, 129, 0.26); }
  .veil-markdown :global(.mention-pill.special) {
    border-color: rgba(245, 158, 11, 0.32);
    background: rgba(245, 158, 11, 0.14);
    color: #fbbf24;
  }
</style>
