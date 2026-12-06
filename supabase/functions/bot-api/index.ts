// LD Chat :: bot-api — Deno Edge Function (control plane)
//
// One function, many routes. The router is the request path *after* `/bot-api`:
//   https://<project>.supabase.co/functions/v1/bot-api/bot/me  ->  /bot/me
//
// AUTH (two kinds, per request):
//   * `Authorization: Bot <raw token>` — bot credential. The raw token is
//     SHA-256 hashed here and matched against `bot_tokens.token_hash`. Only the
//     hash is ever stored; a plaintext token never touches the database.
//   * `Authorization: Bearer <jwt>`  — a human, verified with Supabase Auth via
//     an anon-key client (RLS stays the enforcement point for human reads).
//
// Bots always run through this function with the service role, so every bot
// permission check lives HERE and is derived from `server_bots.permissions`.
//
// SECURITY RULES:
//   * Tokens, token hashes and JWTs are never logged or echoed in errors.
//   * Bot replies are plaintext by design (no human key to encrypt to): they are
//     written into `messages.content` with `author_is_bot = true` and the
//     ciphertext/iv sentinels the NOT NULL E2EE checks require.
//   * Every mutation is a best-effort `bot_events` insert; a failed event insert
//     never fails the mutation itself.
//
// Routes: see ROUTES.md of the bots migration / the table in the task report.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

type Db = ReturnType<typeof createClient>;

// ---------------------------------------------------------------------------
// Env
// ---------------------------------------------------------------------------
const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const LIVEKIT_API_KEY = (Deno.env.get("LIVEKIT_API_KEY") ?? "").trim();
const LIVEKIT_API_SECRET = (Deno.env.get("LIVEKIT_API_SECRET") ?? "").trim();
const RAW_LIVEKIT_URL = (Deno.env.get("LIVEKIT_URL") ?? "").trim();

// ---------------------------------------------------------------------------
// LiveKit helpers — bot voice rooms.
//
// The bot process never sees the LiveKit API secret. This function mints a
// room-scoped publish-only token for the bot and uses a short-lived admin token
// only for RoomService calls (list/remove participant).
// ---------------------------------------------------------------------------

function livekitHttpBase(): string | null {
  if (!RAW_LIVEKIT_URL) return null;
  const raw = RAW_LIVEKIT_URL.replace(/\/+$/, "");
  if (raw.startsWith("wss://")) return `https://${raw.slice("wss://".length)}`;
  if (raw.startsWith("ws://")) return `http://${raw.slice("ws://".length)}`;
  if (raw.startsWith("https://") || raw.startsWith("http://")) return raw;
  return `https://${raw}`;
}

function livekitClientUrl(): string | null {
  const base = livekitHttpBase();
  if (!base) return null;
  return base.replace(/^https:\/\//, "wss://").replace(/^http:\/\//, "ws://");
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlEncodeJson(value: unknown): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
}

async function signLivekitJwt(claims: Record<string, unknown>): Promise<string> {
  const header = base64UrlEncodeJson({ alg: "HS256", typ: "JWT" });
  const payload = base64UrlEncodeJson(claims);
  const signingInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(LIVEKIT_API_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

async function livekitAdminToken(room?: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return signLivekitJwt({
    iss: LIVEKIT_API_KEY,
    sub: "ld-bot-api",
    nbf: now - 10,
    exp: now + 600,
    video: {
      roomList: true,
      roomAdmin: true,
      ...(room ? { room } : {}),
    },
  });
}

async function livekitRoomService<T>(
  method: "ListRooms" | "ListParticipants" | "RemoveParticipant",
  body: Record<string, unknown>,
): Promise<T> {
  const base = livekitHttpBase();
  if (!base) throw new Error("livekit_not_configured");
  const room = typeof body.room === "string" ? body.room : undefined;
  const token = await livekitAdminToken(room);
  const response = await fetch(`${base}/twirp/livekit.RoomService/${method}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (!response.ok) {
    console.error(`[bot-api] livekit ${method} status=${response.status}`);
    throw new Error(`livekit_${method}_${response.status}`);
  }
  return parsed as T;
}

interface LivekitRoom {
  name?: string;
  num_participants?: number;
}

interface LivekitParticipant {
  identity?: string;
  name?: string;
}

interface VoiceChannelRow {
  id: string;
  space_id: string | null;
  channel_type: string;
}

async function channelForVoice(
  db: Db,
  channelId: string,
  serverId: string,
): Promise<VoiceChannelRow | null> {
  const { data } = await db
    .from("channels")
    .select("id, space_id, channel_type")
    .eq("id", channelId)
    .eq("space_id", serverId)
    .eq("channel_type", "voice")
    .maybeSingle();
  return (data as VoiceChannelRow | null) ?? null;
}

async function livekitUserChannel(
  db: Db,
  serverId: string,
  userId: string,
): Promise<VoiceChannelRow | null> {
  const rooms = await livekitRoomService<{ rooms?: LivekitRoom[] }>("ListRooms", {});
  const channelIds = (rooms.rooms ?? [])
    .map((room) => (typeof room.name === "string" && room.name.startsWith("channel-") ? room.name.slice(8) : null))
    .filter((id): id is string => Boolean(id));
  if (channelIds.length === 0) return null;

  const { data: channels } = await db
    .from("channels")
    .select("id, space_id, channel_type")
    .in("id", channelIds)
    .eq("space_id", serverId)
    .eq("channel_type", "voice");

  for (const channel of (channels ?? []) as VoiceChannelRow[]) {
    const roomName = `channel-${channel.id}`;
    const participants = await livekitRoomService<{ participants?: LivekitParticipant[] }>(
      "ListParticipants",
      { room: roomName },
    );
    if ((participants.participants ?? []).some((p) => p.identity === userId)) {
      return channel;
    }
  }
  return null;
}

async function botVoiceJoin(db: Db, bot: BotContext, req: Request): Promise<Response> {
  if (!LIVEKIT_API_KEY || !LIVEKIT_API_SECRET || !livekitHttpBase()) {
    return fail(503, "livekit_not_configured", req);
  }

  const body = await readJson(req);
  if (!body) return fail(400, "invalid_body", req);
  const serverId = asString(body.server_id ?? body.serverId);
  const userId = asString(body.user_id ?? body.userId);
  const channelId = asString(body.channel_id ?? body.channelId);

  if (!isUuid(serverId)) return fail(400, "invalid_server_id", req);
  if (!isUuid(userId)) return fail(400, "invalid_user_id", req);
  if (channelId !== null && !isUuid(channelId)) return fail(400, "invalid_channel_id", req);

  if (!hasPermission(bot, serverId, BOT_PERMISSIONS.CONNECT_VOICE)) {
    return fail(403, "missing_connect_voice", req);
  }
  if (!hasPermission(bot, serverId, BOT_PERMISSIONS.SPEAK_VOICE)) {
    return fail(403, "missing_speak_voice", req);
  }
  if (!(await isServerMember(db, serverId, userId))) {
    return fail(404, "member_not_found", req);
  }

  let channel: VoiceChannelRow | null = null;
  try {
    if (channelId) {
      channel = await channelForVoice(db, channelId, serverId);
      if (!channel) return fail(404, "voice_channel_not_found", req);
      const participants = await livekitRoomService<{ participants?: LivekitParticipant[] }>(
        "ListParticipants",
        { room: `channel-${channel.id}` },
      );
      if (!(participants.participants ?? []).some((p) => p.identity === userId)) {
        return fail(400, "user_not_in_voice", req, { message: "Kullanıcı bir ses kanalında değil" });
      }
    } else {
      channel = await livekitUserChannel(db, serverId, userId);
      if (!channel) {
        return fail(400, "user_not_in_voice", req, { message: "Kullanıcı bir ses kanalında değil" });
      }
    }
  } catch (error) {
    console.error(`[bot-api] voice room lookup failed code=${error instanceof Error ? error.message : "unknown"}`);
    return fail(502, "livekit_unavailable", req);
  }

  if (!channel) {
    return fail(400, "user_not_in_voice", req, { message: "Kullanıcı bir ses kanalında değil" });
  }

  const roomName = `channel-${channel.id}`;
  const identity = `bot:${bot.id}`;
  const now = Math.floor(Date.now() / 1000);
  let token: string;
  try {
    token = await signLivekitJwt({
      iss: LIVEKIT_API_KEY,
      sub: identity,
      name: bot.display_name || bot.username,
      nbf: now - 10,
      exp: now + 2 * 60 * 60,
      metadata: JSON.stringify({ bot_id: bot.id, is_bot: true }),
      video: {
        room: roomName,
        roomJoin: true,
        canPublish: true,
        canSubscribe: false,
        canPublishData: false,
      },
    });
  } catch (error) {
    console.error(`[bot-api] livekit token mint failed code=${error instanceof Error ? error.message : "unknown"}`);
    return fail(500, "livekit_token_failed", req);
  }

  log(`voice join server=${serverId} channel=${channel.id} bot=${bot.id} user=${userId}`);
  return json(
    {
      livekitUrl: livekitClientUrl(),
      token,
      roomName,
      channelId: channel.id,
    },
    200,
    req,
  );
}

async function botVoiceLeave(db: Db, bot: BotContext, req: Request): Promise<Response> {
  if (!LIVEKIT_API_KEY || !LIVEKIT_API_SECRET || !livekitHttpBase()) {
    return fail(503, "livekit_not_configured", req);
  }

  const body = (await readJson(req)) ?? {};
  const serverId = asString(body.server_id ?? body.serverId);
  const channelId = asString(body.channel_id ?? body.channelId);
  if (!isUuid(serverId)) return fail(400, "invalid_server_id", req);
  if (channelId !== null && !isUuid(channelId)) return fail(400, "invalid_channel_id", req);
  if (!hasPermission(bot, serverId, BOT_PERMISSIONS.CONNECT_VOICE)) {
    return fail(403, "missing_connect_voice", req);
  }

  const identity = `bot:${bot.id}`;
  const rooms: string[] = [];

  try {
    if (channelId) {
      const channel = await channelForVoice(db, channelId, serverId);
      if (!channel) return fail(404, "voice_channel_not_found", req);
      rooms.push(`channel-${channel.id}`);
    } else {
      const listed = await livekitRoomService<{ rooms?: LivekitRoom[] }>("ListRooms", {});
      const channelIds = (listed.rooms ?? [])
        .map((room) => (typeof room.name === "string" && room.name.startsWith("channel-") ? room.name.slice(8) : null))
        .filter((id): id is string => Boolean(id));
      if (channelIds.length > 0) {
        const { data: channels } = await db
          .from("channels")
          .select("id")
          .in("id", channelIds)
          .eq("space_id", serverId)
          .eq("channel_type", "voice");
        for (const channel of channels ?? []) rooms.push(`channel-${channel.id}`);
      }
    }

    for (const room of rooms) {
      try {
        await livekitRoomService("RemoveParticipant", { room, identity });
      } catch (error) {
        // The bot may already have disconnected; cleanup must stay idempotent.
        console.error(`[bot-api] voice remove skipped room=${room} code=${error instanceof Error ? error.message : "unknown"}`);
      }
    }
  } catch (error) {
    console.error(`[bot-api] voice leave failed code=${error instanceof Error ? error.message : "unknown"}`);
    return fail(502, "livekit_unavailable", req);
  }

  log(`voice leave server=${serverId} bot=${bot.id} rooms=${rooms.length}`);
  return json({ ok: true, rooms }, 200, req);
}


// ---------------------------------------------------------------------------
// Permission bitmask — mirrors the SQL comment in
// supabase/migrations/20260901000000_bots_platform.sql. Keep both in sync.
// ---------------------------------------------------------------------------
const BOT_PERMISSIONS = {
  READ_MESSAGES: 1 << 0, // 1
  SEND_MESSAGES: 1 << 1, // 2
  MANAGE_MESSAGES: 1 << 2, // 4
  KICK_MEMBERS: 1 << 3, // 8
  BAN_MEMBERS: 1 << 4, // 16
  TIMEOUT_MEMBERS: 1 << 5, // 32
  MANAGE_ROLES: 1 << 6, // 64
  CONNECT_VOICE: 1 << 7, // 128
  SPEAK_VOICE: 1 << 8, // 256
  USE_SLASH_COMMANDS: 1 << 9, // 512
} as const;

const ALL_PERMISSIONS = Object.values(BOT_PERMISSIONS).reduce((a, b) => a | b, 0);

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------
const MAX_CONTENT_CHARS = 4000; // same cap the desktop client enforces
const MAX_JSON_CHARS = 32_768; // embed / components / payload blobs
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 5_000;
const STREAM_POLL_MS = 1_500;
const STREAM_PING_MS = 25_000;
const STREAM_MAX_MS = 240_000; // stay well inside the edge runtime wall clock
const EVENTS_PAGE_MAX = 200;
const EVENTS_PAGE_DEFAULT = 50;
const COMMAND_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Bot profile editing (PATCH /bots/:botId/profile). Avatar/banner are stored in
// `users.avatar_hash` / `users.banner_hash` as absolute URLs (the desktop client
// renders http(s)/data: values directly — see Avatar.svelte / BannerImage.svelte),
// exactly like a human profile that was set from a GIF or an uploaded image.
const MAX_BOT_DISPLAY_NAME = 64;
const MAX_BOT_DESCRIPTION = 500;
const MAX_BOT_IMAGE_BYTES = 400 * 1024; // decoded bytes, per image field
// Both images at the cap is ~1 MB of base64 JSON; reject pathological bodies
// before req.json() ever buffers them.
const MAX_PROFILE_BODY_BYTES = 4 * 1024 * 1024;

// Only the exact mime types the client can produce (canvas JPEG/WebP, picked
// GIFs) and PNG. `data:` payloads are base64 text, never a URL to fetch.
const DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]*={0,2})$/i;

// Purge (POST /bot/channels/:channelId/purge). A single call is bounded so one
// request can never walk a whole channel: batches of PURGE_BATCH_SIZE up to
// PURGE_MAX_PER_CALL rows. `all` means "keep looping until empty or the cap".
const PURGE_DEFAULT_COUNT = 20;
const PURGE_MAX_PER_CALL = 500;
const PURGE_BATCH_SIZE = 100;

// Commands whose effect is destructive: the caller must be a server admin/owner
// OR hold the role permission `manage_messages`. Everything else only needs
// membership (sending a slash command is harmless by itself).
const DESTRUCTIVE_COMMANDS = new Set(["clear", "purge", "nuke"]);

// messages.ciphertext / messages.iv are `text not null check (<> '')`.
// Bot rows are plaintext, so they carry this sentinel instead of real
// ciphertext and keep crypto_meta NULL — nothing can mistake them for E2EE.
const BOT_CRYPTO_SENTINEL = "bot-plaintext";

// ---------------------------------------------------------------------------
// CORS (same origin allow-list style as deliver-message / livekit-token)
// ---------------------------------------------------------------------------
const ALLOWED_ORIGINS = [
  "https://veilanon.com",
  "http://localhost:1420",
  "http://tauri.localhost",
  "https://tauri.localhost",
  "tauri://localhost",
];

function getAllowedOrigin(req: Request): string {
  const origin = req.headers.get("origin") ?? "";
  return ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
}

function corsHeaders(req?: Request): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": req ? getAllowedOrigin(req) : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Max-Age": "86400",
  };
}

function json(body: unknown, status = 200, req?: Request): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(req) },
  });
}

function fail(status: number, error: string, req?: Request, extra?: Record<string, unknown>): Response {
  return json({ error, ...(extra ?? {}) }, status, req);
}

function log(message: string): void {
  console.log(`[bot-api] ${message}`);
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function nowIso(): string {
  return new Date().toISOString();
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return `ldb_${hex}`; // 64 hex chars, prefix only for readability in logs
}

function randomSuffix(length: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  let hex = "";
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, "0");
  return hex;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/**
 * `/clear 20` arrives as `args` from the client: named options
 * (`{ adet: 20 }`), a bare number/string, an array, or free text. The server
 * fallback purge must be bounded exactly like the Bot-token endpoint.
 */
function slashPurgeCount(value: unknown): number {
  const asCount = (candidate: unknown): number | null => {
    if (candidate === undefined || candidate === null || candidate === "") return null;
    const n = typeof candidate === "number" ? candidate : Number(candidate);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  };
  const direct = asCount(value);
  if (direct !== null) return Math.min(PURGE_MAX_PER_CALL, Math.max(1, direct));
  if (Array.isArray(value)) {
    for (const entry of value) {
      const n = asCount(entry);
      if (n !== null) return Math.min(PURGE_MAX_PER_CALL, Math.max(1, n));
    }
    return PURGE_DEFAULT_COUNT;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["adet", "count", "amount", "limit", "number"]) {
      const n = asCount(record[key]);
      if (n !== null) return Math.min(PURGE_MAX_PER_CALL, Math.max(1, n));
    }
    for (const entry of Object.values(record)) {
      const n = asCount(entry);
      if (n !== null) return Math.min(PURGE_MAX_PER_CALL, Math.max(1, n));
    }
  }
  return PURGE_DEFAULT_COUNT;
}

// JSON blob guard: must be an object/array, serializable, under the size cap.
function parseJsonBlob(value: unknown): { ok: true; value: unknown } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "object") return { ok: false };
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return { ok: false };
  }
  if (serialized.length > MAX_JSON_CHARS) return { ok: false };
  return { ok: true, value };
}

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

// Some endpoints accept a bare JSON array (PUT /bot/commands), so they cannot
// use the object-only reader above.
async function readJsonAny(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return undefined;
  }
}

async function serviceDb(): Promise<Db> {
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

// ---------------------------------------------------------------------------
// Bot profile values
// ---------------------------------------------------------------------------
/** Decoded byte length of a base64 payload (no atob: payloads can be large). */
function base64ByteLength(payload: string): number {
  const clean = payload.replace(/\s+/g, "");
  if (clean.length === 0) return 0;
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.floor((clean.length * 3) / 4) - padding;
}

type BotImageField = "avatar" | "banner";
type BotImageResult =
  | { ok: true; value: string | null }
  | { ok: false; error: string; tooLarge: boolean };

/**
 * Validates an avatar/banner value: `null` (or an empty string) clears it,
 * otherwise it must be an absolute http(s) URL or a base64 `data:image/...`
 * URL of an allowed type and at most MAX_BOT_IMAGE_BYTES decoded.
 */
function normalizeBotImage(value: unknown, field: BotImageField): BotImageResult {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "string") {
    return { ok: false, error: `invalid_${field}_url`, tooLarge: false };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return { ok: true, value: null };

  const dataMatch = DATA_IMAGE_RE.exec(trimmed);
  if (dataMatch) {
    const bytes = base64ByteLength(dataMatch[2] ?? "");
    if (bytes === 0) return { ok: false, error: `invalid_${field}_url`, tooLarge: false };
    if (bytes > MAX_BOT_IMAGE_BYTES) {
      return { ok: false, error: "payload_too_large", tooLarge: true };
    }
    return { ok: true, value: trimmed };
  }

  // Everything else must be a plain absolute http(s) URL: no blob:, file:,
  // relative paths or whitespace, which the renderer could not load anyway.
  if (!/^https?:\/\//i.test(trimmed) || /\s/.test(trimmed)) {
    return { ok: false, error: `invalid_${field}_url`, tooLarge: false };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `invalid_${field}_url`, tooLarge: false };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: `invalid_${field}_url`, tooLarge: false };
  }
  if (trimmed.length > MAX_BOT_IMAGE_BYTES) {
    return { ok: false, error: "payload_too_large", tooLarge: true };
  }
  return { ok: true, value: trimmed };
}

/** The empty representation used by `users.avatar_hash` / `banner_hash`. */
function storedImage(value: string | null): string {
  return value ?? "";
}

function presentImage(value: unknown): string | null {
  const raw = asString(value)?.trim() ?? "";
  return raw.length > 0 ? raw : null;
}

/**
 * One bot shape for every human-facing payload (`GET /bots/mine`,
 * `PATCH /bots/:id/profile`, bot create). Snake_case DB columns are mirrored to
 * camelCase, so the desktop normalizer and any raw consumer agree.
 */
function botProfilePayload(row: Record<string, unknown>): Record<string, unknown> {
  const description = row.bot_description ?? null;
  const avatarHash = presentImage(row.avatar_hash);
  const bannerHash = presentImage(row.banner_hash);
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name ?? null,
    displayName: row.display_name ?? null,
    bot_description: description,
    botDescription: description,
    description,
    avatar_hash: avatarHash,
    avatarHash,
    banner_hash: bannerHash,
    bannerHash,
    created_at: row.created_at ?? null,
    createdAt: row.created_at ?? null,
  };
}

// ---------------------------------------------------------------------------
// Auth contexts
// ---------------------------------------------------------------------------
interface BotServer {
  server_id: string;
  permissions: number;
}

interface BotContext {
  id: string;
  username: string;
  display_name: string;
  bot_description: string | null;
  avatar_hash: string | null;
  banner_hash: string | null;
  owner_id: string | null;
  token_id: string;
  servers: BotServer[];
}

interface UserContext {
  id: string;
  client: Db; // anon-key client carrying the caller's JWT (RLS applies)
}

type BotAuth = { ok: true; bot: BotContext } | { ok: false; response: Response };
type UserAuth = { ok: true; user: UserContext } | { ok: false; response: Response };

function bearerOf(req: Request): string | null {
  const header = (req.headers.get("Authorization") ?? "").trim();
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : null;
}

function botTokenOf(req: Request): string | null {
  const header = (req.headers.get("Authorization") ?? "").trim();
  const match = /^Bot\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : null;
}

async function authenticateBot(db: Db, req: Request): Promise<BotAuth> {
  const raw = botTokenOf(req);
  if (!raw) return { ok: false, response: fail(401, "unauthorized", req) };

  const tokenHash = await sha256Hex(raw);
  const { data: tokenRow, error: tokenError } = await db
    .from("bot_tokens")
    .select("id, bot_user_id, revoked_at")
    .eq("token_hash", tokenHash)
    .is("revoked_at", null)
    .maybeSingle();

  if (tokenError) {
    console.error(`[bot-api] token lookup failed: ${tokenError.code ?? "unknown"}`);
    return { ok: false, response: fail(500, "token_lookup_failed", req) };
  }
  if (!tokenRow) return { ok: false, response: fail(401, "invalid_token", req) };

  const { data: userRow, error: userError } = await db
    .from("users")
    .select("id, username, display_name, bot_description, avatar_hash, banner_hash, bot_owner_id, is_bot")
    .eq("id", tokenRow.bot_user_id)
    .maybeSingle();

  if (userError) {
    console.error(`[bot-api] bot user lookup failed: ${userError.code ?? "unknown"}`);
    return { ok: false, response: fail(500, "bot_lookup_failed", req) };
  }
  if (!userRow || !userRow.is_bot) {
    return { ok: false, response: fail(401, "invalid_token", req) };
  }

  const { data: installs, error: installError } = await db
    .from("server_bots")
    .select("server_id, permissions")
    .eq("bot_user_id", userRow.id);

  if (installError) {
    console.error(`[bot-api] install lookup failed: ${installError.code ?? "unknown"}`);
    return { ok: false, response: fail(500, "install_lookup_failed", req) };
  }

  // Touch last_used_at, best effort (a read-only replica or a transient write
  // error must not break authentication).
  const { error: touchError } = await db
    .from("bot_tokens")
    .update({ last_used_at: nowIso() })
    .eq("id", tokenRow.id);
  if (touchError) log(`last_used_at update skipped code=${touchError.code ?? "unknown"}`);

  return {
    ok: true,
    bot: {
      id: userRow.id,
      username: userRow.username,
      display_name: userRow.display_name,
      bot_description: userRow.bot_description ?? null,
      avatar_hash: userRow.avatar_hash ?? null,
      banner_hash: userRow.banner_hash ?? null,
      owner_id: userRow.bot_owner_id ?? null,
      token_id: tokenRow.id,
      servers: (installs ?? []).map((row) => ({
        server_id: row.server_id,
        permissions: Number(row.permissions ?? 0),
      })),
    },
  };
}

async function authenticateUser(req: Request): Promise<UserAuth> {
  const jwt = bearerOf(req);
  if (!jwt) return { ok: false, response: fail(401, "unauthorized", req) };

  const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Pass the JWT explicitly: with persistSession disabled there is no stored
  // session, so getUser() without an argument would never see the caller.
  const { data: { user }, error } = await client.auth.getUser(jwt);
  if (error || !user) return { ok: false, response: fail(401, "unauthorized", req) };

  return { ok: true, user: { id: user.id, client } };
}

// ---------------------------------------------------------------------------
// Permission checks
// ---------------------------------------------------------------------------
function hasPermission(bot: BotContext, serverId: string, bit: number): boolean {
  const install = bot.servers.find((row) => row.server_id === serverId);
  if (!install) return false;
  return (install.permissions & bit) !== 0;
}

function serverIds(bot: BotContext): string[] {
  return bot.servers.map((row) => row.server_id);
}

async function isServerAdmin(db: Db, serverId: string, userId: string): Promise<boolean> {
  const { data: space } = await db
    .from("spaces")
    .select("id, owner_id")
    .eq("id", serverId)
    .maybeSingle();
  if (!space) return false;
  if (space.owner_id === userId) return true;

  const { data: memberRoles } = await db
    .from("role_members")
    .select("role_id")
    .eq("space_id", serverId)
    .eq("user_id", userId);

  const roleIds = (memberRoles ?? []).map((row) => row.role_id);
  if (roleIds.length === 0) return false;

  const { data: roles } = await db
    .from("roles")
    .select("id, name, permissions")
    .in("id", roleIds);

  for (const role of roles ?? []) {
    const name = String(role.name ?? "").toLowerCase();
    if (name.startsWith("admin") || name.startsWith("owner") || name.startsWith("moderator")) {
      return true;
    }
    const permissions = role.permissions as unknown;
    if (permissions && typeof permissions === "object" && !Array.isArray(permissions)) {
      if ((permissions as Record<string, unknown>).administrator === true) return true;
    }
    if (typeof permissions === "number" && (permissions & BOT_PERMISSIONS.MANAGE_ROLES) !== 0) {
      return true;
    }
  }

  return false;
}

async function isServerMember(db: Db, serverId: string, userId: string): Promise<boolean> {
  const { data } = await db
    .from("memberships")
    .select("space_id")
    .eq("space_id", serverId)
    .eq("user_id", userId)
    .maybeSingle();
  return Boolean(data);
}

// `roles.permissions` is stored in one of three shapes depending on who wrote
// it: the canonical JSON object (`{ "manageMessages": true }`), the legacy array
// of ids (`["manage_messages"]`), or a numeric bitmask on very old installs.
// Normalize all of them to snake_case permission ids.
function rolePermissionIds(value: unknown): string[] {
  const key = (raw: string): string =>
    raw.replace(/([a-z0-9])([A-Z])/g, "$1_$2").trim().toLowerCase();

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        return rolePermissionIds(JSON.parse(trimmed));
      } catch {
        return [];
      }
    }
    return trimmed.split(",").map(key).filter(Boolean);
  }
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string").map(key);
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .filter(([, enabled]) => enabled === true)
      .map(([name]) => key(name));
  }
  // Numeric bitmask roles have no stable mapping to permission ids here; role
  // names (admin*/owner*/moderator*) and `isServerAdmin` still cover them.
  return [];
}

/**
 * Server-role permission check for a human: owner, an admin/owner/moderator
 * role name, the `administrator` permission, or the exact permission id.
 * Used to gate destructive slash commands (`/clear`) without requiring a
 * server-admin role specifically.
 */
async function hasServerPermission(
  db: Db,
  serverId: string,
  userId: string,
  permission: string,
): Promise<boolean> {
  const { data: space } = await db
    .from("spaces")
    .select("id, owner_id")
    .eq("id", serverId)
    .maybeSingle();
  if (!space) return false;
  if (space.owner_id === userId) return true;

  const { data: memberRoles } = await db
    .from("role_members")
    .select("role_id")
    .eq("space_id", serverId)
    .eq("user_id", userId);

  const roleIds = (memberRoles ?? []).map((row) => row.role_id);
  if (roleIds.length === 0) return false;

  const { data: roles } = await db
    .from("roles")
    .select("id, name, permissions")
    .in("id", roleIds);

  for (const role of roles ?? []) {
    const name = String(role.name ?? "").toLowerCase();
    if (name.startsWith("admin") || name.startsWith("owner") || name.startsWith("moderator")) {
      return true;
    }
    const ids = rolePermissionIds(role.permissions);
    if (ids.includes("administrator") || ids.includes(permission)) return true;
  }

  return false;
}

// ---------------------------------------------------------------------------
// Rate limiting — 5 requests / 5 s per bot+channel, in-memory per isolate.
// `bot_rate_limits` in SQL is the durable/multi-isolate alternative; this keeps
// the hot path allocation-free and is enough for a single gateway worker.
// ---------------------------------------------------------------------------
const rateBuckets = new Map<string, number[]>();

function rateLimit(botId: string, scope: string): { retryAfter: number } | null {
  const key = `${botId}:${scope}`;
  const now = Date.now();
  const hits = (rateBuckets.get(key) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);

  if (hits.length >= RATE_LIMIT_MAX) {
    const retryAfterMs = RATE_LIMIT_WINDOW_MS - (now - hits[0]);
    rateBuckets.set(key, hits);
    return { retryAfter: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
  }

  hits.push(now);
  rateBuckets.set(key, hits);

  // Bounded map: drop stale keys instead of growing forever.
  if (rateBuckets.size > 2000) {
    for (const [candidate, timestamps] of rateBuckets) {
      if (!timestamps.some((t) => now - t < RATE_LIMIT_WINDOW_MS)) rateBuckets.delete(candidate);
    }
  }
  return null;
}

function rateLimited(req: Request, retryAfter: number): Response {
  return json({ error: "rate_limited", retry_after: retryAfter }, 429, req);
}

// ---------------------------------------------------------------------------
// Events (bot_events) — append + read
// ---------------------------------------------------------------------------
interface BotEventRow {
  id: number;
  server_id: string | null;
  bot_user_id: string | null;
  event_type: string;
  payload: unknown;
  created_at: string;
}

async function emitEvent(
  db: Db,
  event: {
    server_id?: string | null;
    bot_user_id?: string | null;
    event_type: string;
    payload?: Record<string, unknown>;
  },
): Promise<void> {
  const { error } = await db.from("bot_events").insert({
    server_id: event.server_id ?? null,
    bot_user_id: event.bot_user_id ?? null,
    event_type: event.event_type,
    payload: event.payload ?? {},
  });
  if (error) log(`event insert skipped type=${event.event_type} code=${error.code ?? "unknown"}`);
}

function eventsFilter(bot: BotContext): string {
  const ids = serverIds(bot);
  if (ids.length === 0) return `bot_user_id.eq.${bot.id}`;
  return `bot_user_id.eq.${bot.id},and(bot_user_id.is.null,server_id.in.(${ids.join(",")}))`;
}

async function fetchEvents(
  db: Db,
  bot: BotContext,
  afterId: number,
  limit: number,
): Promise<BotEventRow[]> {
  const { data, error } = await db
    .from("bot_events")
    .select("id, server_id, bot_user_id, event_type, payload, created_at")
    .or(eventsFilter(bot))
    .gt("id", afterId)
    .order("id", { ascending: true })
    .limit(limit);

  if (error) {
    log(`event read failed code=${error.code ?? "unknown"}`);
    return [];
  }
  return (data ?? []) as BotEventRow[];
}

async function latestEventId(db: Db, bot: BotContext): Promise<number> {
  const { data } = await db
    .from("bot_events")
    .select("id")
    .or(eventsFilter(bot))
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ? Number(data.id) : 0;
}

// ---------------------------------------------------------------------------
// Message rows — mirror exactly what the desktop client writes to `messages`
// (src-tauri/src/commands/messages.rs) plus the bot-only plaintext columns.
// ---------------------------------------------------------------------------
interface MessageInput {
  content: string | null;
  embed: unknown;
  components: unknown;
}

function validateMessageInput(body: Record<string, unknown>): { ok: true; input: MessageInput } | { ok: false; error: string } {
  const rawContent = body.content;
  if (rawContent !== undefined && rawContent !== null && typeof rawContent !== "string") {
    return { ok: false, error: "invalid_content" };
  }
  const content = typeof rawContent === "string" ? rawContent : null;
  if (content !== null && content.length > MAX_CONTENT_CHARS) {
    return { ok: false, error: "content_too_long" };
  }

  const embed = parseJsonBlob(body.embed);
  if (!embed.ok) return { ok: false, error: "invalid_embed" };
  const components = parseJsonBlob(body.components);
  if (!components.ok) return { ok: false, error: "invalid_components" };

  const hasText = typeof content === "string" && content.trim().length > 0;
  if (!hasText && embed.value === null && components.value === null) {
    return { ok: false, error: "empty_message" };
  }

  return { ok: true, input: { content: hasText ? content : null, embed: embed.value, components: components.value } };
}

function botMessageRow(
  botId: string,
  channelId: string,
  input: MessageInput,
): Record<string, unknown> {
  return {
    id: crypto.randomUUID(),
    channel_id: channelId,
    sender_id: botId, // human senders use their own user id
    sender_device_id: `bot:${botId}`, // text NOT NULL in the base schema
    // NOT NULL + check(<> '') E2EE columns: filled with a non-empty sentinel,
    // never real content. Plaintext lives in `content`.
    ciphertext: BOT_CRYPTO_SENTINEL,
    iv: BOT_CRYPTO_SENTINEL,
    crypto_meta: null, // bots have no E2EE metadata
    schema_version: 1,
    message_type: "text",
    status: "sent",
    content: input.content,
    embed: input.embed,
    components: input.components,
    author_is_bot: true,
    pinned: false,
    client_created_at: nowIso(),
  };
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

async function createBot(db: Db, user: UserContext, req: Request): Promise<Response> {
  const body = await readJson(req);
  if (!body) return fail(400, "invalid_body", req);

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 2 || name.length > 32) return fail(400, "invalid_name", req);
  const description = typeof body.description === "string" ? body.description.trim() : "";
  if (description.length > 512) return fail(400, "invalid_description", req);

  // Random unique username: bot-xxxx (citext column, so retry past collisions).
  let username = `bot-${randomSuffix(4)}`;
  for (let attempt = 0; attempt < 6; attempt++) {
    const candidate = `bot-${randomSuffix(4)}`;
    const { data: taken } = await db.from("users").select("id").eq("username", candidate).maybeSingle();
    if (!taken) {
      username = candidate;
      break;
    }
  }

  const botId = crypto.randomUUID();
  const { data: botRow, error: botError } = await db
    .from("users")
    .insert({
      id: botId,
      username,
      display_name: name,
      avatar_hash: "",
      is_bot: true,
      bot_owner_id: user.id,
      bot_description: description.length > 0 ? description : null,
    })
    .select("id, username, display_name, bot_description, avatar_hash, banner_hash, created_at")
    .single();

  if (botError || !botRow) {
    console.error(`[bot-api] bot create failed code=${botError?.code ?? "unknown"}`);
    return fail(500, "bot_create_failed", req);
  }

  const rawToken = randomToken();
  const { error: tokenError } = await db
    .from("bot_tokens")
    .insert({ bot_user_id: botId, token_hash: await sha256Hex(rawToken) });

  if (tokenError) {
    console.error(`[bot-api] token create failed code=${tokenError.code ?? "unknown"}`);
    // Roll the orphan bot user back so a retry starts clean.
    await db.from("users").delete().eq("id", botId);
    return fail(500, "token_create_failed", req);
  }

  await emitEvent(db, {
    bot_user_id: botId,
    event_type: "BOT_CREATE",
    payload: { bot_id: botId, owner_id: user.id },
  });

  log(`bot created id=${botId} owner=${user.id}`);
  // Raw token is returned exactly once and never stored. `description` mirrors
  // bot_description for the desktop client's normalizer.
  return json(
    {
      bot: botProfilePayload(botRow as unknown as Record<string, unknown>),
      token: rawToken,
    },
    201,
    req,
  );
}

async function listMyBots(db: Db, user: UserContext, req: Request): Promise<Response> {
  const { data: bots, error } = await db
    .from("users")
    .select("id, username, display_name, bot_description, avatar_hash, banner_hash, created_at")
    .eq("bot_owner_id", user.id)
    .eq("is_bot", true)
    .order("created_at", { ascending: false });

  if (error) return fail(500, "bot_list_failed", req);
  if (!bots || bots.length === 0) return json({ bots: [] }, 200, req);

  const { data: installs } = await db
    .from("server_bots")
    .select("server_id, bot_user_id, permissions, created_at")
    .in("bot_user_id", bots.map((row) => row.id));

  const byBot = new Map<string, Array<Record<string, unknown>>>();
  for (const install of installs ?? []) {
    const list = byBot.get(install.bot_user_id) ?? [];
    list.push({
      server_id: install.server_id,
      permissions: Number(install.permissions ?? 0),
      created_at: install.created_at,
    });
    byBot.set(install.bot_user_id, list);
  }

  // Last time any of the bot's tokens authenticated — the only "is it alive"
  // signal the schema has, shown as the last-seen dot in the settings panels.
  const { data: tokens } = await db
    .from("bot_tokens")
    .select("bot_user_id, last_used_at")
    .in("bot_user_id", bots.map((row) => row.id))
    .not("last_used_at", "is", null)
    .order("last_used_at", { ascending: false });

  const lastSeen = new Map<string, string>();
  for (const token of tokens ?? []) {
    if (!token.last_used_at) continue;
    if (!lastSeen.has(token.bot_user_id)) lastSeen.set(token.bot_user_id, token.last_used_at);
  }

  return json(
    {
      bots: bots.map((bot) => ({
        ...botProfilePayload(bot as unknown as Record<string, unknown>),
        last_used_at: lastSeen.get(bot.id) ?? null,
        lastUsedAt: lastSeen.get(bot.id) ?? null,
        servers: byBot.get(bot.id) ?? [],
      })),
    },
    200,
    req,
  );
}

/**
 * PATCH /bots/:botId/profile — the owner edits a bot's public face.
 *
 * Body (all optional, at least one): `displayName` 1–64 trimmed chars,
 * `description` ≤ 500 chars, `avatarUrl` / `bannerUrl` an absolute http(s) URL
 * or a base64 data URL (png/jpeg/webp/gif, ≤ 400 KB decoded) — `null` clears.
 * Only the provided fields are written. Ownership is re-checked on every call;
 * a bot that is not the caller's is indistinguishable from a missing one (404).
 */
async function updateBotProfile(
  db: Db,
  user: UserContext,
  botId: string,
  req: Request,
): Promise<Response> {
  if (!isUuid(botId)) return fail(400, "invalid_bot_id", req);

  const declaredLength = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_PROFILE_BODY_BYTES) {
    return fail(413, "payload_too_large", req);
  }

  const body = await readJson(req);
  if (!body) return fail(400, "invalid_body", req);

  const has = (...keys: string[]): boolean =>
    keys.some((key) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined);
  const pick = (...keys: string[]): unknown => {
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined) return body[key];
    }
    return undefined;
  };

  const patch: Record<string, unknown> = {};
  const changed: string[] = [];

  if (has("displayName", "display_name")) {
    const raw = pick("displayName", "display_name");
    if (typeof raw !== "string") return fail(400, "invalid_display_name", req);
    const displayName = raw.trim();
    if (displayName.length < 1 || displayName.length > MAX_BOT_DISPLAY_NAME) {
      return fail(400, "invalid_display_name", req);
    }
    patch.display_name = displayName;
    changed.push("display_name");
  }

  if (has("description", "botDescription", "bot_description")) {
    const raw = pick("description", "botDescription", "bot_description");
    if (raw !== null && typeof raw !== "string") return fail(400, "invalid_description", req);
    const description = (raw ?? "").trim();
    if (description.length > MAX_BOT_DESCRIPTION) return fail(400, "description_too_long", req);
    // The column is nullable; an empty description clears it like `null` does.
    patch.bot_description = description.length > 0 ? description : null;
    changed.push("description");
  }

  if (has("avatarUrl", "avatar_url")) {
    const result = normalizeBotImage(pick("avatarUrl", "avatar_url"), "avatar");
    if (!result.ok) return fail(result.tooLarge ? 413 : 400, result.error, req);
    patch.avatar_hash = storedImage(result.value);
    changed.push("avatar");
  }

  if (has("bannerUrl", "banner_url")) {
    const result = normalizeBotImage(pick("bannerUrl", "banner_url"), "banner");
    if (!result.ok) return fail(result.tooLarge ? 413 : 400, result.error, req);
    patch.banner_hash = storedImage(result.value);
    changed.push("banner");
  }

  if (changed.length === 0) return fail(400, "no_fields", req);

  const { data: botRow, error: lookupError } = await db
    .from("users")
    .select("id")
    .eq("id", botId)
    .eq("bot_owner_id", user.id)
    .eq("is_bot", true)
    .maybeSingle();
  if (lookupError) {
    console.error(`[bot-api] bot profile lookup failed code=${lookupError.code ?? "unknown"}`);
    return fail(500, "bot_lookup_failed", req);
  }
  if (!botRow) return fail(404, "bot_not_found", req);

  const { data: updated, error } = await db
    .from("users")
    .update(patch)
    .eq("id", botId)
    .select("id, username, display_name, bot_description, avatar_hash, banner_hash, created_at")
    .single();

  if (error || !updated) {
    console.error(`[bot-api] bot profile update failed code=${error?.code ?? "unknown"}`);
    return fail(500, "bot_profile_update_failed", req);
  }

  // Field names only: avatar/banner values can be hundreds of KB of data URL.
  await emitEvent(db, {
    bot_user_id: botId,
    event_type: "BOT_PROFILE_UPDATE",
    payload: { bot_id: botId, owner_id: user.id, fields: changed },
  });

  log(`bot profile updated id=${botId} owner=${user.id} fields=${changed.join(",")}`);
  return json({ bot: botProfilePayload(updated as unknown as Record<string, unknown>) }, 200, req);
}

async function resetBotToken(db: Db, user: UserContext, botId: string, req: Request): Promise<Response> {
  if (!isUuid(botId)) return fail(400, "invalid_bot_id", req);

  const { data: botRow } = await db
    .from("users")
    .select("id")
    .eq("id", botId)
    .eq("bot_owner_id", user.id)
    .eq("is_bot", true)
    .maybeSingle();
  if (!botRow) return fail(404, "bot_not_found", req);

  const { error: revokeError } = await db
    .from("bot_tokens")
    .update({ revoked_at: nowIso() })
    .eq("bot_user_id", botId)
    .is("revoked_at", null);
  if (revokeError) return fail(500, "token_revoke_failed", req);

  const rawToken = randomToken();
  const { error: tokenError } = await db
    .from("bot_tokens")
    .insert({ bot_user_id: botId, token_hash: await sha256Hex(rawToken) });
  if (tokenError) return fail(500, "token_create_failed", req);

  await emitEvent(db, {
    bot_user_id: botId,
    event_type: "BOT_TOKEN_RESET",
    payload: { bot_id: botId, owner_id: user.id },
  });

  log(`bot token reset id=${botId} owner=${user.id}`);
  return json({ bot_id: botId, token: rawToken }, 200, req);
}

/**
 * DELETE /bots/:botId — the owner destroys a bot for good.
 *
 * Rows are removed child-first so a mid-way failure leaves a bot that can still
 * be retried from the same UI, and the users row goes last. Every one of these
 * tables also cascades from `users`, but an explicit order is auditable.
 */
async function deleteBot(db: Db, user: UserContext, botId: string, req: Request): Promise<Response> {
  if (!isUuid(botId)) return fail(400, "invalid_bot_id", req);

  const { data: botRow } = await db
    .from("users")
    .select("id")
    .eq("id", botId)
    .eq("bot_owner_id", user.id)
    .eq("is_bot", true)
    .maybeSingle();
  if (!botRow) return fail(404, "bot_not_found", req);

  const ownedTables = ["bot_tokens", "server_bots", "bot_commands", "bot_interactions", "bot_events"];
  for (const table of ownedTables) {
    const { error } = await db.from(table).delete().eq("bot_user_id", botId);
    if (error) {
      console.error(`[bot-api] bot cleanup failed table=${table} code=${error.code ?? "unknown"}`);
      return fail(500, "bot_cleanup_failed", req);
    }
  }

  const { error: userError } = await db.from("users").delete().eq("id", botId);
  if (userError) {
    console.error(`[bot-api] bot delete failed code=${userError.code ?? "unknown"}`);
    return fail(500, "bot_delete_failed", req);
  }

  log(`bot deleted id=${botId} owner=${user.id}`);
  return new Response(null, { status: 204, headers: corsHeaders(req) });
}

async function inviteBot(db: Db, user: UserContext, serverId: string, req: Request): Promise<Response> {
  if (!isUuid(serverId)) return fail(400, "invalid_server_id", req);
  if (!(await isServerAdmin(db, serverId, user.id))) {
    return fail(403, "not_server_admin", req);
  }

  const body = await readJson(req);
  if (!body) return fail(400, "invalid_body", req);

  const botId = body.botId ?? body.bot_id;
  if (!isUuid(botId)) return fail(400, "invalid_bot_id", req);

  const permissionsRaw = body.permissions === undefined ? 0 : Number(body.permissions);
  if (!Number.isInteger(permissionsRaw) || permissionsRaw < 0 || permissionsRaw > ALL_PERMISSIONS) {
    return fail(400, "invalid_permissions", req);
  }

  const { data: botRow } = await db
    .from("users")
    .select("id, username, display_name, is_bot")
    .eq("id", botId)
    .eq("is_bot", true)
    .maybeSingle();
  if (!botRow) return fail(404, "bot_not_found", req);

  const { data: install, error } = await db
    .from("server_bots")
    .upsert(
      {
        server_id: serverId,
        bot_user_id: botId,
        permissions: permissionsRaw,
        added_by: user.id,
      },
      { onConflict: "server_id,bot_user_id" },
    )
    .select("server_id, bot_user_id, permissions, added_by, created_at")
    .single();

  if (error || !install) {
    console.error(`[bot-api] invite failed code=${error?.code ?? "unknown"}`);
    return fail(500, "invite_failed", req);
  }

  await emitEvent(db, {
    server_id: serverId,
    bot_user_id: botId,
    event_type: "BOT_ADD",
    payload: { server_id: serverId, bot_id: botId, added_by: user.id, permissions: permissionsRaw },
  });

  log(`bot invited server=${serverId} bot=${botId} by=${user.id}`);
  return json({ server_bot: install, bot: botRow }, 200, req);
}

async function removeBot(db: Db, user: UserContext, serverId: string, botId: string, req: Request): Promise<Response> {
  if (!isUuid(serverId)) return fail(400, "invalid_server_id", req);
  if (!isUuid(botId)) return fail(400, "invalid_bot_id", req);
  if (!(await isServerAdmin(db, serverId, user.id))) {
    return fail(403, "not_server_admin", req);
  }

  const { data: removed, error } = await db
    .from("server_bots")
    .delete()
    .eq("server_id", serverId)
    .eq("bot_user_id", botId)
    .select("server_id, bot_user_id")
    .maybeSingle();

  if (error) return fail(500, "remove_failed", req);
  if (!removed) return fail(404, "bot_not_installed", req);

  // Server-scoped commands die with the install; global ones stay.
  await db.from("bot_commands").delete().eq("bot_user_id", botId).eq("server_id", serverId);

  await emitEvent(db, {
    server_id: serverId,
    bot_user_id: botId,
    event_type: "BOT_REMOVE",
    payload: { server_id: serverId, bot_id: botId, removed_by: user.id },
  });

  log(`bot removed server=${serverId} bot=${botId} by=${user.id}`);
  return json({ ok: true }, 200, req);
}

/**
 * PATCH /servers/:serverId/bots/:botId/permissions — a server admin rewrites the
 * bitmask of an existing install. Invite also upserts, but this route never
 * creates a row, so a typo in the bot id cannot silently install anything.
 */
async function updateBotPermissions(
  db: Db,
  user: UserContext,
  serverId: string,
  botId: string,
  req: Request,
): Promise<Response> {
  if (!isUuid(serverId)) return fail(400, "invalid_server_id", req);
  if (!isUuid(botId)) return fail(400, "invalid_bot_id", req);
  if (!(await isServerAdmin(db, serverId, user.id))) {
    return fail(403, "not_server_admin", req);
  }

  const body = await readJson(req);
  if (!body) return fail(400, "invalid_body", req);

  const raw = body.permissions;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > ALL_PERMISSIONS) {
    return fail(400, "invalid_permissions", req);
  }

  const { data: install, error } = await db
    .from("server_bots")
    .update({ permissions: raw })
    .eq("server_id", serverId)
    .eq("bot_user_id", botId)
    .select("server_id, bot_user_id, permissions, added_by, created_at")
    .maybeSingle();

  if (error) {
    console.error(`[bot-api] permission update failed code=${error.code ?? "unknown"}`);
    return fail(500, "permission_update_failed", req);
  }
  if (!install) return fail(404, "bot_not_installed", req);

  await emitEvent(db, {
    server_id: serverId,
    bot_user_id: botId,
    event_type: "BOT_PERMISSIONS_UPDATE",
    payload: { server_id: serverId, bot_id: botId, permissions: raw, updated_by: user.id },
  });

  log(`bot permissions updated server=${serverId} bot=${botId} mask=${raw} by=${user.id}`);
  return json({ server_bot: install }, 200, req);
}

async function listServerCommands(db: Db, user: UserContext, serverId: string, req: Request): Promise<Response> {
  if (!isUuid(serverId)) return fail(400, "invalid_server_id", req);

  const member = await isServerMember(db, serverId, user.id);
  if (!member && !(await isServerAdmin(db, serverId, user.id))) {
    return fail(403, "not_a_member", req);
  }

  const { data: installs, error: installError } = await db
    .from("server_bots")
    .select("bot_user_id")
    .eq("server_id", serverId);
  if (installError) return fail(500, "install_lookup_failed", req);

  const botIds = (installs ?? []).map((row) => row.bot_user_id);
  if (botIds.length === 0) return json({ commands: [] }, 200, req);

  const { data: botUsers } = await db
    .from("users")
    .select("id, username, display_name")
    .in("id", botIds);

  const botNames = new Map<string, string>();
  for (const bot of botUsers ?? []) {
    botNames.set(bot.id, bot.display_name || bot.username || "Bot");
  }

  const { data: commands, error } = await db
    .from("bot_commands")
    .select("id, bot_user_id, server_id, name, description, options_json, created_at")
    .in("bot_user_id", botIds);
  if (error) return fail(500, "command_lookup_failed", req);

  // Global rows apply everywhere; a server-scoped row with the same name wins.
  const merged = new Map<string, Record<string, unknown>>();
  for (const row of commands ?? []) {
    if (row.server_id !== null && row.server_id !== serverId) continue;
    const key = `${row.bot_user_id}:${row.name}`;
    const existing = merged.get(key);
    if (!existing || row.server_id === serverId) merged.set(key, row);
  }

  return json(
    {
      commands: Array.from(merged.values()).map((row) => ({
        ...row,
        bot_name: botNames.get(String(row.bot_user_id)) ?? "Bot",
      })),
    },
    200,
    req,
  );
}

/**
 * POST /bot-command — a member invokes a slash command by typing `/name args`.
 *
 * Server channels are MLS/E2EE, so neither this function nor the bot can read
 * the message the user sent. The client sends the message normally and then
 * calls this route with the *parsed* command; it fans out one best-effort
 * `bot_events` row (`SLASH_COMMAND`) per installed bot that registered that
 * command and holds USE_SLASH_COMMANDS.
 *
 * No Bot token: the caller's JWT is the authority. Membership is required for
 * every command; destructive ones additionally need admin/owner or the
 * `manage_messages` role permission.
 */
async function dispatchBotCommand(db: Db, user: UserContext, req: Request): Promise<Response> {
  const body = await readJson(req);
  if (!body) return fail(400, "invalid_body", req);

  const pick = (...keys: string[]): unknown => {
    for (const name of keys) {
      const value = body[name];
      if (value !== undefined && value !== null) return value;
    }
    return null;
  };

  const serverId = asString(pick("server_id", "serverId"));
  const channelId = asString(pick("channel_id", "channelId"));
  const messageId = asString(pick("message_id", "messageId"));
  const rawCommand = asString(pick("command", "name"));

  if (!isUuid(serverId)) return fail(400, "invalid_server_id", req);
  if (!isUuid(channelId)) return fail(400, "invalid_channel_id", req);
  if (messageId !== null && !isUuid(messageId)) return fail(400, "invalid_message_id", req);

  const command = (rawCommand ?? "").trim().replace(/^\//, "").toLowerCase();
  if (!COMMAND_NAME_RE.test(command)) return fail(400, "invalid_command", req);

  const args = parseJsonBlob(pick("args", "options"));
  if (!args.ok) return fail(400, "invalid_args", req);

  // The channel must belong to the named server, and the caller must be there.
  const { data: channel } = await db
    .from("channels")
    .select("id, space_id")
    .eq("id", channelId)
    .maybeSingle();
  if (!channel) return fail(404, "channel_not_found", req);
  if (!channel.space_id) return fail(400, "not_a_server_channel", req);
  if (channel.space_id !== serverId) return fail(400, "channel_not_in_server", req);

  const admin = await isServerAdmin(db, serverId, user.id);
  if (!admin && !(await isServerMember(db, serverId, user.id))) {
    return fail(403, "not_a_member", req);
  }

  if (DESTRUCTIVE_COMMANDS.has(command)) {
    const canManage = admin || (await hasServerPermission(db, serverId, user.id, "manage_messages"));
    if (!canManage) return fail(403, "missing_manage_messages", req);
  }

  const noBotMessage = `Bu sunucuda /${command} komutunu kaydeden, "Slash Komutları" (512) izni olan kurulu bir bot yok.`;

  const { data: installs, error: installError } = await db
    .from("server_bots")
    .select("bot_user_id, permissions")
    .eq("server_id", serverId);
  if (installError) {
    console.error(`[bot-api] slash install lookup failed code=${installError.code ?? "unknown"}`);
    return fail(500, "install_lookup_failed", req);
  }

  const eligibleBots = new Set<string>();
  const manageBots = new Set<string>();
  for (const install of installs ?? []) {
    const permissions = Number(install.permissions ?? 0);
    if ((permissions & BOT_PERMISSIONS.USE_SLASH_COMMANDS) !== 0) {
      eligibleBots.add(install.bot_user_id);
    }
    if ((permissions & BOT_PERMISSIONS.MANAGE_MESSAGES) !== 0) {
      manageBots.add(install.bot_user_id);
    }
  }
  if (eligibleBots.size === 0) return fail(404, "no_bot_command", req, { message: noBotMessage });

  const { data: commandRows, error: commandError } = await db
    .from("bot_commands")
    .select("id, bot_user_id, server_id, name")
    .in("bot_user_id", [...eligibleBots])
    .eq("name", command);
  if (commandError) {
    console.error(`[bot-api] slash command lookup failed code=${commandError.code ?? "unknown"}`);
    return fail(500, "command_lookup_failed", req);
  }

  // Global rows apply everywhere; a server-scoped row with the same name wins.
  const targets = new Map<string, Record<string, unknown>>();
  for (const row of commandRows ?? []) {
    if (row.server_id !== null && row.server_id !== serverId) continue;
    const botId = String(row.bot_user_id);
    if (!eligibleBots.has(botId)) continue;
    const existing = targets.get(botId);
    if (!existing || row.server_id === serverId) targets.set(botId, row);
  }
  if (targets.size === 0) return fail(404, "no_bot_command", req, { message: noBotMessage });

  const { data: profile } = await db
    .from("users")
    .select("id, username, display_name")
    .eq("id", user.id)
    .maybeSingle();
  const userName = profile?.display_name || profile?.username || "Kullanıcı";

  const createdAt = nowIso();
  const payload = {
    command,
    args: args.value ?? {},
    channel_id: channelId,
    message_id: messageId,
    user_id: user.id,
    user_name: userName,
    server_id: serverId,
    created_at: createdAt,
  };

  // Best effort per bot: one failing insert must not stop the others.
  let delivered = 0;
  for (const botId of targets.keys()) {
    const { error } = await db.from("bot_events").insert({
      server_id: serverId,
      bot_user_id: botId,
      event_type: "SLASH_COMMAND",
      payload,
    });
    if (error) {
      log(`slash event insert skipped bot=${botId} code=${error.code ?? "unknown"}`);
      continue;
    }
    delivered++;
  }

  if (delivered === 0) {
    console.error(`[bot-api] slash command not delivered server=${serverId} command=${command}`);
    return fail(500, "event_insert_failed", req);
  }

  // Guaranteed fallback for destructive commands: a bot process may be old,
  // offline or racing the event stream, so the purge must not depend on it.
  // The caller already passed admin/manage_messages; the executing bot must be
  // one of the command targets AND hold MANAGE_MESSAGES, exactly like the
  // Bot-token purge endpoint. The SLASH_COMMAND event stays for confirmation.
  let purged: number | null = null;
  if (command === "clear" || command === "purge") {
    // Always report a count for destructive commands; 0 means "no eligible
    // bot with MANAGE_MESSAGES was found, so the server could not purge".
    purged = 0;
    const purgeBot = [...targets.keys()].find((botId) => manageBots.has(botId));
    if (purgeBot) {
      const requested = slashPurgeCount(args.value ?? {});
      const result = await purgeMessages(db, purgeBot, channelId, requested, null);
      if (result.error) {
        console.error(
          `[bot-api] slash fallback purge failed server=${serverId} channel=${channelId} error=${result.error}`,
        );
        return fail(500, result.error, req, { delivered });
      }
      purged = result.deleted;
      log(
        `slash fallback purge server=${serverId} channel=${channelId} bot=${purgeBot} deleted=${purged}`,
      );
    }
  }

  log(`slash command dispatched server=${serverId} channel=${channelId} command=${command} bots=${delivered}`);
  return json(
    {
      delivered,
      command,
      channel_id: channelId,
      ...(purged !== null ? { purged } : {}),
    },
    200,
    req,
  );
}

async function createInteraction(db: Db, user: UserContext, req: Request): Promise<Response> {
  const body = await readJson(req);
  if (!body) return fail(400, "invalid_body", req);

  // The desktop client sends camelCase and usually only the message it clicked,
  // so bot/channel/server are derived from that message when they are omitted.
  const pick = (...keys: string[]): unknown => {
    for (const key of keys) {
      const value = body[key];
      if (value !== undefined && value !== null) return value;
    }
    return null;
  };

  let botId: string | null = asString(pick("bot_id", "botId"));
  let serverId: string | null = asString(pick("server_id", "serverId"));
  let channelId: string | null = asString(pick("channel_id", "channelId"));
  const messageId: string | null = asString(pick("message_id", "messageId"));

  if (botId !== null && !isUuid(botId)) return fail(400, "invalid_bot_id", req);
  if (serverId !== null && !isUuid(serverId)) return fail(400, "invalid_server_id", req);
  if (channelId !== null && !isUuid(channelId)) return fail(400, "invalid_channel_id", req);
  if (messageId !== null && !isUuid(messageId)) return fail(400, "invalid_message_id", req);

  const customIdRaw = pick("custom_id", "customId");
  const customId = typeof customIdRaw === "string" ? customIdRaw : null;
  if (customId !== null && customId.length > 100) return fail(400, "invalid_custom_id", req);

  const payload = parseJsonBlob(body.payload);
  if (!payload.ok) return fail(400, "invalid_payload", req);

  if (messageId !== null && (botId === null || channelId === null || serverId === null)) {
    const { data: message } = await db
      .from("messages")
      .select("id, channel_id, sender_id")
      .eq("id", messageId)
      .maybeSingle();
    if (!message) return fail(404, "message_not_found", req);
    if (channelId === null) channelId = message.channel_id;
    if (botId === null) botId = message.sender_id;
  }
  if (botId === null || !isUuid(botId)) return fail(400, "invalid_bot_id", req);
  if (channelId !== null && serverId === null) serverId = await channelServerId(db, channelId);

  // The bot must be installed in the server, and the caller must be a member.
  const { data: botRow } = await db
    .from("users")
    .select("id")
    .eq("id", botId)
    .eq("is_bot", true)
    .maybeSingle();
  if (!botRow) return fail(404, "bot_not_found", req);

  if (serverId !== null) {
    const { data: install } = await db
      .from("server_bots")
      .select("bot_user_id")
      .eq("server_id", serverId)
      .eq("bot_user_id", botId)
      .maybeSingle();
    if (!install) return fail(404, "bot_not_installed", req);

    const member = await isServerMember(db, serverId, user.id);
    if (!member && !(await isServerAdmin(db, serverId, user.id))) {
      return fail(403, "not_a_member", req);
    }
  }

  const { data: row, error } = await db
    .from("bot_interactions")
    .insert({
      bot_user_id: botId,
      server_id: serverId,
      channel_id: channelId,
      message_id: messageId,
      custom_id: customId,
      user_id: user.id,
      payload: payload.value ?? {},
    })
    .select("id, bot_user_id, server_id, channel_id, message_id, custom_id, user_id, created_at")
    .single();

  if (error || !row) {
    console.error(`[bot-api] interaction create failed code=${error?.code ?? "unknown"}`);
    return fail(500, "interaction_create_failed", req);
  }

  // Delivered to the bot through GET /bot/events and the SSE gateway.
  await emitEvent(db, {
    server_id: serverId,
    bot_user_id: botId,
    event_type: "INTERACTION_CREATE",
    payload: {
      interaction_id: row.id,
      message_id: messageId,
      channel_id: channelId,
      custom_id: customId,
      user_id: user.id,
    },
  });

  return json({ id: row.id, interaction: row }, 201, req);
}

async function botMe(bot: BotContext, req: Request): Promise<Response> {
  return json(
    {
      bot: {
        id: bot.id,
        username: bot.username,
        display_name: bot.display_name,
        displayName: bot.display_name,
        description: bot.bot_description,
        botDescription: bot.bot_description,
        avatar_hash: bot.avatar_hash,
        avatarHash: bot.avatar_hash,
        banner_hash: bot.banner_hash,
        bannerHash: bot.banner_hash,
        owner_id: bot.owner_id,
      },
      servers: bot.servers,
    },
    200,
    req,
  );
}

async function sendChannelMessage(db: Db, bot: BotContext, channelId: string, req: Request): Promise<Response> {
  if (!isUuid(channelId)) return fail(400, "invalid_channel_id", req);

  const limited = rateLimit(bot.id, channelId);
  if (limited) return rateLimited(req, limited.retryAfter);

  const { data: channel } = await db
    .from("channels")
    .select("id, space_id, channel_type")
    .eq("id", channelId)
    .maybeSingle();
  if (!channel) return fail(404, "channel_not_found", req);
  if (!channel.space_id) return fail(400, "not_a_server_channel", req);

  if (!hasPermission(bot, channel.space_id, BOT_PERMISSIONS.SEND_MESSAGES)) {
    return fail(403, "missing_send_messages", req);
  }

  const body = await readJson(req);
  if (!body) return fail(400, "invalid_body", req);
  const validated = validateMessageInput(body);
  if (!validated.ok) return fail(400, validated.error, req);

  const row = botMessageRow(bot.id, channelId, validated.input);
  const { data: message, error } = await db
    .from("messages")
    .insert(row)
    .select("id, channel_id, sender_id, content, embed, components, author_is_bot, client_created_at")
    .single();

  if (error || !message) {
    console.error(`[bot-api] message insert failed ch=${channelId} code=${error?.code ?? "unknown"}`);
    return fail(500, "message_insert_failed", req);
  }

  // MESSAGE_CREATE reaches bots through the SQL trigger; no explicit event here.
  log(`message sent ch=${channelId} bot=${bot.id} chars=${(validated.input.content ?? "").length}`);
  return json({ message }, 201, req);
}

async function findBotMessage(
  db: Db,
  channelId: string,
  messageId: string,
): Promise<Record<string, unknown> | null> {
  const { data } = await db
    .from("messages")
    .select("id, channel_id, sender_id, author_is_bot, content, embed, components, deleted_at")
    .eq("id", messageId)
    .eq("channel_id", channelId)
    .maybeSingle();
  return (data as Record<string, unknown> | null) ?? null;
}

async function editChannelMessage(
  db: Db,
  bot: BotContext,
  channelId: string,
  messageId: string,
  req: Request,
): Promise<Response> {
  if (!isUuid(channelId) || !isUuid(messageId)) return fail(400, "invalid_id", req);

  const limited = rateLimit(bot.id, channelId);
  if (limited) return rateLimited(req, limited.retryAfter);

  const existing = await findBotMessage(db, channelId, messageId);
  if (!existing) return fail(404, "message_not_found", req);
  if (existing.deleted_at) return fail(409, "message_deleted", req);
  if (existing.sender_id !== bot.id) return fail(403, "not_own_message", req);

  const body = await readJson(req);
  if (!body) return fail(400, "invalid_body", req);
  const validated = validateMessageInput(body);
  if (!validated.ok) return fail(400, validated.error, req);

  const { data: updated, error } = await db
    .from("messages")
    .update({
      content: validated.input.content,
      embed: validated.input.embed,
      components: validated.input.components,
      edited_at: nowIso(),
    })
    .eq("id", messageId)
    .select("id, channel_id, content, embed, components, edited_at")
    .single();

  if (error || !updated) return fail(500, "message_update_failed", req);

  await emitEvent(db, {
    server_id: (await channelServerId(db, channelId)),
    bot_user_id: bot.id,
    event_type: "MESSAGE_UPDATE",
    payload: { message_id: messageId, channel_id: channelId, edited: true },
  });

  return json({ message: updated }, 200, req);
}

async function deleteChannelMessage(
  db: Db,
  bot: BotContext,
  channelId: string,
  messageId: string,
  req: Request,
): Promise<Response> {
  if (!isUuid(channelId) || !isUuid(messageId)) return fail(400, "invalid_id", req);

  const limited = rateLimit(bot.id, channelId);
  if (limited) return rateLimited(req, limited.retryAfter);

  const existing = await findBotMessage(db, channelId, messageId);
  if (!existing) return fail(404, "message_not_found", req);
  if (existing.deleted_at) return json({ ok: true, already_deleted: true }, 200, req);

  const ownsMessage = existing.sender_id === bot.id;
  const serverId = await channelServerId(db, channelId);
  const canManage = serverId !== null && hasPermission(bot, serverId, BOT_PERMISSIONS.MANAGE_MESSAGES);
  if (!ownsMessage && !canManage) return fail(403, "missing_manage_messages", req);

  // The app deletes messages as tombstones (messages.deleted_at), so this is a
  // soft delete. The AFTER DELETE trigger is still there for hard deletes.
  const { error } = await db
    .from("messages")
    .update({ deleted_at: nowIso(), content: null, embed: null, components: null })
    .eq("id", messageId);
  if (error) return fail(500, "message_delete_failed", req);

  await emitEvent(db, {
    server_id: serverId,
    bot_user_id: bot.id,
    event_type: "MESSAGE_DELETE",
    payload: { message_id: messageId, channel_id: channelId, author_id: existing.sender_id },
  });

  return json({ ok: true }, 200, req);
}

/**
 * Tombstone up to `count` non-deleted channel messages (`beforeIso` optional).
 *
 * Shared by the Bot-token purge endpoint and the JWT `/bot-command` fallback:
 * permission/install checks stay in the callers, this only performs the bounded
 * batch loop. It never hard-deletes — clients filter on `deleted_at`, so an
 * UPDATE propagates through Realtime to every open client.
 */
async function purgeMessages(
  db: Db,
  botId: string,
  channelId: string,
  count: number,
  beforeIso: string | null,
): Promise<{ deleted: number; error: string | null }> {
  const target = clampInt(count, PURGE_DEFAULT_COUNT, 1, PURGE_MAX_PER_CALL);
  let deleted = 0;

  while (deleted < target) {
    const batch = Math.min(PURGE_BATCH_SIZE, target - deleted);

    let selectQuery = db
      .from("messages")
      .select("id")
      .eq("channel_id", channelId)
      .is("deleted_at", null)
      .order("server_received_at", { ascending: false })
      .limit(batch);
    if (beforeIso !== null) selectQuery = selectQuery.lt("server_received_at", beforeIso);

    const { data: rows, error: selectError } = await selectQuery;
    if (selectError) {
      console.error(`[bot-api] purge lookup failed ch=${channelId} code=${selectError.code ?? "unknown"}`);
      return { deleted, error: "purge_lookup_failed" };
    }
    const ids = (rows ?? [])
      .map((row) => asString(row.id))
      .filter((id): id is string => id !== null);
    if (ids.length === 0) break;

    // Same tombstone shape the single-message delete writes: clients filter on
    // `deleted_at`, so a realtime UPDATE is enough (no hard DELETE needed).
    const { data: updated, error: updateError } = await db
      .from("messages")
      .update({ deleted_at: nowIso(), content: null, embed: null, components: null })
      .in("id", ids)
      .is("deleted_at", null)
      .select("id");
    if (updateError) {
      console.error(`[bot-api] purge update failed ch=${channelId} code=${updateError.code ?? "unknown"}`);
      return { deleted, error: "purge_failed" };
    }

    // A row deleted by a concurrent request simply does not come back.
    deleted += (updated ?? []).length;
    if (ids.length < batch) break;
  }

  log(`purge ch=${channelId} bot=${botId} deleted=${deleted} requested=${target}`);
  return { deleted, error: null };
}

/**
 * POST /bot/channels/:channelId/purge — bulk delete (Bot token).
 *
 * Body: { count?: number, before?: string, all?: boolean }
 *   count   newest N messages, default 20, capped at PURGE_MAX_PER_CALL
 *   before  only messages older than this message id or ISO timestamp
 *   all     keep deleting until the channel is empty (still capped per call)
 *
 * Deletes are tombstones (`deleted_at = now()` + plaintext columns cleared),
 * exactly like DELETE /bot/channels/:channelId/messages/:id, so realtime UPDATE
 * tombstones propagate to every client. Rows already deleted are skipped, never
 * an error. Requires the bot to be installed with MANAGE_MESSAGES.
 */
async function purgeChannelMessages(
  db: Db,
  bot: BotContext,
  channelId: string,
  req: Request,
): Promise<Response> {
  if (!isUuid(channelId)) return fail(400, "invalid_channel_id", req);

  const limited = rateLimit(bot.id, channelId);
  if (limited) return rateLimited(req, limited.retryAfter);

  const { data: channel } = await db
    .from("channels")
    .select("id, space_id")
    .eq("id", channelId)
    .maybeSingle();
  if (!channel) return fail(404, "channel_not_found", req);
  if (!channel.space_id) return fail(400, "not_a_server_channel", req);

  // Resolve the install explicitly: `hasPermission` alone cannot tell "not
  // installed" (missing install and missing bit both read as false).
  const { data: install, error: installError } = await db
    .from("server_bots")
    .select("bot_user_id, permissions")
    .eq("server_id", channel.space_id)
    .eq("bot_user_id", bot.id)
    .maybeSingle();
  if (installError) return fail(500, "install_lookup_failed", req);
  if (!install) return fail(403, "bot_not_installed", req);
  if ((Number(install.permissions ?? 0) & BOT_PERMISSIONS.MANAGE_MESSAGES) === 0) {
    return fail(403, "missing_manage_messages", req);
  }

  const body = (await readJson(req)) ?? {};
  const all = body.all === true;
  const count = clampInt(body.count, PURGE_DEFAULT_COUNT, 1, PURGE_MAX_PER_CALL);

  // `before` accepts the /clear command message id or an ISO timestamp.
  let beforeIso: string | null = null;
  const beforeRaw = typeof body.before === "string" ? body.before.trim() : "";
  if (beforeRaw) {
    if (isUuid(beforeRaw)) {
      const { data: anchor } = await db
        .from("messages")
        .select("id, server_received_at")
        .eq("id", beforeRaw)
        .eq("channel_id", channelId)
        .maybeSingle();
      if (!anchor) return fail(404, "message_not_found", req);
      const anchorAt = anchor.server_received_at;
      if (typeof anchorAt === "string" && anchorAt.length > 0) beforeIso = anchorAt;
    } else {
      const parsed = Date.parse(beforeRaw);
      if (Number.isNaN(parsed)) return fail(400, "invalid_before", req);
      beforeIso = new Date(parsed).toISOString();
    }
  }

  const target = all ? PURGE_MAX_PER_CALL : count;
  const result = await purgeMessages(db, bot.id, channelId, target, beforeIso);
  if (result.error) return fail(500, result.error, req);
  return json({ deleted: result.deleted, channelId }, 200, req);
}

async function channelServerId(db: Db, channelId: string): Promise<string | null> {
  const { data } = await db.from("channels").select("space_id").eq("id", channelId).maybeSingle();
  return data?.space_id ?? null;
}

async function moderateMember(
  db: Db,
  bot: BotContext,
  serverId: string,
  userId: string,
  action: string,
  req: Request,
): Promise<Response> {
  if (!isUuid(serverId) || !isUuid(userId)) return fail(400, "invalid_id", req);

  const permByAction: Record<string, number> = {
    kick: BOT_PERMISSIONS.KICK_MEMBERS,
    ban: BOT_PERMISSIONS.BAN_MEMBERS,
    timeout: BOT_PERMISSIONS.TIMEOUT_MEMBERS,
  };
  const required = permByAction[action];
  if (required === undefined) return fail(404, "not_found", req);
  if (!hasPermission(bot, serverId, required)) {
    return fail(403, `missing_${action}_members`, req);
  }

  const body = (await readJson(req)) ?? {};
  const reason = typeof body.reason === "string" ? body.reason.slice(0, 512) : null;

  const { data: space } = await db.from("spaces").select("id, owner_id").eq("id", serverId).maybeSingle();
  if (!space) return fail(404, "server_not_found", req);

  const member = await isServerMember(db, serverId, userId);
  if (!member) return fail(404, "member_not_found", req);

  if ((action === "kick" || action === "ban") && space.owner_id === userId) {
    return fail(403, "cannot_moderate_owner", req);
  }

  if (action === "kick") {
    const { error } = await db.from("memberships").delete().eq("space_id", serverId).eq("user_id", userId);
    if (error) return fail(500, "kick_failed", req);
    await db.from("role_members").delete().eq("space_id", serverId).eq("user_id", userId);

    await emitEvent(db, {
      server_id: serverId,
      bot_user_id: bot.id,
      event_type: "MEMBER_LEAVE",
      payload: { server_id: serverId, user_id: userId, reason, action: "kick" },
    });
    return json({ ok: true, action: "kick", user_id: userId }, 200, req);
  }

  if (action === "ban") {
    const { error } = await db
      .from("bans")
      .upsert(
        { space_id: serverId, user_id: userId, banned_by: bot.id, reason },
        { onConflict: "space_id,user_id" },
      );
    if (error) return fail(500, "ban_failed", req);

    await db.from("memberships").delete().eq("space_id", serverId).eq("user_id", userId);
    await db.from("role_members").delete().eq("space_id", serverId).eq("user_id", userId);

    await emitEvent(db, {
      server_id: serverId,
      bot_user_id: bot.id,
      event_type: "MEMBER_LEAVE",
      payload: { server_id: serverId, user_id: userId, reason, action: "ban" },
    });
    return json({ ok: true, action: "ban", user_id: userId }, 200, req);
  }

  // timeout: memberships.timeout_until is timestamptz in this schema.
  const seconds = clampInt(body.seconds, 600, 1, 2_419_200); // max 28 days
  const until = new Date(Date.now() + seconds * 1000).toISOString();
  const { error } = await db
    .from("memberships")
    .update({ timeout_until: until })
    .eq("space_id", serverId)
    .eq("user_id", userId);
  if (error) return fail(500, "timeout_failed", req);

  await emitEvent(db, {
    server_id: serverId,
    bot_user_id: bot.id,
    event_type: "MEMBER_TIMEOUT",
    payload: { server_id: serverId, user_id: userId, until, seconds, reason },
  });
  return json({ ok: true, action: "timeout", user_id: userId, timeout_until: until }, 200, req);
}

async function assignRole(
  db: Db,
  bot: BotContext,
  serverId: string,
  userId: string,
  roleId: string,
  req: Request,
): Promise<Response> {
  if (!isUuid(serverId) || !isUuid(userId) || !isUuid(roleId)) return fail(400, "invalid_id", req);
  if (!hasPermission(bot, serverId, BOT_PERMISSIONS.MANAGE_ROLES)) {
    return fail(403, "missing_manage_roles", req);
  }

  const { data: role } = await db
    .from("roles")
    .select("id, space_id")
    .eq("id", roleId)
    .eq("space_id", serverId)
    .maybeSingle();
  if (!role) return fail(404, "role_not_found", req);

  if (!(await isServerMember(db, serverId, userId))) return fail(404, "member_not_found", req);

  const { error } = await db
    .from("role_members")
    .upsert(
      { role_id: roleId, user_id: userId, space_id: serverId },
      { onConflict: "role_id,user_id" },
    );
  if (error) {
    console.error(`[bot-api] role assign failed code=${error.code ?? "unknown"}`);
    return fail(500, "role_assign_failed", req);
  }

  await emitEvent(db, {
    server_id: serverId,
    bot_user_id: bot.id,
    event_type: "MEMBER_ROLE_UPDATE",
    payload: { server_id: serverId, user_id: userId, role_id: roleId, added: true },
  });

  return json({ ok: true, server_id: serverId, user_id: userId, role_id: roleId }, 200, req);
}

interface CommandInput {
  name: string;
  description: string;
  options_json: unknown;
}

function validateCommands(raw: unknown): { ok: true; commands: CommandInput[] } | { ok: false; error: string } {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).commands))
      ? ((raw as Record<string, unknown>).commands as unknown[])
      : null;
  if (!list) return { ok: false, error: "invalid_commands" };
  if (list.length > 100) return { ok: false, error: "too_many_commands" };

  const commands: CommandInput[] = [];
  for (const entry of list) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      return { ok: false, error: "invalid_command" };
    }
    const row = entry as Record<string, unknown>;
    const name = typeof row.name === "string" ? row.name.trim().toLowerCase() : "";
    if (!COMMAND_NAME_RE.test(name)) return { ok: false, error: "invalid_command_name" };
    const description = typeof row.description === "string" ? row.description.slice(0, 200) : "";
    const options = parseJsonBlob(row.options_json ?? row.options ?? []);
    if (!options.ok) return { ok: false, error: "invalid_command_options" };
    const optionsValue = options.value ?? [];
    if (!Array.isArray(optionsValue)) return { ok: false, error: "invalid_command_options" };
    commands.push({ name, description, options_json: optionsValue });
  }

  // Duplicate names inside one payload would violate the unique index.
  const seen = new Set<string>();
  for (const command of commands) {
    if (seen.has(command.name)) return { ok: false, error: "duplicate_command_name" };
    seen.add(command.name);
  }

  return { ok: true, commands };
}

async function putCommands(db: Db, bot: BotContext, req: Request): Promise<Response> {
  const body = await readJsonAny(req);
  if (body === undefined || body === null) return fail(400, "invalid_body", req);

  const isObjectBody = typeof body === "object" && !Array.isArray(body);
  const serverId = isObjectBody && (body as Record<string, unknown>).server_id !== undefined
    ? (body as Record<string, unknown>).server_id
    : null;
  if (serverId !== null && !isUuid(serverId)) return fail(400, "invalid_server_id", req);

  const rawCommands = isObjectBody
    ? ((body as Record<string, unknown>).commands ?? body)
    : body;
  const validated = validateCommands(rawCommands);
  if (!validated.ok) return fail(400, validated.error, req);

  if (serverId !== null && !hasPermission(bot, serverId, BOT_PERMISSIONS.USE_SLASH_COMMANDS)) {
    return fail(403, "missing_use_slash_commands", req);
  }

  // Replace-set: the payload is the bot's full command schema for that scope.
  // (A PostgREST upsert cannot target the partial unique index that enforces
  // one global row per name, so delete-then-insert is the honest upsert.)
  let deleteQuery = db.from("bot_commands").delete().eq("bot_user_id", bot.id);
  deleteQuery = serverId === null ? deleteQuery.is("server_id", null) : deleteQuery.eq("server_id", serverId);
  const { error: deleteError } = await deleteQuery;
  if (deleteError) return fail(500, "command_clear_failed", req);

  if (validated.commands.length > 0) {
    const { error: insertError } = await db.from("bot_commands").insert(
      validated.commands.map((command) => ({
        bot_user_id: bot.id,
        server_id: serverId,
        name: command.name,
        description: command.description,
        options_json: command.options_json,
      })),
    );
    if (insertError) {
      console.error(`[bot-api] command insert failed code=${insertError.code ?? "unknown"}`);
      return fail(500, "command_insert_failed", req);
    }
  }

  await emitEvent(db, {
    server_id: serverId,
    bot_user_id: bot.id,
    event_type: "COMMANDS_UPDATE",
    payload: { server_id: serverId, count: validated.commands.length },
  });

  return json({ ok: true, count: validated.commands.length, server_id: serverId }, 200, req);
}

async function replyToInteraction(
  db: Db,
  bot: BotContext,
  interactionId: string,
  req: Request,
): Promise<Response> {
  if (!isUuid(interactionId)) return fail(400, "invalid_interaction_id", req);

  const { data: interaction } = await db
    .from("bot_interactions")
    .select("id, bot_user_id, server_id, channel_id, message_id, custom_id, user_id, responded_at")
    .eq("id", interactionId)
    .maybeSingle();
  if (!interaction || interaction.bot_user_id !== bot.id) {
    return fail(404, "interaction_not_found", req);
  }
  if (interaction.responded_at) return fail(409, "already_responded", req);

  const limited = rateLimit(bot.id, interaction.channel_id ?? interactionId);
  if (limited) return rateLimited(req, limited.retryAfter);

  const body = await readJson(req);
  if (!body) return fail(400, "invalid_body", req);

  const ephemeral = body.ephemeral === true;
  if (ephemeral) {
    const { error } = await db
      .from("bot_interactions")
      .update({ responded_at: nowIso() })
      .eq("id", interactionId);
    if (error) return fail(500, "interaction_update_failed", req);

    // Ephemeral replies are returned to the caller only; nothing is stored in
    // the channel. The desktop client renders them locally.
    return json(
      { ok: true, ephemeral: true, interaction_id: interactionId, content: body.content ?? null, embed: body.embed ?? null, components: body.components ?? null },
      200,
      req,
    );
  }

  if (!interaction.channel_id) return fail(400, "interaction_has_no_channel", req);
  if (!interaction.server_id) return fail(400, "interaction_has_no_server", req);
  if (!hasPermission(bot, interaction.server_id, BOT_PERMISSIONS.SEND_MESSAGES)) {
    return fail(403, "missing_send_messages", req);
  }

  const validated = validateMessageInput(body);
  if (!validated.ok) return fail(400, validated.error, req);

  const row = botMessageRow(bot.id, interaction.channel_id, validated.input);
  const { data: message, error: insertError } = await db
    .from("messages")
    .insert(row)
    .select("id, channel_id, sender_id, content, embed, components, author_is_bot, client_created_at")
    .single();
  if (insertError || !message) return fail(500, "message_insert_failed", req);

  const { error: updateError } = await db
    .from("bot_interactions")
    .update({ responded_at: nowIso() })
    .eq("id", interactionId);
  if (updateError) log(`interaction responded_at update skipped code=${updateError.code ?? "unknown"}`);

  await emitEvent(db, {
    server_id: interaction.server_id,
    bot_user_id: bot.id,
    event_type: "INTERACTION_RESPONSE",
    payload: { interaction_id: interactionId, message_id: message.id, channel_id: interaction.channel_id },
  });

  return json({ message, interaction_id: interactionId }, 201, req);
}

async function listInteractions(db: Db, bot: BotContext, url: URL, req: Request): Promise<Response> {
  const limit = clampInt(url.searchParams.get("limit"), EVENTS_PAGE_DEFAULT, 1, EVENTS_PAGE_MAX);
  const after = url.searchParams.get("after");

  let query = db
    .from("bot_interactions")
    .select("id, message_id, channel_id, custom_id, user_id, payload, created_at, responded_at")
    .eq("bot_user_id", bot.id);

  if (after) {
    if (!isUuid(after)) return fail(400, "invalid_after", req);
    const { data: cursorRow } = await db
      .from("bot_interactions")
      .select("created_at")
      .eq("id", after)
      .maybeSingle();
    if (cursorRow?.created_at) query = query.gt("created_at", cursorRow.created_at);
  }

  const { data, error } = await query
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error) return fail(500, "interaction_lookup_failed", req);
  return json(data ?? [], 200, req);
}

async function listEvents(db: Db, bot: BotContext, url: URL, req: Request): Promise<Response> {
  const limit = clampInt(url.searchParams.get("limit"), EVENTS_PAGE_DEFAULT, 1, EVENTS_PAGE_MAX);
  const afterRaw = url.searchParams.get("after");
  const after = afterRaw === null || afterRaw === "" ? 0 : clampInt(afterRaw, 0, 0, Number.MAX_SAFE_INTEGER);
  if (afterRaw !== null && afterRaw !== "" && !/^\d+$/.test(afterRaw)) {
    return fail(400, "invalid_after", req);
  }

  const rows = await fetchEvents(db, bot, after, limit);
  return json(rows, 200, req);
}

// ---------------------------------------------------------------------------
// SSE gateway: GET /bot/events/stream?after=<id>
//
// One long-lived text/event-stream per bot connection:
//   * `event: READY`  — { bot, servers } handshake
//   * `event: <TYPE>` — one per bot_events row (MESSAGE_CREATE, ...), `id:` set
//   * `: ping`        — every ~25 s so proxies keep the connection open
// Polls bot_events every 1.5 s, so delivery is ~2 s worst case without a
// websocket server. `?after=` resumes from a cursor.
// ---------------------------------------------------------------------------
async function streamEvents(db: Db, bot: BotContext, url: URL, req: Request): Promise<Response> {
  const afterRaw = url.searchParams.get("after");
  if (afterRaw !== null && afterRaw !== "" && !/^\d+$/.test(afterRaw)) {
    return fail(400, "invalid_after", req);
  }

  // No cursor: start at "now" so a fresh connection is not flooded with history.
  let cursor = afterRaw === null || afterRaw === ""
    ? await latestEventId(db, bot)
    : clampInt(afterRaw, 0, 0, Number.MAX_SAFE_INTEGER);

  const encoder = new TextEncoder();
  let stopped = false;

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: string): boolean => {
        if (stopped) return false;
        try {
          controller.enqueue(encoder.encode(chunk));
          return true;
        } catch {
          stopped = true;
          return false;
        }
      };

      if (!send(`retry: 3000\n\n`)) {
        try {
          controller.close();
        } catch {
          // client already gone
        }
        return;
      }
      send(
        `event: READY\ndata: ${JSON.stringify({
          bot: {
            id: bot.id,
            username: bot.username,
            display_name: bot.display_name,
            description: bot.bot_description,
            avatar_hash: bot.avatar_hash,
            avatarHash: bot.avatar_hash,
            banner_hash: bot.banner_hash,
            bannerHash: bot.banner_hash,
            owner_id: bot.owner_id,
          },
          servers: bot.servers,
        })}\n\n`,
      );

      const startedAt = Date.now();
      let lastPingAt = Date.now();

      while (!stopped && !req.signal.aborted && Date.now() - startedAt < STREAM_MAX_MS) {
        const rows = await fetchEvents(db, bot, cursor, EVENTS_PAGE_MAX);
        for (const row of rows) {
          cursor = Math.max(cursor, Number(row.id));
          const ok = send(
            `id: ${row.id}\nevent: ${row.event_type}\ndata: ${JSON.stringify({
              id: row.id,
              event_type: row.event_type,
              server_id: row.server_id,
              payload: row.payload,
              created_at: row.created_at,
            })}\n\n`,
          );
          if (!ok) break;
        }

        if (stopped) break;

        if (Date.now() - lastPingAt >= STREAM_PING_MS) {
          if (!send(`: ping\n\n`)) break;
          lastPingAt = Date.now();
        }

        await sleep(STREAM_POLL_MS);
      }

      stopped = true;
      try {
        controller.close();
      } catch {
        // client already gone
      }
    },
    cancel() {
      stopped = true;
    },
  });

  return new Response(body, {
    status: 200,
    headers: {
      ...corsHeaders(req),
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
function routePath(url: URL): string {
  let path = url.pathname;
  const marker = path.indexOf("/bot-api");
  if (marker >= 0) path = path.slice(marker + "/bot-api".length);
  if (!path.startsWith("/")) path = `/${path}`;
  if (path.length > 1) path = path.replace(/\/+$/, "") || "/";
  return path;
}

async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = routePath(url);
  const method = req.method.toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) {
    console.error("[bot-api] missing SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY");
    return fail(500, "server_misconfigured", req);
  }

  const db = await serviceDb();

  // =========================================================================
  // Bot routes (Authorization: Bot <token>)
  // =========================================================================

  // GET /bot/me
  if (method === "GET" && path === "/bot/me") {
    const auth = await authenticateBot(db, req);
    if (!auth.ok) return auth.response;
    return botMe(auth.bot, req);
  }

  // POST /bot/voice/join — mint a publish-only LiveKit token for the bot.
  if (method === "POST" && path === "/bot/voice/join") {
    const auth = await authenticateBot(db, req);
    if (!auth.ok) return auth.response;
    return botVoiceJoin(db, auth.bot, req);
  }

  // POST /bot/voice/leave — remove the bot participant from its voice room.
  if (method === "POST" && path === "/bot/voice/leave") {
    const auth = await authenticateBot(db, req);
    if (!auth.ok) return auth.response;
    return botVoiceLeave(db, auth.bot, req);
  }

  // GET /bot/events/stream?after=<id>
  if (method === "GET" && path === "/bot/events/stream") {
    const auth = await authenticateBot(db, req);
    if (!auth.ok) return auth.response;
    return streamEvents(db, auth.bot, url, req);
  }

  // GET /bot/events?after=<id>&limit=50
  if (method === "GET" && path === "/bot/events") {
    const auth = await authenticateBot(db, req);
    if (!auth.ok) return auth.response;
    return listEvents(db, auth.bot, url, req);
  }

  // GET /bot/interactions?after=<id>&limit=50
  if (method === "GET" && path === "/bot/interactions") {
    const auth = await authenticateBot(db, req);
    if (!auth.ok) return auth.response;
    return listInteractions(db, auth.bot, url, req);
  }

  // PUT /bot/commands
  if (method === "PUT" && path === "/bot/commands") {
    const auth = await authenticateBot(db, req);
    if (!auth.ok) return auth.response;
    return putCommands(db, auth.bot, req);
  }

  // POST /bot/interactions/:id/reply
  {
    const match = /^\/bot\/interactions\/([^/]+)\/reply$/.exec(path);
    if (method === "POST" && match) {
      const auth = await authenticateBot(db, req);
      if (!auth.ok) return auth.response;
      return replyToInteraction(db, auth.bot, match[1], req);
    }
  }

  // POST /bot/channels/:channelId/purge
  {
    const match = /^\/bot\/channels\/([^/]+)\/purge$/.exec(path);
    if (method === "POST" && match) {
      const auth = await authenticateBot(db, req);
      if (!auth.ok) return auth.response;
      return purgeChannelMessages(db, auth.bot, match[1], req);
    }
  }

  // POST /bot/channels/:channelId/messages
  {
    const match = /^\/bot\/channels\/([^/]+)\/messages$/.exec(path);
    if (method === "POST" && match) {
      const auth = await authenticateBot(db, req);
      if (!auth.ok) return auth.response;
      return sendChannelMessage(db, auth.bot, match[1], req);
    }
  }

  // PATCH | DELETE /bot/channels/:channelId/messages/:messageId
  {
    const match = /^\/bot\/channels\/([^/]+)\/messages\/([^/]+)$/.exec(path);
    if (match && (method === "PATCH" || method === "DELETE")) {
      const auth = await authenticateBot(db, req);
      if (!auth.ok) return auth.response;
      if (method === "PATCH") {
        return editChannelMessage(db, auth.bot, match[1], match[2], req);
      }
      return deleteChannelMessage(db, auth.bot, match[1], match[2], req);
    }
  }

  // POST /bot/servers/:serverId/members/:userId/(kick|ban|timeout)
  {
    const match = /^\/bot\/servers\/([^/]+)\/members\/([^/]+)\/(kick|ban|timeout)$/.exec(path);
    if (method === "POST" && match) {
      const auth = await authenticateBot(db, req);
      if (!auth.ok) return auth.response;
      return moderateMember(db, auth.bot, match[1], match[2], match[3], req);
    }
  }

  // PUT /bot/servers/:serverId/members/:userId/roles/:roleId
  {
    const match = /^\/bot\/servers\/([^/]+)\/members\/([^/]+)\/roles\/([^/]+)$/.exec(path);
    if (method === "PUT" && match) {
      const auth = await authenticateBot(db, req);
      if (!auth.ok) return auth.response;
      return assignRole(db, auth.bot, match[1], match[2], match[3], req);
    }
  }

  // =========================================================================
  // Human routes (Authorization: Bearer <jwt>)
  // =========================================================================

  // POST /bots
  if (method === "POST" && path === "/bots") {
    const auth = await authenticateUser(req);
    if (!auth.ok) return auth.response;
    return createBot(db, auth.user, req);
  }

  // GET /bots/mine
  if (method === "GET" && path === "/bots/mine") {
    const auth = await authenticateUser(req);
    if (!auth.ok) return auth.response;
    return listMyBots(db, auth.user, req);
  }

  // POST /bots/:id/reset-token
  {
    const match = /^\/bots\/([^/]+)\/reset-token$/.exec(path);
    if (method === "POST" && match) {
      const auth = await authenticateUser(req);
      if (!auth.ok) return auth.response;
      return resetBotToken(db, auth.user, match[1], req);
    }
  }

  // POST /servers/:serverId/bots/invite
  {
    const match = /^\/servers\/([^/]+)\/bots\/invite$/.exec(path);
    if (method === "POST" && match) {
      const auth = await authenticateUser(req);
      if (!auth.ok) return auth.response;
      return inviteBot(db, auth.user, match[1], req);
    }
  }

  // PATCH /servers/:serverId/bots/:botId/permissions
  {
    const match = /^\/servers\/([^/]+)\/bots\/([^/]+)\/permissions$/.exec(path);
    if (method === "PATCH" && match) {
      const auth = await authenticateUser(req);
      if (!auth.ok) return auth.response;
      return updateBotPermissions(db, auth.user, match[1], match[2], req);
    }
  }

  // DELETE /servers/:serverId/bots/:botId
  {
    const match = /^\/servers\/([^/]+)\/bots\/([^/]+)$/.exec(path);
    if (method === "DELETE" && match) {
      const auth = await authenticateUser(req);
      if (!auth.ok) return auth.response;
      return removeBot(db, auth.user, match[1], match[2], req);
    }
  }

  // PATCH /bots/:botId/profile  (owner edits name/description/avatar/banner)
  {
    const match = /^\/bots\/([^/]+)\/profile$/.exec(path);
    if (method === "PATCH" && match) {
      const auth = await authenticateUser(req);
      if (!auth.ok) return auth.response;
      return updateBotProfile(db, auth.user, match[1], req);
    }
  }

  // DELETE /bots/:botId  (owner destroys the bot; 204 on success)
  {
    const match = /^\/bots\/([^/]+)$/.exec(path);
    if (method === "DELETE" && match) {
      const auth = await authenticateUser(req);
      if (!auth.ok) return auth.response;
      return deleteBot(db, auth.user, match[1], req);
    }
  }

  // GET /servers/:serverId/commands
  {
    const match = /^\/servers\/([^/]+)\/commands$/.exec(path);
    if (method === "GET" && match) {
      const auth = await authenticateUser(req);
      if (!auth.ok) return auth.response;
      return listServerCommands(db, auth.user, match[1], req);
    }
  }

  // POST /bot-command  (a member invokes an installed slash command; JWT only)
  if (method === "POST" && path === "/bot-command") {
    const auth = await authenticateUser(req);
    if (!auth.ok) return auth.response;
    return dispatchBotCommand(db, auth.user, req);
  }

  // POST /interactions
  if (method === "POST" && path === "/interactions") {
    const auth = await authenticateUser(req);
    if (!auth.ok) return auth.response;
    return createInteraction(db, auth.user, req);
  }

  // GET /interactions/:id  (the invoking client polls its own interaction)
  {
    const match = /^\/interactions\/([^/]+)$/.exec(path);
    if (method === "GET" && match) {
      const auth = await authenticateUser(req);
      if (!auth.ok) return auth.response;
      if (!isUuid(match[1])) return fail(400, "invalid_interaction_id", req);
      const { data, error } = await auth.user.client
        .from("bot_interactions")
        .select("id, bot_user_id, server_id, channel_id, message_id, custom_id, user_id, payload, created_at, responded_at")
        .eq("id", match[1])
        .maybeSingle();
      if (error) return fail(500, "interaction_lookup_failed", req);
      if (!data) return fail(404, "interaction_not_found", req);
      return json({ interaction: data }, 200, req);
    }
  }

  return fail(404, "not_found", req);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
Deno.serve(async (req: Request): Promise<Response> => {
  try {
    return await handle(req);
  } catch (error) {
    // Never echo the token or request body into logs.
    console.error(`[bot-api] unhandled error: ${error instanceof Error ? error.message : "unknown"}`);
    return fail(500, "internal_error", req);
  }
});
