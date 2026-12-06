# LD Chat Starter Bot

Minimal bot: `/ping`, `/rank` (embed + butonlar), `/clear` (moderasyon). REST + SSE gateway, sıfır bağımlılık (Node 18+).

```bash
BOT_TOKEN=<oluştururken aldığın token> SERVER_ID=<sunucu id> LDCHAT_API_URL=https://your-supabase-instance.example.com/functions/v1/bot-api node bot.js
```

Gerekli izinler: SEND_MESSAGES, USE_SLASH_COMMANDS, MANAGE_MESSAGES (sadece `/clear`).
