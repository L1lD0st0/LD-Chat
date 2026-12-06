#!/usr/bin/env node
/**
 * LD Chat starter bot — zero dependencies (Node 18+).
 *
 * Talks to the LD Chat bot platform:
 *   - REST:  POST/PUT/GET  <API_URL>/bot/...
 *   - Gateway: text/event-stream  GET <API_URL>/bot/events/stream
 *
 * Usage:
 *   BOT_TOKEN=... SERVER_ID=... LDCHAT_API_URL=https://<host>/functions/v1/bot-api node bot.js
 */

const TOKEN = process.env.BOT_TOKEN || '';
const API = (process.env.LDCHAT_API_URL || '').replace(/\/$/, '');
const SERVER_ID = process.env.SERVER_ID || '';

if (!TOKEN || !API || !SERVER_ID) {
  console.error('BOT_TOKEN, LDCHAT_API_URL and SERVER_ID are required.');
  process.exit(1);
}

const authHeaders = {
  Authorization: `Bot ${TOKEN}`,
  'Content-Type': 'application/json',
};

async function api(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: { ...authHeaders, ...(options.headers || {}) },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`${options.method || 'GET'} ${path} -> ${res.status} ${text.slice(0, 200)}`);
  }
  if (res.status === 204) return null;
  return res.json().catch(() => null);
}

const commands = [
  { name: 'ping', description: 'Botun gecikmesini ölçer' },
  {
    name: 'rank',
    description: 'Seviye kartını gösterir',
    options: [{ name: 'kullanıcı', description: 'Hedef kullanıcı', type: 'user', required: false }],
  },
  {
    name: 'clear',
    description: 'Son mesajları temizler (yönetici)',
    options: [{
      name: 'adet',
      description: 'Silinecek mesaj sayısı (varsayılan 20)',
      type: 'integer',
      required: false,
      default: 20,
    }],
  },
];

async function registerCommands() {
  await api('/bot/commands', {
    method: 'PUT',
    body: JSON.stringify({ serverId: SERVER_ID, commands }),
  });
  console.log('[bot] komutlar kaydedildi:', commands.map((c) => `/${c.name}`).join(', '));
}

async function sendMessage(channelId, payload) {
  const result = await api(`/bot/channels/${channelId}/messages`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  // bot-api answers `{ message: {...} }`; unwrap so callers get the row (id).
  return result?.message ?? result;
}

/** Delete one of the bot's own messages after `delayMs` (best effort). */
function deleteOwnMessageLater(channelId, messageId, delayMs = 3000) {
  if (!messageId) return;
  setTimeout(() => {
    api(`/bot/channels/${channelId}/messages/${messageId}`, { method: 'DELETE' })
      .catch((err) => console.warn('[bot] geçici mesaj silinemedi:', err.message));
  }, delayMs);
}

/** Send a channel message that disappears on its own a few seconds later. */
async function sendAutoDeleted(channelId, payload, delayMs = 3000) {
  const note = await sendMessage(channelId, payload);
  deleteOwnMessageLater(channelId, note?.id, delayMs);
  return note;
}

const CLEAR_DEFAULT = 20;
const CLEAR_MAX = 500; // matches PURGE_MAX_PER_CALL in bot-api

function toInt(value, fallback) {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : fallback;
  const parsed = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * `/clear 20` arrives as SLASH_COMMAND args. The client sends named options
 * (`{ adet: 20 }`); tolerate a bare number/string, an array, or a free-text
 * object from older clients.
 */
function clearCount(args) {
  if (args === null || args === undefined) return CLEAR_DEFAULT;
  if (typeof args === 'number' || typeof args === 'string') return toInt(args, CLEAR_DEFAULT);
  if (Array.isArray(args)) {
    for (const entry of args) {
      const parsed = toInt(entry, NaN);
      if (Number.isFinite(parsed)) return parsed;
    }
    return CLEAR_DEFAULT;
  }
  if (typeof args === 'object') {
    for (const key of ['adet', 'count', 'amount', 'limit', 'number']) {
      if (args[key] !== undefined && args[key] !== null) return toInt(args[key], CLEAR_DEFAULT);
    }
    for (const value of Object.values(args)) {
      const parsed = toInt(value, NaN);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return CLEAR_DEFAULT;
}

function clampCount(value) {
  if (!Number.isFinite(value)) return CLEAR_DEFAULT;
  return Math.min(CLEAR_MAX, Math.max(1, Math.trunc(value)));
}

/** Turkish, actionable explanation for a failed purge. */
function purgeErrorText(err) {
  const message = String(err?.message ?? err ?? '');
  if (/\b403\b/.test(message) || /missing_manage_messages/.test(message)) {
    return '🧹 Mesajları silemiyorum: botun **Mesajları Yönet** izni yok. Sunucu yöneticisi bot izinlerini güncellemeli.';
  }
  if (/\b401\b/.test(message) || /not_installed|invalid_token/.test(message)) {
    return '🧹 Temizleme başarısız: bot bu sunucuya kurulu değil ya da token geçersiz.';
  }
  if (/\b404\b/.test(message) || /channel_not_found/.test(message)) {
    return '🧹 Temizleme başarısız: kanal bulunamadı.';
  }
  if (/\b429\b/.test(message) || /rate_limited/.test(message)) {
    return '🧹 Çok hızlı — birkaç saniye sonra tekrar dene.';
  }
  return '🧹 Temizleme başarısız oldu. Ayrıntı bot günlüğünde.';
}

/**
 * SLASH_COMMAND: the client parsed a `/clear` typed in an E2EE channel and the
 * edge function fanned it out as an event (the bot cannot read message content).
 */
async function handleSlashCommand(event) {
  const command = String(event.command ?? '').replace(/^\//, '').trim().toLowerCase();
  const channelId = event.channel_id || event.channelId;
  if (!channelId) {
    console.warn('[bot] SLASH_COMMAND kanalsız geldi, atlandı');
    return;
  }
  if (command !== 'clear') {
    console.log('[bot] bilinmeyen slash komutu:', command || '(boş)');
    return;
  }

  const count = clampCount(clearCount(event.args));
  try {
    const result = await api(`/bot/channels/${channelId}/purge`, {
      method: 'POST',
      body: JSON.stringify({ count }),
    });
    const deleted = Number(result?.deleted ?? 0);
    console.log(`[bot] /clear ${count} → ${deleted} mesaj silindi (${channelId})`);
    // Short confirmation; it deletes itself, so the channel stays clean. The
    // count can be 0 when the server already ran its guaranteed fallback purge
    // before this event reached us — still confirm instead of saying "0".
    await sendAutoDeleted(
      channelId,
      { content: deleted > 0 ? `🧹 ${deleted} mesaj temizlendi` : '🧹 Kanal temizlendi' },
      3000,
    );
  } catch (err) {
    console.warn('[bot] /clear hatası:', err.message);
    // Never fail silently: the user must see *why* nothing was deleted.
    await sendMessage(channelId, { content: purgeErrorText(err) })
      .catch((sendErr) => console.warn('[bot] hata mesajı gönderilemedi:', sendErr.message));
  }
}

function rankEmbed() {
  return {
    title: 'Seviye Kartı',
    description: '**ExampleUser** • Seviye 7',
    color: '#10B981',
    fields: [
      { name: 'XP', value: '2.480 / 3.000', inline: true },
      { name: 'Sıralama', value: '#3', inline: true },
      { name: 'Mesaj', value: '1.204', inline: true },
    ],
    footer: 'LD Chat • level bot',
  };
}

async function handleCommand(event) {
  const content = String(event.content || '').trim();
  if (!content.startsWith('/')) return;
  const [rawName, ...rest] = content.slice(1).split(/\s+/);
  const name = rawName.toLowerCase();
  const channelId = event.channel_id;
  const started = Date.now();

  if (event.author_is_bot || event.author_id === event.bot_id) return;

  try {
    if (name === 'ping') {
      await sendMessage(channelId, {
        content: `🏓 Pong! **${Date.now() - started} ms**`,
      });
      return;
    }

    if (name === 'rank') {
      await sendMessage(channelId, {
        embed: rankEmbed(),
        components: [
          {
            buttons: [
              { custom_id: `rank:refresh:${Date.now()}`, label: 'Yenile', style: 'primary' },
              { custom_id: 'rank:help', label: 'Nasıl çalışır?', style: 'secondary' },
            ],
          },
        ],
      });
      return;
    }

    if (name === 'clear') {
      const count = Number.parseInt(rest[0] || '1', 10);
      await api(`/bot/channels/${channelId}/messages/${event.message_id}`, { method: 'DELETE' });
      const note = await sendMessage(channelId, {
        content: count > 1
          ? `🧹 ${count} mesaj temizlendi (yalnızca bot mesajlarını silebilir).`
          : '🧹 Komut mesajı silindi.',
      });
      setTimeout(() => {
        api(`/bot/channels/${channelId}/messages/${note.id}`, { method: 'DELETE' }).catch(() => {});
      }, 3000);
      return;
    }
  } catch (err) {
    console.warn('[bot] komut hatası:', err.message);
  }
}

async function handleInteraction(event) {
  const customId = event.custom_id || '';
  const interactionId = event.interaction_id;
  if (!interactionId) return;
  try {
    await api(`/bot/interactions/${interactionId}/reply`, {
      method: 'POST',
      body: JSON.stringify({
        embed: customId.startsWith('rank:')
          ? {
              ...rankEmbed(),
              title: 'Seviye Kartı • yenilendi',
              footer: `LD Chat • ${new Date().toLocaleTimeString('tr-TR')}`,
            }
          : { title: 'Yardım', description: '`/rank` seviye kartını, `/clear` mesaj temizliğini gösterir.', color: '#10B981' },
      }),
    });
  } catch (err) {
    console.warn('[bot] etkileşim yanıtı hatası:', err.message);
  }
}

async function gatewayLoop() {
  let cursor = 0;
  for (;;) {
    try {
      // No cursor on the first connect: the gateway starts at "now" so a
      // restart cannot replay old SLASH_COMMAND events (which are NOT
      // idempotent — a replayed /clear would purge the channel again).
      // Reconnects inside this process resume from the last seen event id.
      const streamUrl = cursor > 0
        ? `${API}/bot/events/stream?after=${cursor}`
        : `${API}/bot/events/stream`;
      const res = await fetch(streamUrl, {
        headers: { Authorization: `Bot ${TOKEN}`, Accept: 'text/event-stream' },
      });
      if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);

      console.log('[bot] gateway bağlandı');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = 'message';
      let dataLines = [];

      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).replace(/\r$/, '');
          buffer = buffer.slice(index + 1);
          if (line === '') {
            if (dataLines.length > 0) {
              const raw = dataLines.join('\n');
              dataLines = [];
              let payload = null;
              try { payload = JSON.parse(raw); } catch { /* ignore */ }
              if (payload && typeof payload.id === 'number') cursor = payload.id;
              const type = payload?.event_type || currentEvent;
              const body = payload?.payload || payload;
              if (type === 'READY') {
                console.log('[bot] READY', body?.servers?.length ?? 0, 'sunucu');
                // Slash commands only reach bots installed with USE_SLASH_COMMANDS
                // (bit 512). Say so loudly instead of failing silently later.
                const missing = (body?.servers ?? []).filter(
                  (server) => (Number(server?.permissions ?? 0) & 512) === 0,
                );
                if (missing.length > 0) {
                  console.warn(
                    '[bot] uyarı: şu sunucularda USE_SLASH_COMMANDS (512) izni yok, /clear ulaşmaz:',
                    missing.map((server) => server.server_id).join(', '),
                  );
                }
              } else if (type === 'MESSAGE_CREATE') {
                await handleCommand({ ...body, bot_id: body?.bot_id });
              } else if (type === 'SLASH_COMMAND') {
                await handleSlashCommand(body);
              } else if (type === 'INTERACTION_CREATE') {
                await handleInteraction(body);
              }
            }
            currentEvent = 'message';
            continue;
          }
          if (line.startsWith(':')) continue;
          if (line.startsWith('event:')) currentEvent = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
        }
      }
    } catch (err) {
      console.warn('[bot] gateway koptu:', err.message, '— 5 sn sonra tekrar');
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

console.log('[bot] başlatılıyor…');
await registerCommands().catch((err) => console.warn('[bot] komut kaydı başarısız:', err.message));
await gatewayLoop();
