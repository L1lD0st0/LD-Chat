(() => {
  'use strict';

  const MANIFEST_URL = '/updates/latest.json';
  const MSI_BASE = 'https://ttmadethat.shop/static/downloads/ld-apps/';

  // Last known release — shown only when the same-origin manifest proxy is unreachable.
  const FALLBACK = {
    version: 'v0.1.7',
    pub_date: '2026-12-04T14:26:09Z',
    notes: [
      '- one-click screen share (modal removed), quality split popover (720p/1080p/source, 30/60fps, motion/detail, live apply), Opus stereo 160kbps screen-audio sender tuning',
      '- soft Discord-style SFX engine (sine/lowpass, 9 events, file override, sink-aware) + bot platform (schema/RLS/triggers, bot-api edge function with SSE gateway, bot UI: badges/embeds/buttons/slash menu/settings tab, Rust edge IPC bridge, starter bot)',
      '- GIPHY v1 GIF picker + in-chat GIF cards/favorites; network mode pre-flight (probe port, keep working mode on dead tunnel), real Test Et states, startup direct fallback, reconnect realtime',
      '- drag-and-drop channel reordering for server admins (owner/manage_channels), optimistic order + Supabase position sync',
      '- real 4-mode noise popover, clickable device pickers (no backdrop capture, z-9999 popovers, outside-click contains), real mic/output/camera switching with sinkId + fallbacks'
    ].join('\n'),
    url: 'https://ttmadethat.shop/updates/ld-chat/LD-Chat-Setup-v0.1.7.exe'
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const stripV = (value) => String(value || '').trim().replace(/^v/i, '');
  const withV = (value) => `v${stripV(value)}`;

  const msiUrl = (version) => `${MSI_BASE}LD-Chat-${stripV(version)}.msi`;

  const formatDate = (iso) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat('tr-TR', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    }).format(date);
  };

  const cleanNotes = (notes) => {
    const text = String(notes || '').replace(/\r\n?/g, '\n').trim();
    if (!text) return '';
    const lines = text.split('\n');
    if (/^LD Chat v?\d/i.test(lines[0])) lines.shift();
    return lines.join('\n').trim();
  };

  const findHash = (manifest) => {
    if (!manifest || typeof manifest !== 'object') return '';
    const platform = manifest.platforms && manifest.platforms['windows-x86_64'];
    const candidates = [
      manifest.sha256,
      manifest.sha256sum,
      manifest.hash,
      platform && platform.sha256,
      platform && platform.sha256sum
    ];
    return candidates.find((value) => typeof value === 'string' && value.trim()) || '';
  };

  const render = (manifest, isFallback) => {
    const version = withV(manifest.version || FALLBACK.version);
    const exeUrl = manifest.url || (manifest.platforms
      && manifest.platforms['windows-x86_64']
      && manifest.platforms['windows-x86_64'].url) || FALLBACK.url;
    const notes = cleanNotes(manifest.notes) || 'Bu sürüm için ayrıca not girilmemiş.';

    $$('[data-version]').forEach((node) => { node.textContent = version; });

    const exe = $('#download-exe');
    if (exe) exe.href = exeUrl;

    const hero = $('#hero-download');
    if (hero) hero.href = exeUrl;

    const msi = $('#download-msi');
    if (msi) msi.href = msiUrl(version);

    const date = $('#release-date');
    if (date) date.textContent = formatDate(manifest.pub_date);

    const notesNode = $('#release-notes');
    if (notesNode) notesNode.textContent = notes;

    const hint = $('#fallback-hint');
    if (hint) hint.hidden = !isFallback;

    const hashRow = $('#hash-row');
    const hashInput = $('#hash-value');
    const hash = findHash(manifest);
    if (hashRow && hashInput) {
      hashInput.value = hash;
      hashRow.hidden = !hash;
    }
  };

  const load = async () => {
    try {
      const response = await fetch(MANIFEST_URL, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!data || typeof data !== 'object' || !data.version) throw new Error('Invalid manifest');
      render(data, false);
    } catch (_) {
      render(FALLBACK, true);
    }
  };

  const copyText = async (text) => {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch (_) {
        /* permission denied — fall back to the selection method */
      }
    }
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.setAttribute('readonly', '');
    helper.style.position = 'fixed';
    helper.style.top = '-1000px';
    helper.style.opacity = '0';
    document.body.appendChild(helper);
    helper.select();
    const ok = document.execCommand('copy');
    helper.remove();
    if (!ok) throw new Error('copy failed');
  };

  const bindCopy = () => {
    $$('.copy').forEach((button) => {
      const targetId = button.getAttribute('data-copy-target');
      const target = targetId ? document.getElementById(targetId) : null;
      if (!target) return;

      button.addEventListener('click', async () => {
        const value = 'value' in target ? target.value : target.textContent;
        if (!value) return;
        try {
          await copyText(value);
          button.textContent = 'Kopyalandı ✓';
          button.classList.add('is-done');
          window.setTimeout(() => {
            button.textContent = 'Kopyala';
            button.classList.remove('is-done');
          }, 1600);
        } catch (_) {
          /* clipboard blocked: leave the value selectable for manual copy */
        }
      });
    });
  };

  bindCopy();
  load();
})();
