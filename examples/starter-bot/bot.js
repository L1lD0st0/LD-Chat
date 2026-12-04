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
    options: [{ name: 'adet', description: 'Silinecek mesaj sayısı', type: 'integer', required: false }],
  },
];

async function registerCommands() {
  await api('/bot/commands', {
    method: 'PUT',
    body: JSON.stringify({ serverId: SERVER_ID, commands }),
  });
  console.log('[bot] komutlar kaydedildi:', commands.map((c) => `/${c.name}`).join(', '));
}

function sendMessage(channelId, payload) {
  return api(`/bot/channels/${channelId}/messages`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

function rankEmbed() {
  return {
    title: 'Seviye Kartı',
    description: '**LilDosto** • Seviye 7',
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
      const res = await fetch(`${API}/bot/events/stream?after=${cursor}`, {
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
              if (type === 'READY') console.log('[bot] READY', body?.servers?.length ?? 0, 'sunucu');
              else if (type === 'MESSAGE_CREATE') await handleCommand({ ...body, bot_id: body?.bot_id });
              else if (type === 'INTERACTION_CREATE') await handleInteraction(body);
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
