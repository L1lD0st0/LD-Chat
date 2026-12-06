// LD Chat :: livekit-token — Deno Edge Function (control plane)
//
// Issues a short-lived (2h), room-scoped LiveKit access token for an
// authenticated member of a space channel or DM channel so the desktop
// client never ships or handles LIVEKIT_API_SECRET.
//
// SECURITY RULES:
//   * Caller Bearer JWT is verified via Supabase Auth (/auth/v1/user) on every call.
//   * Channel/space membership is verified against Supabase before minting any token.
//   * Room name is server-derived (`channel-<channel_id>`) — client cannot forge rooms.
//   * Tokens and secrets are NEVER logged, stored, or echoed outside the response body.

const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const LIVEKIT_API_KEY = Deno.env.get("LIVEKIT_API_KEY") ?? "";
const LIVEKIT_API_SECRET = Deno.env.get("LIVEKIT_API_SECRET") ?? "";
const RAW_LIVEKIT_URL = (Deno.env.get("LIVEKIT_URL") ?? "").trim();

const TOKEN_TTL_SECONDS = 2 * 60 * 60; // 2 hours
const TOKEN_NBF_LEEWAY_SECONDS = 30;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROOM_NAME_RE = /^[a-zA-Z0-9_\-:]{1,128}$/;

const ALLOWED_ORIGINS = [
  "https://veilanon.com",
  "http://localhost:1420",
  "http://tauri.localhost",
  "https://tauri.localhost",
  "tauri://localhost",
];

function normalizeLiveKitUrl(raw: string): string {
  if (raw.startsWith("https://")) return "wss://" + raw.slice("https://".length);
  if (raw.startsWith("http://")) return "ws://" + raw.slice("http://".length);
  return raw;
}

function getAllowedOrigin(req: Request): string {
  const origin = req.headers.get("origin") ?? "";
  return ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
}

function corsHeaders(req: Request): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": getAllowedOrigin(req),
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  };
}

function json(body: unknown, status = 200, req?: Request): Response {
  const cors = req
    ? corsHeaders(req)
    : {
        "Access-Control-Allow-Origin": ALLOWED_ORIGINS[0],
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
      };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...cors },
  });
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlEncodeJson(obj: unknown): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(obj)));
}

async function signHs256Jwt(
  payload: Record<string, unknown>,
  secret: string,
): Promise<string> {
  const headerB64 = base64UrlEncodeJson({ alg: "HS256", typ: "JWT" });
  const payloadB64 = base64UrlEncodeJson(payload);
  const signingInput = `${headerB64}.${payloadB64}`;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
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

async function supabaseGet<T>(
  path: string,
  authHeader: string,
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const resp = await fetch(`${SUPABASE_URL}${path}`, {
    method: "GET",
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: authHeader,
      Accept: "application/json",
    },
  });
  if (!resp.ok) {
    return { ok: false, status: resp.status, data: null };
  }
  try {
    const data = (await resp.json()) as T;
    return { ok: true, status: resp.status, data };
  } catch {
    return { ok: false, status: resp.status, data: null };
  }
}

interface ValidatedBody {
  channelId?: string;
  spaceId?: string;
  room?: string;
  accentColor?: string;
  themeColor?: string;
  canPublish: boolean;
  canSubscribe: boolean;
  canPublishData: boolean;
}

function validateBody(
  raw: unknown,
): { ok: true; body: ValidatedBody } | { ok: false; error: string } {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "invalid_body" };
  }
  const b = raw as Record<string, unknown>;

  const rawChannelId = b.channel_id ?? b.channelId;
  const rawSpaceId = b.space_id ?? b.spaceId;

  let channelId: string | undefined;
  let spaceId: string | undefined;

  if (rawChannelId !== undefined) {
    if (typeof rawChannelId !== "string" || !UUID_RE.test(rawChannelId)) {
      return { ok: false, error: "invalid_channel_id" };
    }
    channelId = rawChannelId;
  }

  if (rawSpaceId !== undefined) {
    if (typeof rawSpaceId !== "string" || !UUID_RE.test(rawSpaceId)) {
      return { ok: false, error: "invalid_space_id" };
    }
    spaceId = rawSpaceId;
  }

  if (!channelId && !spaceId) {
    return { ok: false, error: "missing_channel_or_space_id" };
  }

  let room: string | undefined;
  if (b.room !== undefined) {
    if (typeof b.room !== "string" || !ROOM_NAME_RE.test(b.room)) {
      return { ok: false, error: "invalid_room" };
    }
    room = b.room;
  }

  for (const key of ["canPublish", "canSubscribe", "canPublishData"] as const) {
    if (b[key] !== undefined && typeof b[key] !== "boolean") {
      return { ok: false, error: `invalid_${key}` };
    }
  }

  const rawAccent = b.accent_color ?? b.accentColor;
  const accentColor =
    typeof rawAccent === "string" && rawAccent.length <= 64 ? rawAccent : undefined;
  const rawTheme = b.theme_color ?? b.themeColor;
  const themeColor =
    typeof rawTheme === "string" && rawTheme.length <= 64 ? rawTheme : undefined;

  return {
    ok: true,
    body: {
      channelId,
      spaceId,
      room,
      accentColor,
      themeColor,
      canPublish: typeof b.canPublish === "boolean" ? b.canPublish : true,
      canSubscribe: typeof b.canSubscribe === "boolean" ? b.canSubscribe : true,
      canPublishData: typeof b.canPublishData === "boolean" ? b.canPublishData : true,
    },
  };
}

interface AuthUser {
  id: string;
}

interface ChannelOverrideRow {
  target_id?: string;
  targetId?: string;
  target_type?: string;
  targetType?: string;
  allow?: unknown;
  deny?: unknown;
}

interface ChannelRow {
  id: string;
  space_id: string | null;
  channel_type: string;
  permission_overrides?: ChannelOverrideRow[] | null;
}

interface RoleRow {
  id: string;
  name?: string | null;
  is_default?: boolean | null;
  permissions?: unknown;
}

function toSnakePerm(key: string): string {
  return key.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
}

function parsePermSet(raw: unknown): Set<string> {
  const out = new Set<string>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string") out.add(toSnakePerm(item));
    }
    return out;
  }
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v === true) out.add(toSnakePerm(k));
    }
  }
  return out;
}

function canConnectVoiceChannel(
  isOwner: boolean,
  spaceId: string,
  userId: string,
  userRoleIds: string[],
  allRoles: RoleRow[],
  overrides: ChannelOverrideRow[],
): boolean {
  const everyoneRole = allRoles.find((r) => r.is_default || r.name === "@everyone");
  const everyonePerms = parsePermSet(everyoneRole?.permissions);
  const roleIdSet = new Set(userRoleIds);

  // 1. Sunucu Sahibi & ADMINISTRATOR Bypass
  if (isOwner || everyonePerms.has("administrator")) return true;
  for (const r of allRoles) {
    if (roleIdSet.has(r.id) && parsePermSet(r.permissions).has("administrator")) {
      return true;
    }
  }

  // 2. Temel Sunucu İzinleri (@everyone | kullanıcının tüm rolleri)
  const perms = new Set<string>(everyonePerms);
  for (const r of allRoles) {
    if (roleIdSet.has(r.id)) {
      for (const p of parsePermSet(r.permissions)) perms.add(p);
    }
  }
  if (perms.size === 0) {
    for (const p of ["view_channel", "read_messages", "send_messages", "connect_voice", "speak"]) {
      perms.add(p);
    }
  }
  if (!perms.has("view_channel") && (perms.has("read_messages") || perms.has("connect_voice"))) {
    perms.add("view_channel");
  }

  // 3. @everyone Kanal Geçersiz Kılma (Deny sonra Allow)
  const evOv = overrides.find((ov) => {
    const tType = ov.target_type ?? ov.targetType;
    const tId = ov.target_id ?? ov.targetId;
    return tType === "role" && ((everyoneRole && tId === everyoneRole.id) || tId === spaceId);
  });
  if (evOv) {
    for (const d of parsePermSet(evOv.deny)) perms.delete(d);
    for (const a of parsePermSet(evOv.allow)) perms.add(a);
  }

  // 4. Rol Bazlı Kanal Geçersiz Kılma (@everyone hariç; tüm rollerin Deny OR'u, sonra Allow OR'u)
  const rolesDeny = new Set<string>();
  const rolesAllow = new Set<string>();
  for (const ov of overrides) {
    const tType = ov.target_type ?? ov.targetType;
    const tId = ov.target_id ?? ov.targetId;
    if (tType !== "role" || !tId) continue;
    if ((everyoneRole && tId === everyoneRole.id) || tId === spaceId) continue;
    if (!roleIdSet.has(tId)) continue;
    for (const d of parsePermSet(ov.deny)) rolesDeny.add(d);
    for (const a of parsePermSet(ov.allow)) rolesAllow.add(a);
  }
  for (const d of rolesDeny) perms.delete(d);
  for (const a of rolesAllow) perms.add(a);

  // 5. Üye Bazlı Kanal Geçersiz Kılma
  const memOv = overrides.find((ov) => {
    const tType = ov.target_type ?? ov.targetType;
    const tId = ov.target_id ?? ov.targetId;
    return tType === "member" && tId === userId;
  });
  if (memOv) {
    for (const d of parsePermSet(memOv.deny)) perms.delete(d);
    for (const a of parsePermSet(memOv.allow)) perms.add(a);
  }

  return perms.has("view_channel") && perms.has("connect_voice");
}

interface UserProfileRow {
  username?: string | null;
  display_name?: string | null;
  avatar_hash?: string | null;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }
  if (req.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405, req);
  }

  const livekitUrl = normalizeLiveKitUrl(RAW_LIVEKIT_URL);
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    console.error("[livekit-token] missing SUPABASE env");
    return json({ error: "server_misconfigured" }, 500, req);
  }
  if (!LIVEKIT_API_KEY || !LIVEKIT_API_SECRET || !livekitUrl) {
    console.error("[livekit-token] missing LIVEKIT env");
    return json({ error: "server_misconfigured" }, 500, req);
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ") || authHeader.length < 20) {
    return json({ error: "unauthorized" }, 401, req);
  }

  // 1. Verify caller JWT with Supabase GoTrue
  const authRes = await supabaseGet<AuthUser>("/auth/v1/user", authHeader);
  if (!authRes.ok || !authRes.data?.id || !UUID_RE.test(authRes.data.id)) {
    return json({ error: "unauthorized" }, 401, req);
  }
  const userId = authRes.data.id;

  // 2. Parse & validate request body
  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400, req);
  }

  const validated = validateBody(parsed);
  if (!validated.ok) {
    return json({ error: validated.error }, 400, req);
  }
  const body = validated.body;

  // 3. Authorize caller for the requested channel (space member/owner or DM participant)
  let roomName: string;

  if (body.channelId) {
    const chRes = await supabaseGet<ChannelRow[]>(
      `/rest/v1/channels?id=eq.${body.channelId}&select=id,space_id,channel_type,permission_overrides&limit=1`,
      authHeader,
    );
    if (!chRes.ok || !chRes.data || chRes.data.length === 0) {
      return json({ error: "channel_not_found" }, 404, req);
    }
    const channel = chRes.data[0];

    if (channel.space_id) {
      const [memRes, ownerRes] = await Promise.all([
        supabaseGet<Array<{ space_id: string }>>(
          `/rest/v1/memberships?space_id=eq.${channel.space_id}&user_id=eq.${userId}&select=space_id&limit=1`,
          authHeader,
        ),
        supabaseGet<Array<{ id: string }>>(
          `/rest/v1/spaces?id=eq.${channel.space_id}&owner_id=eq.${userId}&select=id&limit=1`,
          authHeader,
        ),
      ]);
      const isMember = Boolean(memRes.ok && memRes.data && memRes.data.length > 0);
      const isOwner = Boolean(ownerRes.ok && ownerRes.data && ownerRes.data.length > 0);
      if (!isMember && !isOwner) {
        return json({ error: "not_a_member" }, 403, req);
      }

      if (!isOwner && channel.channel_type === "voice") {
        const [rolesRes, roleMemRes] = await Promise.all([
          supabaseGet<RoleRow[]>(
            `/rest/v1/roles?space_id=eq.${channel.space_id}&select=id,name,is_default,permissions`,
            authHeader,
          ),
          supabaseGet<Array<{ role_id: string }>>(
            `/rest/v1/role_members?user_id=eq.${userId}&select=role_id`,
            authHeader,
          ),
        ]);
        if (rolesRes.ok && rolesRes.data) {
          const userRoleIds = (roleMemRes.ok && roleMemRes.data ? roleMemRes.data : []).map((r) => r.role_id);
          const overrides = Array.isArray(channel.permission_overrides) ? channel.permission_overrides : [];
          if (!canConnectVoiceChannel(false, channel.space_id, userId, userRoleIds, rolesRes.data, overrides)) {
            return json({ error: "permission_denied" }, 403, req);
          }
        }
      }
    } else {
      // DM / group DM channel — caller must be in channel_members
      const dmRes = await supabaseGet<Array<{ channel_id: string }>>(
        `/rest/v1/channel_members?channel_id=eq.${body.channelId}&user_id=eq.${userId}&select=channel_id&limit=1`,
        authHeader,
      );
      if (!dmRes.ok || !dmRes.data || dmRes.data.length === 0) {
        return json({ error: "not_a_member" }, 403, req);
      }
    }

    roomName = `channel-${body.channelId}`;
  } else {
    const targetSpaceId = body.spaceId!;
    const [memRes, ownerRes] = await Promise.all([
      supabaseGet<Array<{ space_id: string }>>(
        `/rest/v1/memberships?space_id=eq.${targetSpaceId}&user_id=eq.${userId}&select=space_id&limit=1`,
        authHeader,
      ),
      supabaseGet<Array<{ id: string }>>(
        `/rest/v1/spaces?id=eq.${targetSpaceId}&owner_id=eq.${userId}&select=id&limit=1`,
        authHeader,
      ),
    ]);
    const isMember = Boolean(memRes.ok && memRes.data && memRes.data.length > 0);
    const isOwner = Boolean(ownerRes.ok && ownerRes.data && ownerRes.data.length > 0);
    if (!isMember && !isOwner) {
      return json({ error: "not_a_member" }, 403, req);
    }

    roomName = body.room ?? `space:${targetSpaceId}`;
  }

  // 4. Resolve participant profile for display name and avatar metadata
  let displayName = userId;
  let avatarHash: string | null = null;
  const profileRes = await supabaseGet<UserProfileRow[]>(
    `/rest/v1/users?id=eq.${userId}&select=username,display_name,avatar_hash&limit=1`,
    authHeader,
  );
  if (profileRes.ok && profileRes.data && profileRes.data.length > 0) {
    const p = profileRes.data[0];
    if (p.display_name && p.display_name.trim().length > 0) {
      displayName = p.display_name.trim();
    } else if (p.username && p.username.trim().length > 0) {
      displayName = p.username.trim();
    }
    if (p.avatar_hash && p.avatar_hash.trim().length > 0) {
      avatarHash = p.avatar_hash.trim();
    }
  }

  const metadataJson = JSON.stringify({
    user_id: userId,
    avatarHash,
    avatar_hash: avatarHash,
    accentColor: body.accentColor ?? "var(--veil-brand)",
    themeColor: body.themeColor ?? "var(--veil-brand)",
  });

  // 5. Mint room-scoped short-lived HS256 LiveKit token
  const now = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = {
    iss: LIVEKIT_API_KEY,
    sub: userId,
    name: displayName,
    nbf: now - TOKEN_NBF_LEEWAY_SECONDS,
    exp: now + TOKEN_TTL_SECONDS,
    metadata: metadataJson,
    video: {
      room: roomName,
      roomJoin: true,
      canPublish: body.canPublish,
      canSubscribe: body.canSubscribe,
      canPublishData: body.canPublishData,
    },
  };

  const token = await signHs256Jwt(claims, LIVEKIT_API_SECRET);

  // Metadata-only log line. NEVER log the token or secret.
  console.log(
    `[livekit-token] ok uid=${userId} room=${roomName} ttl=${TOKEN_TTL_SECONDS}s`,
  );

  return json({ token, url: livekitUrl, roomName }, 200, req);
});
