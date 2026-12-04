//! Message IPC commands
//! Encryption happens here in Rust before network transmission.
//! Decryption happens here after receiving — UI only sees plaintext via IPC.

use tauri::{Emitter, State};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use chrono::Utc;
use tracing::{info, debug, warn, error};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use std::time::{Duration, Instant};

use crate::state::AppState;
use crate::config;
use crate::error::{VeilError, VeilResult};
use crate::models::message::{Message, MessageType, MessageStatus, Reaction, AttachmentRef, QueuedMessage};
use crate::models::channel::ChannelType;
use crate::crypto::{decrypt_aes_gcm, derive_channel_message_key, derive_message_key, encrypt_aes_gcm};
use crate::crypto::ratchet::{MessageHeader, RatchetState};

/// `messages.iv` is `NOT NULL CHECK (iv <> '')` on Supabase. MLS keeps its
/// nonce inside the ciphertext, so a fixed non-empty placeholder is stored
/// instead of an empty string (which the server rejects with a 400).
pub(crate) const MLS_IV_PLACEHOLDER: &str = "mls";

/// Local-only marker: the row holds plaintext encrypted with the deterministic
/// channel key and is waiting for its MLS group before the real send.
const MLS_PENDING_META: &str = "mls_pending";

/// Hard cap for the remote delivery stage (including channel/membership repair
/// requests). The HTTP client itself is already capped at 10 s per request; this
/// bounds the whole multi-request insert so a send cannot sit for a minute.
const SEND_HTTP_TIMEOUT: Duration = Duration::from_secs(12);

/// Typed, user-facing timeout reason. The local row is always kept.
pub(crate) const SEND_TIMEOUT_MSG: &str =
    "Mesaj gönderilemedi: sunucu yanıt vermedi (zaman aşımı).";

/// How a failed delivery is persisted locally.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SendFailureKind {
    /// Transport outage: keep it in the offline queue and retry automatically.
    Queued,
    /// Server verdict or timeout: keep the local row, show the real reason.
    Failed,
}

/// True when a typed error came from one of our hard stage timeouts.
fn is_timeout_error(e: &VeilError) -> bool {
    match e {
        VeilError::Network(message) => {
            message == SEND_TIMEOUT_MSG
                || message == super::mls::MLS_SYNC_TIMEOUT_MSG
                || message.contains("zaman aşımı")
        }
        // A per-request reqwest timeout (10 s) is a timeout, not a generic
        // offline condition: it must reach the UI as a visible failure.
        VeilError::NetworkError(err) => err.is_timeout(),
        _ => false,
    }
}

/// A timeout must surface as a visible failure, not be downgraded to a silent
/// "queued" (the user would then wait forever for a retry that cannot land).
/// Everything else that is a transport outage keeps the existing queue path.
fn classify_send_failure(e: &VeilError) -> SendFailureKind {
    if is_timeout_error(e) {
        SendFailureKind::Failed
    } else if is_offline_error(e) {
        SendFailureKind::Queued
    } else {
        SendFailureKind::Failed
    }
}

/// Run one blocking stage behind a hard timeout, returning a typed error.
async fn await_stage<T, F>(stage: &'static str, budget: Duration, future: F) -> VeilResult<T>
where
    F: std::future::Future<Output = VeilResult<T>>,
{
    match tokio::time::timeout(budget, future).await {
        Ok(result) => result,
        Err(_) => {
            warn!(
                "SEND_MESSAGE_TIMEOUT stage={} timeout_ms={}",
                stage,
                budget.as_millis()
            );
            Err(VeilError::Network(SEND_TIMEOUT_MSG.into()))
        }
    }
}

/// Mark the already-persisted local row as failed and tell the UI why.
/// The row is never deleted: a failed message must stay visible and retryable.
async fn mark_local_send_failed(
    state: &AppState,
    channel_id: &Uuid,
    message_id: &Uuid,
    error: &VeilError,
) {
    {
        let db = state.db.read().await;
        if let Err(update_err) = db.update_message_status(message_id, &MessageStatus::Failed) {
            warn!(
                "Could not mark message {} failed locally: {}",
                message_id, update_err
            );
        }
    }
    let _ = state.app.emit(
        "veilanon:message-failed",
        serde_json::json!({
            "channelId": channel_id.to_string(),
            "messageId": message_id.to_string(),
            "error": error.to_string(),
        }),
    );
}

// ── DM ratchet helpers ──────────────────────────────────────────────────────

/// Deterministic root key for a 1:1 DM: HKDF over the identity-level X25519
/// shared secret, salted with the canonically-ordered user ids so both sides
/// derive identical material without any pre-key exchange round trip.
fn derive_dm_root_key(dh_shared: &[u8; 32], a: &uuid::Uuid, b: &uuid::Uuid) -> VeilResult<[u8; 32]> {
    use ring::hkdf;
    let (lo, hi) = if a < b { (a, b) } else { (b, a) };
    let mut salt = Vec::with_capacity(16 + 16 + 16);
    salt.extend_from_slice(b"veilanon-dm-v1");
    salt.extend_from_slice(lo.as_bytes());
    salt.extend_from_slice(hi.as_bytes());
    let prk = hkdf::Salt::new(hkdf::HKDF_SHA256, &salt).extract(dh_shared);
    let mut okm = [0u8; 32];
    prk.expand(&[b"veilanon-root"], hkdf::HKDF_SHA256)
        .map_err(|_| VeilError::KeyDerivationError)?
        .fill(&mut okm)
        .map_err(|_| VeilError::KeyDerivationError)?;
    Ok(okm)
}

fn channel_is_dm(db: &crate::db::Database, channel_id: &uuid::Uuid) -> VeilResult<bool> {
    let ct = db.channel_type_of(channel_id)?;
    Ok(matches!(ct.as_deref(), Some("dm" | "direct_message" | "directmessage")))
}

fn channel_is_e2ee(db: &crate::db::Database, channel_id: &uuid::Uuid) -> VeilResult<bool> {
    let rows = db.query_row(
        "SELECT is_e2ee FROM channels WHERE id = ?1",
        rusqlite::params![channel_id.to_string()],
        |r| r.get::<_, i64>(0),
    );
    Ok(rows.unwrap_or(0) != 0)
}

/// Fetch the peer's registered device DH public key from Supabase and cache it
/// in the local profile. `None` when offline / not registered (best-effort).
async fn refresh_peer_device_key(
    state: &AppState,
    peer: &uuid::Uuid,
) -> VeilResult<Option<String>> {
    if !config::configured("VEILANON_SUPABASE_URL") {
        return Ok(None);
    }
    let rows = {
        let network = state.network.read().await;
        let filter = format!("user_id=eq.{}&select=public_key,signing_public_key", peer);
        network
            .api
            .select::<serde_json::Value>("devices", &filter, Some("created_at.desc"), Some(1))
            .await
    };
    let Ok(rows) = rows else { return Ok(None) };
    let Some(pk) = rows
        .first()
        .and_then(|dev| dev.get("public_key"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    else {
        return Ok(None);
    };
    let spk = rows
        .first()
        .and_then(|dev| dev.get("signing_public_key"))
        .and_then(|v| v.as_str());
    let db = state.db.read().await;
    let profile = db.get_profile_by_id(peer).ok().flatten();
    let uname = profile.as_ref().map(|p| p.0.as_str()).unwrap_or("");
    let disp = profile.as_ref().map(|p| p.1.as_str()).unwrap_or("");
    let av = profile.as_ref().and_then(|p| p.2.as_deref());
    if let Err(e) = db.upsert_profile(peer, uname, disp, av, Some(pk), spk, None, None, None) {
        warn!("Could not cache device key for peer {}: {}", peer, e);
    }
    Ok(Some(pk.to_string()))
}

/// Drop a DM ratchet session that can no longer work (wrong key pairing, stale
/// format) so the next load rebuilds it from the device keys.
async fn reset_dm_session(
    state: &AppState,
    channel_id: &uuid::Uuid,
    reason: &str,
    drop_cached_keys: bool,
) {
    let db = state.db.read().await;
    match db.delete_dm_session(channel_id) {
        Ok(()) => warn!(
            "DM_SESSION_RESET channel={} reason={} cached_keys_dropped={}",
            channel_id, reason, drop_cached_keys
        ),
        Err(e) => error!(
            "DM_SESSION_RESET_FAILED channel={} reason={} error={}",
            channel_id, reason, e
        ),
    }
    if drop_cached_keys {
        if let Err(e) = db.delete_message_keys_for_channel(channel_id) {
            warn!("Could not drop cached DM message keys for {}: {}", channel_id, e);
        }
    }
}

/// Load the persisted ratchet session for a DM channel, or establish a fresh
/// one from the device-level DH agreement. Returns (state, peer_id).
///
/// A persisted session is only reused when it passes the fingerprint check:
/// same session version, established with THIS device's DH key and the peer's
/// current device DH key. Anything else (a session written by an older build,
/// or one whose header key never matched its private key) is deleted and
/// rebuilt — otherwise the broken chains are reloaded and re-saved on every
/// open and the conversation stays locked forever.
async fn load_or_create_ratchet(
    state: &AppState,
    channel_id: &uuid::Uuid,
) -> VeilResult<(RatchetState, uuid::Uuid)> {
    let db_key = state.get_db_key().await.ok_or(VeilError::Unauthenticated)?;
    let identity = state
        .identity
        .read()
        .await
        .clone()
        .ok_or(VeilError::Unauthenticated)?;
    let device = state
        .device_identity
        .read()
        .await
        .clone()
        .ok_or(VeilError::Unauthenticated)?;
    // Source of truth for the header key: the public half of the key that
    // actually performs DH. `identity.identity_key_public` is a DB column and
    // can be stale (never refreshed on unlock), which is what used to put a
    // non-matching key in the header while the private key stayed the device
    // one — every peer then derived a different chain and failed to decrypt.
    let own_dh_public = device.dh_public_hex();

    let loaded = {
        let db = state.db.read().await;
        db.load_dm_session(channel_id, Some(&db_key))?
    };
    if let Some((peer, json, version)) = loaded {
        let version_ok = version == crate::db::Database::DM_SESSION_VERSION;
        match serde_json::from_str::<RatchetState>(&json) {
            Ok(ratchet) if version_ok && ratchet.own_device_public.eq_ignore_ascii_case(&own_dh_public) => {
                let mut peer_pub = {
                    let db = state.db.read().await;
                    db.get_profile_dh_public(&peer)?
                };
                if peer_pub.is_none() {
                    peer_pub = refresh_peer_device_key(state, &peer).await.unwrap_or(None);
                }
                let matches = |r: &RatchetState, p: &str| r.session_matches(&own_dh_public, p);
                match peer_pub {
                    // Peer key unknown: cannot verify the remote half — keep it.
                    None => return Ok((ratchet, peer)),
                    Some(peer_pub) if matches(&ratchet, &peer_pub) => return Ok((ratchet, peer)),
                    Some(_) => {
                        // The cached peer key may be the stale one: refresh once.
                        if let Ok(Some(fresh)) = refresh_peer_device_key(state, &peer).await {
                            if matches(&ratchet, &fresh) {
                                return Ok((ratchet, peer));
                            }
                        }
                        reset_dm_session(state, channel_id, "peer_key_changed", false).await;
                    }
                }
            }
            Ok(_) => {
                // Key pairing changed. An old-format row's cached message keys
                // are not trustworthy either, so they go with the session.
                reset_dm_session(
                    state,
                    channel_id,
                    if version_ok { "own_key_changed" } else { "session_version" },
                    !version_ok,
                )
                .await;
            }
            Err(_) => reset_dm_session(state, channel_id, "unreadable_state", false).await,
        }
    }

    let members = {
        let db = state.db.read().await;
        db.list_channel_members(channel_id)?
    };
    let mut peer_opt = members.iter().find(|m| **m != identity.id).copied();

    if peer_opt.is_none() && config::configured("VEILANON_SUPABASE_URL") {
        let cm_filter = format!("channel_id=eq.{}", channel_id);
        let cm_rows = {
            let network = state.network.read().await;
            network
                .api
                .select::<serde_json::Value>("channel_members", &cm_filter, None, Some(10))
                .await
                .unwrap_or_default()
        };
        for r in cm_rows {
            if let Some(uid_str) = r.get("user_id").and_then(|v| v.as_str()) {
                if let Ok(uid) = Uuid::parse_str(uid_str) {
                    let _ = state.db.read().await.add_channel_member(channel_id, &uid);
                    if uid != identity.id {
                        peer_opt = Some(uid);
                    }
                }
            }
        }
    }
    let peer = peer_opt.ok_or_else(|| VeilError::InvalidInput("DM channel has no peer member".into()))?;

    let mut peer_dh = {
        let db = state.db.read().await;
        db.get_profile_dh_public(&peer)?
    };
    if peer_dh.as_deref().unwrap_or("").is_empty() {
        if config::configured("VEILANON_SUPABASE_URL") {
            // 1. Fetch user profile from users table (display data only).
            let u_filter = format!("id=eq.{}&select=id,username,display_name,avatar_hash", peer);
            let u_rows = {
                let network = state.network.read().await;
                network
                    .api
                    .select::<serde_json::Value>("users", &u_filter, None, Some(1))
                    .await
                    .unwrap_or_default()
            };
            if let Some(u) = u_rows.first() {
                let uname = u.get("username").and_then(|v| v.as_str()).unwrap_or("");
                let disp = u.get("display_name").and_then(|v| v.as_str()).unwrap_or("");
                let av = u.get("avatar_hash").and_then(|v| v.as_str());
                let db = state.db.read().await;
                let _ = db.upsert_profile(&peer, uname, disp, av, None, None, None, None, None);
            }

            // 2. The peer's DEVICE DH public key — the only key the peer's
            //    ratchet header can carry (`devices.public_key`, never the
            //    identity/signing key).
            peer_dh = refresh_peer_device_key(state, &peer).await.unwrap_or(None);
        }
    }
    let peer_dh = match peer_dh.filter(|k| !k.is_empty()) {
        Some(key) => key,
        None => {
            // Fallback: peer'in DH key'i hala yoksa, yerel profil önbelleğine bak
            // (peer henüz cihaz anahtarı kaydetmemiş olabilir).
            let db = state.db.read().await;
            let profile = db.get_profile_by_id(&peer).ok().flatten();
            drop(db);

            if let Some((_uname, _disp, _av, Some(dh_key), _spk)) = profile {
                dh_key
            } else {
                info!("DM peer {} has no public key yet; message will be queued", peer);
                return Err(VeilError::PeerKeyMissing);
            }
        }
    };

    let shared = device.dh_agree(&peer_dh)?;
    // Both sides must land on the same root: `derive_dm_root_key` sorts the two
    // user ids, so the argument order cannot change the result.
    debug_assert_eq!(
        derive_dm_root_key(&shared, &identity.id, &peer)?,
        derive_dm_root_key(&shared, &peer, &identity.id)?,
        "DM root key must be order-independent"
    );
    let root = derive_dm_root_key(&shared, &identity.id, &peer)?;
    // Header key and DH private key MUST belong to the same pair — the DEVICE
    // key, never the stored identity row. A peer verifies `header.dh_public`
    // against the device key it fetched for us; a mismatch triggers a bogus DH
    // ratchet and an "invalid tag" on every single message.
    let ratchet = RatchetState::new(device.dh_private_bytes(), &own_dh_public, &peer_dh, root)?;
    // Persist immediately: a concurrent read must load this session instead of
    // creating a second one. The "key ready" UI event is emitted by
    // `decrypt_batch` only when a rebuild actually decrypts something — emitting
    // it here on every creation caused a sync ↔ reload feedback loop.
    {
        let ratchet_json =
            serde_json::to_string(&ratchet).map_err(|_| VeilError::SerializationError)?;
        let db = state.db.read().await;
        if let Err(e) = db.save_dm_session(channel_id, &peer, &ratchet_json, Some(&db_key)) {
            warn!("Could not persist new DM session for {}: {}", channel_id, e);
        }
    }
    Ok((ratchet, peer))
}

/// Encrypt a message with the DM ratchet; returns (ciphertext_b64, iv_b64, header_json).
/// The send-chain message key is cached for `message_id` so this client can
/// re-read its own message without pushing it through the receiving chain.
async fn ratchet_encrypt(
    state: &AppState,
    channel_id: &uuid::Uuid,
    message_id: &uuid::Uuid,
    plaintext: &[u8],
) -> VeilResult<(String, String, String)> {
    let (mut ratchet, peer) = load_or_create_ratchet(state, channel_id).await?;
    let (header, ciphertext, nonce, msg_key) = ratchet.encrypt(plaintext)?;
    let header_json =
        serde_json::to_string(&header).map_err(|_| VeilError::SerializationError)?;
    let db_key = state.get_db_key().await;
    let db = state.db.read().await;
    if let Some(ref key) = db_key {
        if let Err(e) = db.save_message_key(message_id, &msg_key, Some(key)) {
            // Non-fatal: the message is still sent; only local history re-read
            // of this message degrades to a "locked" placeholder.
            warn!("Could not cache DM message key for {}: {}", message_id, e);
        }
    }
    let ratchet_json = serde_json::to_string(&ratchet).map_err(|_| VeilError::SerializationError)?;
    db.save_dm_session(channel_id, &peer, &ratchet_json, db_key.as_ref())?;
    Ok((B64.encode(&ciphertext), B64.encode(&nonce), header_json))
}

/// Decrypt a message from the locally cached per-message key only.
/// Used for our OWN messages: the send chain key was cached at send time, and
/// running them through `RatchetState::decrypt` would advance the RECEIVING
/// chain (`chain_key_recv`/`recv_count`), desyncing every later incoming
/// message from the peer.
fn decrypt_with_cached_key(
    db: &crate::db::Database,
    db_key: &[u8; 32],
    msg: &Message,
) -> Option<String> {
    let key = db.get_message_key(&msg.id, Some(db_key)).ok().flatten()?;
    let ct = B64.decode(&msg.ciphertext).ok()?;
    let nonce = B64.decode(&msg.iv).ok()?;
    let plaintext = decrypt_aes_gcm(&key, &ct, &nonce).ok()?;
    String::from_utf8(plaintext).ok()
}

/// Decrypt one message through a loaded ratchet session (may advance chains).
/// The derived message key is cached so later reads don't advance the chain.
/// `Err(reason)` carries the real failure for `DM_DECRYPT_FAILED` logging.
fn ratchet_decrypt(
    db: &crate::db::Database,
    db_key: &[u8; 32],
    ratchet: &mut RatchetState,
    msg: &Message,
) -> Result<String, String> {
    let b64 = |s: &str| B64.decode(s).map_err(|e| format!("bad_base64:{e}"));
    if let Ok(Some(key)) = db.get_message_key(&msg.id, Some(db_key)) {
        let ct = b64(&msg.ciphertext)?;
        let nonce = b64(&msg.iv)?;
        match decrypt_aes_gcm(&key, &ct, &nonce) {
            Ok(plaintext) => {
                return String::from_utf8(plaintext).map_err(|_| "bad_utf8".to_string())
            }
            // A cached key that no longer opens its message must not shadow the
            // ratchet forever: drop it and fall through to a live attempt.
            Err(e) => {
                let _ = db.delete_message_key(&msg.id);
                debug!("Dropped stale cached DM key for {}: {}", msg.id, e);
            }
        }
    }

    let meta = msg.crypto_meta.as_deref().ok_or("missing_header")?;
    let header: MessageHeader =
        serde_json::from_str(meta).map_err(|e| format!("bad_header:{e}"))?;
    let ct = b64(&msg.ciphertext)?;
    let nonce = b64(&msg.iv)?;
    let (plaintext, msg_key) = ratchet
        .decrypt(&header, &ct, &nonce)
        .map_err(|e| e.to_string())?;
    let _ = db.save_message_key(&msg.id, &msg_key, Some(db_key));
    String::from_utf8(plaintext).map_err(|_| "bad_utf8".to_string())
}

/// True when a message's ratchet counter is behind the live session's receive
/// counter — the live chain has already moved past it, so feeding it to
/// `RatchetState::decrypt` would only advance the chain further without
/// decrypting. Such messages go through the isolated retry pass instead.
fn ratchet_header_behind(
    msg: &Message,
    ratchet: Option<&(RatchetState, uuid::Uuid)>,
) -> bool {
    let Some((state, _)) = ratchet else { return false };
    let Some(header) = msg
        .crypto_meta
        .as_deref()
        .and_then(|meta| serde_json::from_str::<MessageHeader>(meta).ok())
    else {
        return false;
    };
    header.message_count < state.recv_count
}

fn response_from_message(msg: &Message, content: String, sender: SenderInfo) -> MessageResponse {    MessageResponse {
        id: msg.id.to_string(),
        channel_id: msg.channel_id.to_string(),
        sender_id: msg.sender_id.to_string(),
        sender_name: sender.name,
        sender_avatar_hash: sender.avatar_hash,
        sender_role_color: sender.role_color,
        content: Some(content),
        message_type: format!("{:?}", msg.message_type).to_lowercase(),
        status: format!("{:?}", msg.status).to_lowercase(),
        reply_to_id: msg.reply_to_id.map(|id| id.to_string()),
        pinned: msg.pinned,
        reactions: msg.reactions.clone(),
        attachments: msg.attachments.clone(),
        edited_at: msg.edited_at.map(|dt| dt.timestamp()),
        created_at: msg.created_at.timestamp(),
        deleted_at: msg.deleted_at.map(|dt| dt.timestamp()),
        disappears_at: msg.disappears_at.map(|dt| dt.timestamp()),
    }
}

/// Sender display metadata attached to every message response — lets the UI
/// render real names/avatars and role colors without extra IPC round-trips.
#[derive(Default, Clone)]
pub struct SenderInfo {
    pub name: Option<String>,
    pub avatar_hash: Option<String>,
    pub role_color: Option<String>,
}

/// Resolve a sender's display name, avatar and (in space channels) their
/// highest-coloured role for the channel's space. Best-effort: any missing
/// piece falls back to None and the UI renders the sender id.
fn resolve_sender_info(
    db: &crate::db::Database,
    channel_id: &Uuid,
    sender_id: &Uuid,
    identity: Option<&crate::models::user::Identity>,
) -> SenderInfo {
    let mut info = SenderInfo::default();
    if let Some(identity) = identity {
        if identity.id == *sender_id {
            info.name = Some(identity.display_name.clone());
            info.avatar_hash = identity.avatar_hash.clone();
        }
    }
    if info.name.is_none() {
        if let Ok(Some((_, display_name, avatar_hash, _, _))) = db.get_profile_by_id(sender_id) {
            info.name = Some(display_name);
            info.avatar_hash = avatar_hash;
        }
    }
    if let Ok(Some(channel)) = db.get_channel(channel_id, None) {
        if let Some(space_id) = channel.space_id {
            if let Ok(members) = db.list_space_members(&space_id) {
                if let Some(member) = members.iter().find(|m| m.user_id == *sender_id) {
                    if info.name.is_none() && !member.display_name.is_empty() {
                        info.name = Some(member.display_name.clone());
                    } else if info.name.is_none() && !member.username.is_empty() {
                        info.name = Some(member.username.clone());
                    }
                    if info.avatar_hash.is_none() && member.avatar_hash.is_some() {
                        info.avatar_hash = member.avatar_hash.clone();
                    }
                    if let Ok(roles) = db.list_roles(&space_id) {
                        for role_id in &member.role_ids {
                            if let Some(role) = roles.iter().find(|r| r.id == *role_id) {
                                if let Some(color) = &role.color {
                                    if !color.is_empty() {
                                        info.role_color = Some(color.clone());
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    info
}

/// Decrypt a message batch, advancing/persisting the DM ratchet when the
/// channel is a 1:1 DM. Messages that cannot be decrypted are NEVER skipped
/// silently: each one is retried once behind a key refresh and, if it still
/// fails, returned as a `locked` placeholder — persisted with `status = locked`
/// so a later sync retries it once the key/session arrives.
async fn decrypt_batch(
    state: &AppState,
    channel_id: &uuid::Uuid,
    messages: Vec<Message>,
) -> VeilResult<Vec<MessageResponse>> {
    let db_key = state.get_db_key().await.ok_or(VeilError::Unauthenticated)?;
    let identity = state.get_or_restore_identity().await.clone();
    let self_id = identity.as_ref().map(|i| i.id);

    let (is_dm, is_e2ee) = {
        let db = state.db.read().await;
        let mut is_dm = channel_is_dm(&db, channel_id)?;
        if !is_dm && messages.iter().any(|m| m.crypto_meta.as_deref().map(|s| s.contains("dh_public")).unwrap_or(false)) {
            is_dm = true;
        }
        let is_e2ee = !is_dm && channel_is_e2ee(&db, channel_id)?;
        (is_dm, is_e2ee)
    };

    // Key readiness before decryption: without a live Supabase session the peer
    // device key / MLS welcome lookups 401 and look like "no key yet".
    if (is_dm || is_e2ee) && config::configured("VEILANON_SUPABASE_URL") {
        super::auth::ensure_supabase_session(state).await;
    }

    let mut ratchet: Option<(RatchetState, uuid::Uuid)> = None;
    let mut mls_decrypted: Option<std::collections::HashMap<Uuid, String>> = None;
    if is_dm {
        match load_or_create_ratchet(state, channel_id).await {
            Ok(pair) => ratchet = Some(pair),
            Err(e) => warn!(
                "DM key unavailable while reading channel {}: {} (messages stay locked)",
                channel_id, e
            ),
        }
    } else if is_e2ee {
        match super::mls::decrypt_channel_messages(state, channel_id, &messages).await {
            Ok(map) => mls_decrypted = Some(map),
            Err(e) => error!("MLS decryption failed for channel {}: {}", channel_id, e),
        }
    }

    let mut decrypted: Vec<Option<String>> = Vec::with_capacity(messages.len());
    {
        let db_guard = state.db.read().await;
        for msg in &messages {
            // Own DM messages are read from the cached send key only — pushing
            // them through the ratchet would advance the receiving chain.
            let own = Some(msg.sender_id) == self_id;
            // A message behind the current receive counter cannot be decrypted by
            // the live session (its keys were skipped long ago). Route it to the
            // isolated retry below instead of advancing/desyncing the session.
            let behind = is_dm && !own && ratchet_header_behind(msg, ratchet.as_ref());
            let content = if is_dm {
                if own {
                    decrypt_with_cached_key(&db_guard, &db_key, msg)
                } else if behind {
                    None
                } else {
                    match ratchet.as_mut() {
                        Some((r, _)) => match ratchet_decrypt(&db_guard, &db_key, r, msg) {
                            Ok(plaintext) => Some(plaintext),
                            Err(reason) => {
                                error!(
                                    "DM_DECRYPT_FAILED channel={} message={} reason={}",
                                    channel_id, msg.id, reason
                                );
                                None
                            }
                        },
                        None => None,
                    }
                }
            } else if is_e2ee {
                mls_decrypted.as_mut().and_then(|map| map.remove(&msg.id))
            } else {
                decrypt_message_content(&db_key, msg)
            };
            decrypted.push(content);
        }
    }

    // Retry once behind a real key refresh: the DM session is dropped and rebuilt
    // from the device keys after re-fetching the peer's device key (the old code
    // re-loaded the same broken row, so the retry could never succeed); for MLS a
    // fresh handshake sync may consume a Welcome or apply pending Commits that
    // arrived after the first attempt.
    let mut session_rebuilt = false;
    let mut recovered_after_rebuild = 0usize;
    let failed_idx: Vec<usize> = decrypted
        .iter()
        .enumerate()
        .filter(|(_, c)| c.is_none())
        .map(|(i, _)| i)
        .collect();
    // Only a peer message that failed justifies rebuilding the DM session; our
    // own unreadable rows just mean their cached send key is gone (DB key
    // rotation), which a rebuild cannot fix.
    let peer_failed = failed_idx
        .iter()
        .any(|i| Some(messages[*i].sender_id) != self_id);
    if !failed_idx.is_empty() {
        if is_dm {
            let peer_id = ratchet.as_ref().map(|(_, peer)| *peer);
            if let (Some(peer), true) = (peer_id, peer_failed) {
                let _ = refresh_peer_device_key(state, &peer).await;
                reset_dm_session(state, channel_id, "decrypt_failed", false).await;
                if let Ok((mut fresh, _)) = load_or_create_ratchet(state, channel_id).await {
                    session_rebuilt = true;
                    let db_guard = state.db.read().await;
                    for idx in &failed_idx {
                        let msg = &messages[*idx];
                        if Some(msg.sender_id) == self_id {
                            continue;
                        }
                        match ratchet_decrypt(&db_guard, &db_key, &mut fresh, msg) {
                            Ok(content) => {
                                decrypted[*idx] = Some(content);
                                recovered_after_rebuild += 1;
                            }
                            Err(reason) => error!(
                                "DM_DECRYPT_FAILED channel={} message={} reason={} attempt=rebuild",
                                channel_id, msg.id, reason
                            ),
                        }
                    }
                    // Persist the rebuilt session so the retried messages and any
                    // later ones stay readable. Messages that still fail keep
                    // `status = locked` (handled below) and are retried on the
                    // next sync.
                    if let Ok(json) = serde_json::to_string(&fresh) {
                        let _ = db_guard.save_dm_session(channel_id, &peer, &json, Some(&db_key));
                    }
                    // Only a real recovery means "the peer key just became
                    // usable": pending DMs can flush and locked rows can be
                    // retried by the UI. Emitting on every rebuild (even when
                    // zero messages decrypted) caused an infinite
                    // sync → dm-key-ready → reload loop.
                    if recovered_after_rebuild > 0 {
                        info!(
                            "DM_KEY_READY channel={} peer={} recovered={}",
                            channel_id, peer, recovered_after_rebuild
                        );
                        let _ = state.app.emit(
                            "veilanon:dm-key-ready",
                            serde_json::json!({
                                "channelId": channel_id.to_string(),
                                "peerId": peer.to_string(),
                                "recovered": recovered_after_rebuild,
                            }),
                        );
                    }
                }
            }
        } else if is_e2ee {
            if let Err(e) = super::mls::sync_channel_with_timeout(state, channel_id).await {
                warn!("MLS retry sync failed for channel {}: {}", channel_id, e);
            }
            if let Ok(map) = super::mls::decrypt_channel_messages(state, channel_id, &messages).await {
                for idx in &failed_idx {
                    if let Some(content) = map.get(&messages[*idx].id) {
                        decrypted[*idx] = Some(content.clone());
                    }
                }
            }
        }
    }

    let mut responses = Vec::with_capacity(messages.len());
    let db_guard = state.db.read().await;
    let mut sender_cache: std::collections::HashMap<Uuid, SenderInfo> = std::collections::HashMap::new();
    for (i, msg) in messages.iter().enumerate() {
        let content_str = decrypted[i].take();
        let locked = content_str.is_none() && msg.attachments.is_empty();
        // A DM message we could not even encrypt yet keeps its "waiting for the
        // peer key" state instead of being relabelled as a decrypt failure.
        let waiting_key = locked && msg.status == MessageStatus::WaitingKey;
        if locked {
            error!(
                "Message {} in channel {} could not be decrypted ({}); showing locked placeholder",
                msg.id,
                channel_id,
                if is_dm { "dm-ratchet" } else if is_e2ee { "mls" } else { "channel-key" }
            );
            // Persist the marker so `sync_messages` retries this row once the
            // key/session becomes available instead of skipping it as "already
            // present".
            if !waiting_key {
                let _ = db_guard.update_message_status(&msg.id, &MessageStatus::Locked);
            }
        } else if msg.status == MessageStatus::Locked {
            let _ = db_guard.update_message_status(&msg.id, &MessageStatus::Sent);
        }
        let sender = sender_cache
            .entry(msg.sender_id)
            .or_insert_with(|| {
                resolve_sender_info(&db_guard, channel_id, &msg.sender_id, identity.as_ref())
            })
            .clone();
        let mut response = response_from_message(msg, content_str.unwrap_or_default(), sender);
        if locked {
            response.status = if waiting_key { "waiting_key" } else { "locked" }.into();
            response.content = None;
        }
        responses.push(response);
    }
    drop(db_guard);

    // A rebuilt session is authoritative: saving the pre-reset state over it
    // would re-poison the conversation.
    if !session_rebuilt {
        if let Some((ratchet, peer)) = ratchet {
            let db = state.db.read().await;
            let ratchet_json =
                serde_json::to_string(&ratchet).map_err(|_| VeilError::SerializationError)?;
            db.save_dm_session(channel_id, &peer, &ratchet_json, Some(&db_key))?;
        }
    }
    Ok(responses)
}

/// Purge locally expired disappearing messages; best-effort.
pub(crate) async fn purge_expired(state: &AppState) {
    let removed = state.db.read().await.purge_expired_messages();
    if let Ok(n) = removed {
        if n > 0 {
            info!("Purged {} expired message(s)", n);
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // message_type part of IPC contract; parsed by client
pub struct SendMessageInput {
    pub channel_id: String,
    pub content: String, // Plaintext — encrypted here in Rust
    /// Optional client-generated message id (the optimistic bubble id). Reusing
    /// it keeps the local row, the server row and the UI bubble on one id, so a
    /// retry or a sync can reconcile by id instead of guessing by content.
    #[serde(default)]
    pub message_id: Option<String>,
    pub message_type: Option<String>,
    pub reply_to_id: Option<String>,
    pub disappear_seconds: Option<u64>,
    /// Optional encrypted-file attachments (uploaded via upload_file first).
    #[serde(default)]
    pub attachments: Vec<AttachmentRef>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageResponse {
    pub id: String,
    pub channel_id: String,
    pub sender_id: String,
    pub sender_name: Option<String>,
    pub sender_avatar_hash: Option<String>,
    pub sender_role_color: Option<String>,
    pub content: Option<String>,  // Decrypted content — only in IPC response
    pub message_type: String,
    pub status: String,
    pub reply_to_id: Option<String>,
    pub pinned: bool,
    pub reactions: Vec<Reaction>,
    pub attachments: Vec<AttachmentRef>,
    pub edited_at: Option<i64>,
    pub created_at: i64,
    pub deleted_at: Option<i64>,
    pub disappears_at: Option<i64>,
}

/// True when a send failure is a transport outage (retry later from the offline
/// queue) rather than a server verdict (RLS/401/403/validation — never retried
/// silently).
fn is_offline_error(e: &VeilError) -> bool {
    match e {
        VeilError::NetworkError(_)
        | VeilError::Network(_)
        | VeilError::WebSocketError
        | VeilError::RateLimitError => true,
        VeilError::ServerError { code } => *code >= 500,
        // No control plane configured: keep it in the offline queue like a
        // transport outage.
        VeilError::NotConfigured(_) => true,
        _ => false,
    }
}

/// True when the MLS group for this channel cannot encrypt yet (no Welcome
/// consumed / channel not initialized). That is a "wait", not a "fail".
fn is_mls_pending(e: &VeilError) -> bool {
    matches!(e, VeilError::InvalidInput(message) if message == super::mls::MLS_PENDING_HANDSHAKE_MSG)
}

/// HTTP status a send failure maps to, for the permanent insert log line.
fn http_status_of(e: &VeilError) -> u16 {
    match e {
        VeilError::InvalidInput(_) => 400,
        VeilError::Unauthenticated => 401,
        VeilError::PermissionDenied => 403,
        VeilError::RateLimitError => 429,
        VeilError::ServerError { code } => *code,
        _ => 0,
    }
}

/// Wire payload for the `messages` table. `ciphertext`/`iv`/`crypto_meta` are
/// parameters so the waiting-key flush can send the re-encrypted values without
/// mutating the in-memory row.
fn message_payload(
    message: &Message,
    ciphertext: &str,
    iv: &str,
    crypto_meta: Option<&str>,
) -> serde_json::Value {
    let payload = serde_json::json!({
        "id": message.id.to_string(),
        "channel_id": message.channel_id.to_string(),
        "sender_id": message.sender_id.to_string(),
        "sender_device_id": message.sender_device_id.to_string(),
        "ciphertext": ciphertext,
        "iv": iv,
        "crypto_meta": crypto_meta,
        "message_type": match &message.message_type {
            MessageType::File => "file",
            MessageType::Image => "image",
            MessageType::Video => "video",
            MessageType::Audio => "audio",
            MessageType::System => "system",
            MessageType::Call => "call",
            MessageType::Text => "text",
        },
        "reply_to_id": message.reply_to_id.map(|r| r.to_string()),
        "pinned": message.pinned,
        "attachments": message.attachments,
        "schema_version": 1,
        "client_created_at": message.created_at.to_rfc3339(),
        "disappears_at": message.disappears_at.map(|dt| dt.to_rfc3339()),
    });
    // Supabase columns are NOT NULL with defaults; JSON null is rejected with
    // 400, so drop nulls and let the DB default apply.
    match payload {
        serde_json::Value::Object(map) => {
            serde_json::Value::Object(map.into_iter().filter(|(_, v)| !v.is_null()).collect())
        }
        other => other,
    }
}

/// Remember the sender as a channel member so Supabase Realtime keeps delivering
/// this channel's rows to them.
async fn remember_sender_membership(
    state: &AppState,
    channel_id: &uuid::Uuid,
    identity_id: &uuid::Uuid,
) {
    let network = state.network.read().await;
    if let Err(e) = network
        .api
        .upsert(
            "channel_members",
            &serde_json::json!({
                "channel_id": channel_id.to_string(),
                "user_id": identity_id.to_string(),
            }),
            "channel_id,user_id",
        )
        .await
    {
        warn!("Could not ensure sender channel_members row for {}: {}", channel_id, e);
    }
}

/// Insert one already-encrypted message row and prove it landed.
///
/// Returns `Ok(())` only when the server wrote a row. A transport failure comes
/// back as an offline error (caller keeps the offline queue); everything else is
/// a real rejection (expired session, RLS, missing channel → FK) and must reach
/// the UI instead of being downgraded to a silent "queued".
async fn insert_message_remote(
    state: &AppState,
    channel_id: &uuid::Uuid,
    identity_id: &uuid::Uuid,
    payload: &serde_json::Value,
) -> VeilResult<()> {
    let message_id = payload
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let started = Instant::now();
    let result = await_stage(
        "http_insert",
        SEND_HTTP_TIMEOUT,
        insert_message_remote_inner(state, channel_id, identity_id, payload),
    )
    .await;
    // A request-level reqwest timeout happens before the outer 12 s cap; turn it
    // into the same typed, user-facing timeout reason.
    let result = match result {
        Err(VeilError::NetworkError(err)) if err.is_timeout() => {
            warn!(
                "SEND_MESSAGE_TIMEOUT channel={} message={} stage=http_insert cause=request_timeout",
                channel_id, message_id
            );
            Err(VeilError::Network(SEND_TIMEOUT_MSG.into()))
        }
        other => other,
    };
    match &result {
        Ok(()) => info!(
            "SEND_MESSAGE_TIMING channel={} message={} stage=http_insert elapsed_ms={} status=ok",
            channel_id,
            message_id,
            started.elapsed().as_millis()
        ),
        Err(e) if is_timeout_error(e) => warn!(
            "SEND_MESSAGE_TIMEOUT channel={} message={} stage=http_insert timeout_ms={} elapsed_ms={}",
            channel_id,
            message_id,
            SEND_HTTP_TIMEOUT.as_millis(),
            started.elapsed().as_millis()
        ),
        Err(e) => warn!(
            "SEND_MESSAGE_TIMING channel={} message={} stage=http_insert elapsed_ms={} status=error error={}",
            channel_id,
            message_id,
            started.elapsed().as_millis(),
            e
        ),
    }
    result
}

async fn insert_message_remote_inner(
    state: &AppState,
    channel_id: &uuid::Uuid,
    identity_id: &uuid::Uuid,
    payload: &serde_json::Value,
) -> VeilResult<()> {
    super::auth::ensure_supabase_session(state).await;

    // 1. Direct insert, checking the status AND the returned row count.
    let direct = {
        let network = state.network.read().await;
        network.api.insert_checked("messages", payload).await
    };
    match direct {
        Ok(n) if n > 0 => {
            remember_sender_membership(state, channel_id, identity_id).await;
            return Ok(());
        }
        Ok(_) => {} // 0 rows: PostgREST accepted the request but wrote nothing
        Err(e) if is_offline_error(&e) => return Err(e),
        Err(VeilError::Unauthenticated) | Err(VeilError::PermissionDenied) => {
            // Token expired mid-session: refresh once, then retry.
            if !super::auth::force_refresh_supabase_session(state).await {
                return Err(VeilError::Unauthenticated);
            }
            let retry = {
                let network = state.network.read().await;
                network.api.insert_checked("messages", payload).await
            };
            match retry {
                Ok(n) if n > 0 => {
                    remember_sender_membership(state, channel_id, identity_id).await;
                    return Ok(());
                }
                Ok(_) => {}
                Err(e) if is_offline_error(&e) => return Err(e),
                Err(e) => return Err(e),
            }
        }
        Err(e) => return Err(e),
    }

    // 2. The row was refused or filtered: the channel / membership rows may not
    //    exist remotely yet (new DM, first message in a fresh channel). Repair
    //    them, then retry once.
    let (channel, members) = {
        let db_key = state.get_db_key().await;
        let db = state.db.read().await;
        (
            db.get_channel(channel_id, db_key.as_ref()).ok().flatten(),
            db.list_channel_members(channel_id).unwrap_or_default(),
        )
    };

    {
        let network = state.network.read().await;
        if let Some(ch) = &channel {
            if let Err(e) = network
                .api
                .upsert(
                    "channels",
                    &serde_json::json!({
                        "id": channel_id.to_string(),
                        "space_id": ch.space_id.map(|s| s.to_string()),
                        "name": ch.name,
                        "channel_type": match ch.channel_type {
                            ChannelType::Voice => "voice",
                            ChannelType::DirectMessage => "dm",
                            ChannelType::GroupDirectMessage => "group_dm",
                            ChannelType::Announcement => "announcement",
                            ChannelType::Forum => "forum",
                            _ => "text",
                        },
                        "position": ch.position,
                        "is_e2ee": ch.is_e2ee,
                    }),
                    "id",
                )
                .await
            {
                warn!("Channel upsert before message retry failed for {}: {}", channel_id, e);
            }

            if matches!(ch.channel_type, ChannelType::DirectMessage) {
                if let Some(peer) = members.iter().find(|m| **m != *identity_id) {
                    // create_dm_channel also inserts both channel_members rows,
                    // which the realtime RLS read path depends on.
                    if let Err(e) = network
                        .api
                        .rpc_void(
                            "create_dm_channel",
                            &serde_json::json!({
                                "p_channel_id": channel_id.to_string(),
                                "p_peer_user_id": peer.to_string(),
                            }),
                        )
                        .await
                    {
                        warn!("create_dm_channel failed for {}: {}", channel_id, e);
                    }
                }
            }
        }
        for m in &members {
            let _ = network
                .api
                .upsert(
                    "channel_members",
                    &serde_json::json!({
                        "channel_id": channel_id.to_string(),
                        "user_id": m.to_string(),
                    }),
                    "channel_id,user_id",
                )
                .await;
        }
    }

    let retry = {
        let network = state.network.read().await;
        network.api.insert_checked("messages", payload).await
    };
    match retry {
        Ok(n) if n > 0 => Ok(()),
        Ok(_) => {
            error!(
                "Message insert for channel {} wrote 0 rows even after channel repair",
                channel_id
            );
            Err(VeilError::PermissionDenied)
        }
        Err(e) => Err(e),
    }
}


/// Outcome of the encryption stage. `MlsWaiting`/`DmWaiting` still produce a
/// locally persisted, retryable row (shown as `waiting_key`) — never an error.
enum OutboundEncryption {
    Ready {
        ciphertext: String,
        iv: String,
        crypto_meta: Option<String>,
    },
    MlsWaiting {
        ciphertext: String,
        iv: String,
        crypto_meta: Option<String>,
    },
    DmWaiting {
        peer_id: Uuid,
    },
}

enum WaitingReason {
    MlsGroupNotReady,
    DmPeerKey(Uuid),
}

/// Encrypt one outbound message for its channel type. All network stages inside
/// this helper are bounded: the MLS sync in `encrypt_channel_message` uses the
/// 8 s wrapper, and the DM ratchet path only performs cached-key lookups plus a
/// bounded Supabase refresh.
async fn encrypt_outbound(
    state: &AppState,
    channel_id: &Uuid,
    message_id: &Uuid,
    input: &SendMessageInput,
    is_dm: bool,
    is_e2ee: bool,
) -> VeilResult<OutboundEncryption> {
    if is_dm {
        match ratchet_encrypt(state, channel_id, message_id, input.content.as_bytes()).await {
            Ok((ct, nonce, meta)) => Ok(OutboundEncryption::Ready {
                ciphertext: ct,
                iv: nonce,
                crypto_meta: Some(meta),
            }),
            Err(VeilError::PeerKeyMissing) => {
                let peer_id = peer_id_from_dm_channel(state, channel_id)
                    .await
                    .map_err(|e| {
                        error!(
                            "DM send failed: cannot resolve peer for channel {}: {}",
                            channel_id, e
                        );
                        e
                    })?;
                Ok(OutboundEncryption::DmWaiting { peer_id })
            }
            Err(e) => Err(e),
        }
    } else if is_e2ee {
        match super::mls::encrypt_channel_message(state, channel_id, message_id, &input.content).await
        {
            Ok(ct) => Ok(OutboundEncryption::Ready {
                ciphertext: B64.encode(&ct),
                iv: MLS_IV_PLACEHOLDER.to_string(),
                crypto_meta: Some("mls".to_string()),
            }),
            // No MLS group yet: keep the message locally (channel-key ciphertext,
            // flushable) and report `waiting_key` instead of a hard failure.
            Err(e) if is_mls_pending(&e) => {
                warn!(
                    "MLS_PENDING_SEND channel={} message={} action=queued_local",
                    channel_id, message_id
                );
                let msg_key = derive_channel_message_key(channel_id, message_id)?;
                let (ct, nonce) = encrypt_aes_gcm(&msg_key, input.content.as_bytes())?;
                Ok(OutboundEncryption::MlsWaiting {
                    ciphertext: B64.encode(&ct),
                    iv: B64.encode(&nonce),
                    crypto_meta: Some(MLS_PENDING_META.to_string()),
                })
            }
            Err(e) => {
                error!(
                    "MLS_ENCRYPT_FAILED channel={} message={} stage=encrypt error={}",
                    channel_id, message_id, e
                );
                Err(e)
            }
        }
    } else {
        let msg_key = derive_channel_message_key(channel_id, message_id)?;
        let (ct, nonce) = encrypt_aes_gcm(&msg_key, input.content.as_bytes())?;
        Ok(OutboundEncryption::Ready {
            ciphertext: B64.encode(&ct),
            iv: B64.encode(&nonce),
            crypto_meta: None,
        })
    }
}

/// IPC response for a send that has already been persisted locally.
async fn build_send_response(
    state: &AppState,
    identity: &crate::models::user::Identity,
    input: &SendMessageInput,
    message_id: &Uuid,
    status: &str,
    created_at: i64,
    disappears_at: Option<i64>,
) -> MessageResponse {
    let channel_uuid = Uuid::parse_str(&input.channel_id).unwrap_or_default();
    let sender = {
        let db = state.db.read().await;
        resolve_sender_info(&db, &channel_uuid, &identity.id, Some(identity))
    };
    MessageResponse {
        id: message_id.to_string(),
        channel_id: input.channel_id.clone(),
        sender_id: identity.id.to_string(),
        sender_name: sender.name,
        sender_avatar_hash: sender.avatar_hash,
        sender_role_color: sender.role_color,
        content: Some(input.content.clone()),
        message_type: "text".into(),
        status: status.into(),
        reply_to_id: input.reply_to_id.clone(),
        pinned: false,
        reactions: Vec::new(),
        attachments: input.attachments.clone(),
        edited_at: None,
        created_at,
        deleted_at: None,
        disappears_at,
    }
}

/// Send an encrypted message
/// Content is encrypted in Rust before leaving this command
#[tauri::command]
pub async fn send_message(
    input: SendMessageInput,
    state: State<'_, AppState>,
) -> Result<MessageResponse, VeilError> {
    let started = Instant::now();
    let identity = state.get_or_restore_identity().await;
    let identity = identity.as_ref().ok_or(VeilError::Unauthenticated)?.clone();
    
    if input.content.trim().is_empty() && input.attachments.is_empty() {
        return Err(VeilError::InvalidInput("Mesaj içeriği veya dosya eklenmelidir".into()));
    }
    if input.content.len() > 4000 {
        return Err(VeilError::InvalidInput("Mesaj çok uzun (en fazla 4000 karakter)".into()));
    }
    
    let channel_id = Uuid::parse_str(&input.channel_id)
        .map_err(|_| VeilError::InvalidInput("Invalid channel ID".into()))?;
    
    // Message ID binds the deterministic per-message key. Prefer the id the UI
    // already put on its optimistic bubble so local row, server row and bubble
    // stay on one id (retry/sync can reconcile by id).
    let message_id = input
        .message_id
        .as_deref()
        .and_then(|id| Uuid::parse_str(id).ok())
        .unwrap_or_else(Uuid::new_v4);
    info!(
        "SEND_MESSAGE_TIMING channel={} message={} stage=start elapsed_ms=0",
        channel_id, message_id
    );

    // 1:1 DMs use the Double-Ratchet session (forward secrecy); E2EE group
    // channels use MLS; other space channels use the deterministic per-message key.
    let db = state.db.read().await;
    let is_dm = channel_is_dm(&db, &channel_id)?;
    let is_e2ee = !is_dm && channel_is_e2ee(&db, &channel_id)?;

    // Alan moderasyonu: kanal bir topluluğa aitse susturma (timeout) kontrolü.
    // Süre dolmamış üye mesaj gönderemez; yasaklı üyeler zaten üye değildir.
    if !is_dm {
        let space_id = db
            .get_channel(&channel_id, None)
            .ok()
            .flatten()
            .and_then(|c| c.space_id);
        if let Some(space_id) = space_id {
            if let Some(until) = db.get_member_timeout(&space_id, &identity.id)? {
                if until > chrono::Utc::now().timestamp() {
                    return Err(VeilError::PermissionDenied);
                }
            }
        }
    }
    drop(db);

    // Persist the outbound row BEFORE any network / MLS wait. This is the local
    // truth the UI can retry from even if every remote stage below times out.
    // Ciphertext/iv are filled in right after encryption (same row, same id).
    let now = Utc::now();
    let disappears_at = input
        .disappear_seconds
        .filter(|&secs| secs > 0)
        .map(|secs| now + chrono::Duration::seconds(secs as i64));
    let msg_type = if let Some(first_att) = input.attachments.first() {
        if let Some(ref mime) = first_att.mime_type_hint {
            if mime.starts_with("image/") {
                MessageType::Image
            } else if mime.starts_with("video/") {
                MessageType::Video
            } else if mime.starts_with("audio/") {
                MessageType::Audio
            } else {
                MessageType::File
            }
        } else {
            MessageType::File
        }
    } else {
        MessageType::Text
    };
    let reply_to_id = input.reply_to_id.as_ref().and_then(|id| Uuid::parse_str(id).ok());

    let mut message = Message {
        id: message_id,
        channel_id,
        sender_id: identity.id,
        sender_device_id: identity.device_id,
        content: Some(input.content.clone()), // Only in memory, not stored
        ciphertext: String::new(),
        iv: String::new(),
        crypto_meta: None,
        message_type: msg_type,
        status: MessageStatus::Sending,
        reply_to_id,
        pinned: false,
        reactions: Vec::new(),
        attachments: input.attachments.clone(),
        edited_at: None,
        created_at: now,
        deleted_at: None,
        disappears_at,
        schema_version: 1,
    };
    {
        let db = state.db.read().await;
        db.insert_message(&message)?;
    }
    info!(
        "SEND_MESSAGE_TIMING channel={} message={} stage=local_insert elapsed_ms={} status=ok",
        channel_id,
        message_id,
        started.elapsed().as_millis()
    );

    // Key readiness: without an authenticated Supabase session the peer-device /
    // MLS key lookups below return 401 and get misread as "no key yet". Refresh
    // the session first so a real exchange can happen before encrypting.
    let session_started = Instant::now();
    if config::configured("VEILANON_SUPABASE_URL") {
        super::auth::ensure_supabase_session(&state).await;
    }
    info!(
        "SEND_MESSAGE_TIMING channel={} message={} stage=ensure_supabase_session elapsed_ms={} status=ok",
        channel_id,
        message_id,
        session_started.elapsed().as_millis()
    );

    // Encryption (DM ratchet / MLS sync+encrypt / channel key). The MLS sync is
    // internally capped at 8 s; any error keeps the row and marks it failed.
    let encrypt_started = Instant::now();
    let encrypted = match encrypt_outbound(&state, &channel_id, &message_id, &input, is_dm, is_e2ee).await {
        Ok(encrypted) => encrypted,
        Err(e) => {
            error!(
                "SEND_MESSAGE_FAILED channel={} message={} stage=encrypt elapsed_ms={} error={}",
                channel_id,
                message_id,
                encrypt_started.elapsed().as_millis(),
                e
            );
            mark_local_send_failed(&state, &channel_id, &message_id, &e).await;
            info!(
                "SEND_MESSAGE_TIMING channel={} message={} stage=total elapsed_ms={} status=failed",
                channel_id,
                message_id,
                started.elapsed().as_millis()
            );
            return Err(e);
        }
    };

    let (ciphertext_b64, iv_b64, crypto_meta, waiting_reason) = match encrypted {
        OutboundEncryption::Ready {
            ciphertext,
            iv,
            crypto_meta,
        } => (ciphertext, iv, crypto_meta, None),
        OutboundEncryption::MlsWaiting {
            ciphertext,
            iv,
            crypto_meta,
        } => (
            ciphertext,
            iv,
            crypto_meta,
            Some(WaitingReason::MlsGroupNotReady),
        ),
        OutboundEncryption::DmWaiting { peer_id } => {
            let reply_uuid = input.reply_to_id.as_ref().and_then(|id| Uuid::parse_str(id).ok());
            let disappears_ts = disappears_at.map(|dt| dt.timestamp());
            let db_key = state.get_db_key().await;
            {
                let db = state.db.read().await;
                if let Err(e) = (*db).insert_pending_dm_encrypted(
                    &message_id,
                    &channel_id,
                    &peer_id,
                    &input.content,
                    "text",
                    reply_uuid.as_ref(),
                    &input.attachments,
                    disappears_ts,
                    db_key.as_ref(),
                ) {
                    warn!(
                        "Could not store pending DM plaintext for {}: {}",
                        message_id, e
                    );
                }
            }
            (String::new(), String::new(), None, Some(WaitingReason::DmPeerKey(peer_id)))
        }
    };

    message.ciphertext = ciphertext_b64.clone();
    message.iv = iv_b64.clone();
    message.crypto_meta = crypto_meta.clone();

    if let Some(reason) = waiting_reason {
        // The group/peer key is not ready yet: keep the row as `waiting_key` and
        // let the background flush send it as soon as the handshake completes.
        {
            let db = state.db.read().await;
            if let Err(e) = db.update_message_crypto(
                &message_id,
                &message.ciphertext,
                &message.iv,
                message.crypto_meta.as_deref(),
            ) {
                warn!("Could not store queued message {} locally: {}", message_id, e);
            }
            if let Err(e) = db.update_message_status(&message_id, &MessageStatus::WaitingKey) {
                warn!(
                    "Could not mark message {} as waiting_key locally: {}",
                    message_id, e
                );
            }
        }
        match reason {
            WaitingReason::MlsGroupNotReady => {
                let _ = state.app.emit(
                    "veilanon:message-key-waiting",
                    serde_json::json!({
                        "channelId": channel_id.to_string(),
                        "messageId": message_id.to_string(),
                        "reason": "mls_group_not_ready",
                    }),
                );
                warn!(
                    "SERVER_MESSAGE_QUEUED channel={} message={} reason=mls_group_not_ready (auto-flush on group ready)",
                    channel_id, message_id
                );
            }
            WaitingReason::DmPeerKey(peer_id) => {
                let _ = state.app.emit(
                    "veilanon:message-key-waiting",
                    serde_json::json!({
                        "channelId": channel_id.to_string(),
                        "messageId": message_id.to_string(),
                        "peerId": peer_id.to_string(),
                    }),
                );
                warn!(
                    "DM message {} for channel {} queued: peer {} key not registered yet",
                    message_id, channel_id, peer_id
                );
            }
        }
        info!(
            "SEND_MESSAGE_TIMING channel={} message={} stage=encrypt elapsed_ms={} status=waiting_key",
            channel_id,
            message_id,
            encrypt_started.elapsed().as_millis()
        );
        info!(
            "SEND_MESSAGE_TIMING channel={} message={} stage=total elapsed_ms={} status=waiting_key",
            channel_id,
            message_id,
            started.elapsed().as_millis()
        );
        return Ok(build_send_response(
            &state,
            &identity,
            &input,
            &message_id,
            "waiting_key",
            now.timestamp(),
            disappears_at.map(|dt| dt.timestamp()),
        )
        .await);
    }

    // Persist the real ciphertext on the already-inserted row before the network
    // stage: even if the insert times out, the plaintext is recoverable locally
    // for a manual/automatic retry.
    {
        let db = state.db.read().await;
        db.update_message_crypto(
            &message_id,
            &message.ciphertext,
            &message.iv,
            message.crypto_meta.as_deref(),
        )?;
    }
    info!(
        "SEND_MESSAGE_TIMING channel={} message={} stage=encrypt elapsed_ms={} status=ok crypto_meta={}",
        channel_id,
        message_id,
        encrypt_started.elapsed().as_millis(),
        message.crypto_meta.as_deref().unwrap_or("none")
    );

    let payload = message_payload(
        &message,
        &message.ciphertext,
        &message.iv,
        message.crypto_meta.as_deref(),
    );

    // Only a transport outage is queued for retry. A server rejection (auth,
    // RLS, FK, validation, 0 rows written) or a stage timeout fails the message
    // loudly: local status, an event for MessageItem, and a typed error for the
    // UI. The local row is kept in every case.
    let insert_started = Instant::now();
    let delivery = if config::configured("VEILANON_SUPABASE_URL") {
        insert_message_remote(&state, &channel_id, &identity.id, &payload).await
    } else {
        Err(VeilError::NotConfigured("Sunucu bağlantısı yapılandırılmamış.".into()))
    };
    let http_status = match &delivery {
        Ok(()) => "ok",
        Err(e) if is_timeout_error(e) => "timeout",
        Err(e) if is_offline_error(e) => "offline",
        Err(_) => "error",
    };
    info!(
        "SEND_MESSAGE_TIMING channel={} message={} stage=http_insert elapsed_ms={} status={}",
        channel_id,
        message_id,
        insert_started.elapsed().as_millis(),
        http_status
    );

    // Permanent proof line: confirms the real row-count/verdict of the insert.
    match &delivery {
        Ok(()) => info!(
            "SERVER_MESSAGE_INSERT channel={} message={} status=201 rows=1 crypto_meta={}",
            channel_id,
            message_id,
            message.crypto_meta.as_deref().unwrap_or("none")
        ),
        Err(e) => warn!(
            "SERVER_MESSAGE_INSERT channel={} message={} status={} error={}",
            channel_id,
            message_id,
            http_status_of(e),
            e
        ),
    }

    let (status, send_error) = match delivery {
        Ok(()) => {
            let db = state.db.read().await;
            db.update_message_status(&message_id, &MessageStatus::Sent)?;
            ("sent", None)
        }
        Err(e) if classify_send_failure(&e) == SendFailureKind::Queued => {
            let db = state.db.read().await;
            let queued = QueuedMessage {
                id: message_id,
                message: message.clone(),
                retry_count: 0,
                queued_at: now,
                next_retry_at: None,
            };
            db.enqueue_message(&queued)?;
            db.update_message_status(&message_id, &MessageStatus::Queued)?;
            ("queued", None)
        }
        Err(e) => {
            error!(
                "Message {} rejected for channel {}: {}",
                message_id, channel_id, e
            );
            mark_local_send_failed(&state, &channel_id, &message_id, &e).await;
            ("failed", Some(e))
        }
    };

    debug!("Message delivery status: {}", status); // No content or IDs in log
    // Late backend success (e.g. the UI watchdog already marked the bubble
    // failed): let the store reconcile by id without waiting for a reload.
    if status == "sent" || status == "queued" {
        let _ = state.app.emit(
            "veilanon:message-status",
            serde_json::json!({
                "channelId": channel_id.to_string(),
                "messageId": message_id.to_string(),
                "status": status,
            }),
        );
    }
    info!(
        "SEND_MESSAGE_TIMING channel={} message={} stage=total elapsed_ms={} status={}",
        channel_id,
        message_id,
        started.elapsed().as_millis(),
        status
    );

    if let Some(e) = send_error {
        return Err(e);
    }

    Ok(build_send_response(
        &state,
        &identity,
        &input,
        &message_id,
        status,
        now.timestamp(),
        disappears_at.map(|dt| dt.timestamp()),
    )
    .await)
}

/// Load messages for a channel (decrypted)
#[tauri::command]
pub async fn load_messages(
    channel_id: String,
    before_id: Option<String>,
    limit: Option<u32>,
    state: State<'_, AppState>,
) -> Result<Vec<MessageResponse>, VeilError> {
    let channel_uuid = Uuid::parse_str(&channel_id)
        .map_err(|_| VeilError::InvalidInput("Invalid channel ID".into()))?;
    
    let before_uuid = before_id.as_ref()
        .and_then(|id| Uuid::parse_str(id).ok());
    
    purge_expired(&state).await;

    let db = state.db.read().await;
    let mut messages = db.get_messages(&channel_uuid, before_uuid.as_ref(), limit.unwrap_or(50))?;
    drop(db);
    // Skip rows whose send is still encrypting (persisted before the network
    // stage with empty ciphertext). They belong to an optimistic bubble the UI
    // already renders; returning them would clobber it with an empty body.
    messages.retain(|m| !(m.status == MessageStatus::Sending && m.ciphertext.is_empty()));

    info!(
        "Loaded {} message(s) for channel (limit {})",
        messages.len(),
        limit.unwrap_or(50)
    );

    // If local SQLite has no messages on initial channel load (e.g. after reinstall/update/first view),
    // automatically sync with remote backend and return the decrypted messages.
    if messages.is_empty() && before_uuid.is_none() && config::configured("VEILANON_SUPABASE_URL") {
        if let Ok(synced) = sync_messages(channel_id.clone(), state.clone()).await {
            if !synced.is_empty() {
                return Ok(synced);
            }
        }
    }

    let mut responses = decrypt_batch(&state, &channel_uuid, messages).await?;
    // Veritabanı en yeni mesajı ilk sırada (DESC) döndürür. Sohbet akışında mesajların
    // kronolojik (en eski -> en yeni) dizilmesi için listeyi tersine çeviriyoruz.
    responses.reverse();
    Ok(responses)
}

fn decrypt_message_content(db_key: &[u8; 32], msg: &Message) -> Option<String> {
    let ciphertext = B64.decode(&msg.ciphertext).ok()?;
    let nonce = B64.decode(&msg.iv).ok()?;
    // 1. Try space channel key: derived from channel_id + msg.id (shared by all participants)
    if let Ok(chan_key) = derive_channel_message_key(&msg.channel_id, &msg.id) {
        if let Ok(plaintext) = decrypt_aes_gcm(&chan_key, &ciphertext, &nonce) {
            if let Ok(str_val) = String::from_utf8(plaintext) {
                return Some(str_val);
            }
        }
    }
    // 2. Fallback to local db_key (legacy local messages)
    if let Ok(key) = derive_message_key(db_key, &msg.id) {
        if let Ok(plaintext) = decrypt_aes_gcm(&key, &ciphertext, &nonce) {
            if let Ok(str_val) = String::from_utf8(plaintext) {
                return Some(str_val);
            }
        }
    }
    None
}

/// Edit a message
#[tauri::command]
pub async fn edit_message(
    message_id: String,
    new_content: String,
    state: State<'_, AppState>,
) -> Result<MessageResponse, VeilError> {
    let msg_uuid = Uuid::parse_str(&message_id)
        .map_err(|_| VeilError::InvalidInput("Invalid message ID".into()))?;

    let _db_key = state.get_db_key().await.ok_or(VeilError::Unauthenticated)?;

    let msg = {
        let db = state.db.read().await;
        db.get_message(&msg_uuid)?
    };
    let msg = msg.ok_or(VeilError::InvalidInput("Message not found".into()))?;

    // Boş içerik yalnızca mesajda ek (dosya/görsel/video/ses) varsa kabul edilir —
    // böylece yalnızca ek içeren mesajların başlık/altyazı kısmı düzenlenebilir.
    if new_content.is_empty() && msg.attachments.is_empty() {
        return Err(VeilError::InvalidInput("Message content cannot be empty".into()));
    }
    if new_content.len() > 4000 {
        return Err(VeilError::InvalidInput("Message too long (max 4000 chars)".into()));
    }

    // DM channels re-encrypt through the ratchet (chain advances); E2EE group
    // channels re-encrypt through MLS; others use channel message key.
    let db = state.db.read().await;
    let is_dm = channel_is_dm(&db, &msg.channel_id)?;
    let is_e2ee = !is_dm && channel_is_e2ee(&db, &msg.channel_id)?;
    drop(db);
    // Drop the stale cached message key BEFORE re-encrypting: ratchet_encrypt
    // caches the new send-chain key under this id, and deleting afterwards would
    // throw that fresh key away.
    {
        let db = state.db.read().await;
        let _ = db.delete_message_key(&msg_uuid);
    }
    let (ciphertext_b64, iv_b64, crypto_meta) = if is_dm {
        let (ct, nonce, meta) = ratchet_encrypt(&state, &msg.channel_id, &msg_uuid, new_content.as_bytes()).await?;
        (ct, nonce, Some(meta))
    } else if is_e2ee {
        let ct = super::mls::encrypt_channel_message(&state, &msg.channel_id, &msg_uuid, &new_content).await?;
        (B64.encode(&ct), MLS_IV_PLACEHOLDER.to_string(), Some("mls".to_string()))
    } else {
        let msg_key = derive_channel_message_key(&msg.channel_id, &msg_uuid)?;
        let (ct, nonce) = encrypt_aes_gcm(&msg_key, new_content.as_bytes())?;
        (B64.encode(&ct), B64.encode(&nonce), None)
    };
    let now = Utc::now();

    {
        let db = state.db.read().await;
        db.update_message_ciphertext(&msg_uuid, &ciphertext_b64, &iv_b64, now.timestamp())?;
        if let Some(ref meta) = crypto_meta {
            db.execute(
                "UPDATE messages SET crypto_meta = ?1 WHERE id = ?2",
                rusqlite::params![meta, msg_uuid.to_string()],
            )?;
        }
    }

    if config::configured("VEILANON_SUPABASE_URL") {
        let network = state.network.read().await;
        let mut payload = serde_json::json!({
            "ciphertext": ciphertext_b64,
            "iv": iv_b64,
            "edited_at": now.to_rfc3339(),
        });
        if let Some(ref meta) = crypto_meta {
            payload["crypto_meta"] = serde_json::json!(meta);
        }
        let _ = network
            .api
            .update(
                "messages",
                &format!("id=eq.{}", message_id),
                &payload,
            )
            .await;
    }

    let sender = {
        let db = state.db.read().await;
        resolve_sender_info(&db, &msg.channel_id, &msg.sender_id, None)
    };

    Ok(MessageResponse {
        id: msg_uuid.to_string(),
        channel_id: msg.channel_id.to_string(),
        sender_id: msg.sender_id.to_string(),
        sender_name: sender.name,
        sender_avatar_hash: sender.avatar_hash,
        sender_role_color: sender.role_color,
        content: Some(new_content),
        message_type: format!("{:?}", msg.message_type).to_lowercase(),
        status: format!("{:?}", msg.status).to_lowercase(),
        reply_to_id: msg.reply_to_id.map(|id| id.to_string()),
        pinned: msg.pinned,
        reactions: msg.reactions.clone(),
        attachments: msg.attachments.clone(),
        edited_at: Some(now.timestamp()),
        created_at: msg.created_at.timestamp(),
        deleted_at: None,
        disappears_at: msg.disappears_at.map(|dt| dt.timestamp()),
    })
}

/// Delete a message
#[tauri::command]
pub async fn delete_message(
    message_id: String,
    state: State<'_, AppState>,
) -> Result<(), VeilError> {
    let msg_uuid = Uuid::parse_str(&message_id)
        .map_err(|_| VeilError::InvalidInput("Invalid message ID".into()))?;
    let db = state.db.read().await;
    db.soft_delete_message(&msg_uuid)?;
    drop(db);

    if config::configured("VEILANON_SUPABASE_URL") {
        let network = state.network.read().await;
        let _ = network
            .api
            .update(
                "messages",
                &format!("id=eq.{}", message_id),
                &serde_json::json!({ "deleted_at": Utc::now().to_rfc3339() }),
            )
            .await;
    }

    info!("Message deleted");
    Ok(())
}

/// Clear all messages in a channel (local soft delete + remote tombstone)
#[tauri::command]
pub async fn clear_channel_messages(
    channel_id: String,
    state: State<'_, AppState>,
) -> Result<(), VeilError> {
    let ch_uuid = Uuid::parse_str(&channel_id)
        .map_err(|_| VeilError::InvalidInput("Invalid channel ID".into()))?;

    let db = state.db.read().await;
    db.clear_channel_messages(&ch_uuid)?;
    drop(db);

    if config::configured("VEILANON_SUPABASE_URL") {
        let network = state.network.read().await;
        let _ = network
            .api
            .update(
                "messages",
                &format!("channel_id=eq.{}", channel_id),
                &serde_json::json!({ "deleted_at": Utc::now().to_rfc3339() }),
            )
            .await;
    }

    info!("Channel messages cleared: {}", channel_id);
    Ok(())
}

/// Add a reaction
#[tauri::command]
pub async fn add_reaction(
    message_id: String,
    emoji: String,
    state: State<'_, AppState>,
) -> Result<(), VeilError> {
    let msg_uuid = Uuid::parse_str(&message_id)
        .map_err(|_| VeilError::InvalidInput("Invalid message ID".into()))?;
    if emoji.is_empty() {
        return Err(VeilError::InvalidInput("Emoji cannot be empty".into()));
    }

    let identity = state.get_or_restore_identity().await;
    let identity = identity.as_ref().ok_or(VeilError::Unauthenticated)?;
    let actor_id = identity.id;

    let db = state.db.read().await;
    let msg = db
        .get_message(&msg_uuid)?
        .ok_or(VeilError::InvalidInput("Message not found".into()))?;

    let mut reactions = msg.reactions;
    mutate_reactions(&mut reactions, &emoji, actor_id, true);
    db.update_message_reactions(&msg_uuid, &reactions)?;
    let reactions_val = serde_json::to_value(&reactions).unwrap_or(serde_json::json!([]));
    drop(db);

    if config::configured("VEILANON_SUPABASE_URL") {
        let network = state.network.read().await;
        let _ = network
            .api
            .update(
                "messages",
                &format!("id=eq.{}", message_id),
                &serde_json::json!({ "reactions": reactions_val }),
            )
            .await;
    }

    Ok(())
}

/// Remove a reaction
#[tauri::command]
pub async fn remove_reaction(
    message_id: String,
    emoji: String,
    state: State<'_, AppState>,
) -> Result<(), VeilError> {
    let msg_uuid = Uuid::parse_str(&message_id)
        .map_err(|_| VeilError::InvalidInput("Invalid message ID".into()))?;

    let identity = state.get_or_restore_identity().await;
    let identity = identity.as_ref().ok_or(VeilError::Unauthenticated)?;
    let actor_id = identity.id;

    let db = state.db.read().await;
    let msg = db
        .get_message(&msg_uuid)?
        .ok_or(VeilError::InvalidInput("Message not found".into()))?;

    let mut reactions = msg.reactions;
    mutate_reactions(&mut reactions, &emoji, actor_id, false);
    db.update_message_reactions(&msg_uuid, &reactions)?;
    let reactions_val = serde_json::to_value(&reactions).unwrap_or(serde_json::json!([]));
    drop(db);

    if config::configured("VEILANON_SUPABASE_URL") {
        let network = state.network.read().await;
        let _ = network
            .api
            .update(
                "messages",
                &format!("id=eq.{}", message_id),
                &serde_json::json!({ "reactions": reactions_val }),
            )
            .await;
    }

    Ok(())
}

/// Apply an actor's reaction to the list, adding (dedup) or removing it.
/// Removed reactions with no remaining users are dropped.
fn mutate_reactions(reactions: &mut Vec<Reaction>, emoji: &str, actor_id: Uuid, add: bool) {
    if add {
        if let Some(r) = reactions.iter_mut().find(|r| r.emoji == emoji) {
            if !r.user_ids.contains(&actor_id) {
                r.user_ids.push(actor_id);
            }
            r.count = r.user_ids.len() as u32;
        } else {
            reactions.push(Reaction {
                emoji: emoji.to_string(),
                user_ids: vec![actor_id],
                count: 1,
            });
        }
    } else {
        if let Some(r) = reactions.iter_mut().find(|r| r.emoji == emoji) {
            r.user_ids.retain(|u| *u != actor_id);
            r.count = r.user_ids.len() as u32;
        }
        reactions.retain(|r| !r.user_ids.is_empty());
    }
}

/// Pin a message
#[tauri::command]
pub async fn pin_message(
    message_id: String,
    state: State<'_, AppState>,
) -> Result<(), VeilError> {
    Uuid::parse_str(&message_id)
        .map_err(|_| VeilError::InvalidInput("Invalid message ID".into()))?;
    
    let db = state.db.read().await;
    db.execute(
        "UPDATE messages SET pinned = 1 WHERE id = ?1",
        rusqlite::params![message_id],
    )?;
    drop(db);

    if config::configured("VEILANON_SUPABASE_URL") {
        let network = state.network.read().await;
        let _ = network
            .api
            .update(
                "messages",
                &format!("id=eq.{}", message_id),
                &serde_json::json!({ "pinned": true }),
            )
            .await;
    }

    Ok(())
}

/// Unpin a message
#[tauri::command]
pub async fn unpin_message(
    message_id: String,
    state: State<'_, AppState>,
) -> Result<(), VeilError> {
    Uuid::parse_str(&message_id)
        .map_err(|_| VeilError::InvalidInput("Invalid message ID".into()))?;
    
    let db = state.db.read().await;
    db.execute(
        "UPDATE messages SET pinned = 0 WHERE id = ?1",
        rusqlite::params![message_id],
    )?;
    drop(db);

    if config::configured("VEILANON_SUPABASE_URL") {
        let network = state.network.read().await;
        let _ = network
            .api
            .update(
                "messages",
                &format!("id=eq.{}", message_id),
                &serde_json::json!({ "pinned": false }),
            )
            .await;
    }

    Ok(())
}

/// Mark channel messages as read
#[tauri::command]
pub async fn mark_as_read(
    channel_id: String,
    state: State<'_, AppState>,
) -> Result<(), VeilError> {
    let channel_uuid = Uuid::parse_str(&channel_id)
        .map_err(|_| VeilError::InvalidInput("Invalid channel ID".into()))?;
    let db = state.db.read().await;
    db.mark_channel_read(&channel_uuid)?;
    Ok(())
}

/// Get pinned messages for a channel
#[tauri::command]
pub async fn get_pinned_messages(
    channel_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<MessageResponse>, VeilError> {
    let channel_uuid = Uuid::parse_str(&channel_id)
        .map_err(|_| VeilError::InvalidInput("Invalid channel ID".into()))?;

    let messages = {
        let db = state.db.read().await;
        db.get_pinned_messages(&channel_uuid)?
    };

    decrypt_batch(&state, &channel_uuid, messages).await
}

/// Search messages locally (never sends content to remote)
#[tauri::command]
pub async fn search_messages(
    channel_id: Option<String>,
    query: String,
    limit: Option<u32>,
    state: State<'_, AppState>,
) -> Result<Vec<MessageResponse>, VeilError> {
    // Local search only — decrypts and searches in memory
    // E2EE content NEVER sent to remote search index by default
    if query.len() < 2 {
        return Err(VeilError::InvalidInput("Search query too short".into()));
    }

    let needle = query.to_lowercase();
    let result_limit = limit.unwrap_or(50).min(100) as usize;

    let messages = {
        let db = state.db.read().await;
        match channel_id.as_deref() {
            Some(cid) => {
                let channel_uuid = Uuid::parse_str(cid)
                    .map_err(|_| VeilError::InvalidInput("Invalid channel ID".into()))?;
                db.get_messages(&channel_uuid, None, 100)?
            }
            None => db.get_all_messages(1000)?,
        }
    };

    // Group by channel so DM batches decrypt through their ratchet session.
    let mut by_channel: std::collections::HashMap<Uuid, Vec<Message>> =
        std::collections::HashMap::new();
    for msg in messages {
        by_channel.entry(msg.channel_id).or_default().push(msg);
    }

    let mut responses = Vec::new();
    for (channel, msgs) in by_channel {
        let decrypted = decrypt_batch(&state, &channel, msgs).await?;
        for resp in decrypted {
            let Some(content) = resp.content.as_deref() else { continue };
            if !content.to_lowercase().contains(&needle) {
                continue;
            }
            responses.push(resp);
            if responses.len() >= result_limit {
                break;
            }
        }
        if responses.len() >= result_limit {
            break;
        }
    }

    Ok(responses)
}

/// Pull remote ciphertext rows for a channel and merge them into the local
/// store (idempotent by message id). Returns the freshly inserted rows,
/// decrypted, so the UI can render them without a full reload.
#[tauri::command]
pub async fn sync_messages(
    channel_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<MessageResponse>, VeilError> {
    let channel_uuid = Uuid::parse_str(&channel_id)
        .map_err(|_| VeilError::InvalidInput("Invalid channel ID".into()))?;

    let url_set = config::configured("VEILANON_SUPABASE_URL");
    if !url_set {
        return Ok(Vec::new());
    }

    // Ensure channel and its members exist locally in SQLite
    {
        let db = state.db.read().await;
        let has_channel = db.channel_type_of(&channel_uuid)?.is_some();
        drop(db);

        if !has_channel {
            let network = state.network.read().await;
            let ch_filter = format!("id=eq.{}", channel_uuid);
            if let Ok(ch_rows) = network.api.select::<serde_json::Value>("channels", &ch_filter, None, Some(1)).await {
                if let Some(ch) = ch_rows.first() {
                    let cname = ch.get("name").and_then(|v| v.as_str()).unwrap_or("Sohbet");
                    let ctype_str = ch.get("channel_type").and_then(|v| v.as_str()).unwrap_or("dm");
                    let ctype = if ctype_str == "group_dm" || ctype_str == "group_direct_message" {
                        ChannelType::GroupDirectMessage
                    } else if ctype_str == "voice" {
                        ChannelType::Voice
                    } else if ctype_str == "announcement" {
                        ChannelType::Announcement
                    } else if ctype_str == "forum" {
                        ChannelType::Forum
                    } else if ctype_str == "dm" || ctype_str == "direct_message" {
                        ChannelType::DirectMessage
                    } else {
                        ChannelType::Text
                    };
                    let pos = ch.get("position").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                    let is_nsfw = ch.get("is_nsfw").and_then(|v| v.as_bool()).unwrap_or(false);
                    let is_e2ee = ch.get("is_e2ee").and_then(|v| v.as_bool()).unwrap_or(true);
                    let space_id = ch.get("space_id").and_then(|v| v.as_str()).and_then(|s| Uuid::parse_str(s).ok());
                    let channel = crate::models::channel::Channel {
                        id: channel_uuid,
                        space_id,
                        name: cname.to_string(),
                        channel_type: ctype,
                        position: pos,
                        topic: None,
                        is_nsfw,
                        is_e2ee,
                        slow_mode_seconds: 0,
                        permission_overrides: Vec::new(),
                        created_at: chrono::Utc::now(),
                        last_message_id: None,
                        unread_count: 0,
                        mentioned: false,
                    };
                    let db = state.db.read().await;
                    let db_key = state.get_db_key().await;
                    let _ = db.upsert_channel(&channel, db_key.as_ref());
                }
            }

            let cm_filter = format!("channel_id=eq.{}", channel_uuid);
            if let Ok(cm_rows) = network.api.select::<serde_json::Value>("channel_members", &cm_filter, None, Some(50)).await {
                let db = state.db.read().await;
                for m in cm_rows {
                    if let Some(uid_str) = m.get("user_id").and_then(|v| v.as_str()) {
                        if let Ok(uid) = Uuid::parse_str(uid_str) {
                            let _ = db.add_channel_member(&channel_uuid, &uid);
                        }
                    }
                }
            }

            if let Some(identity) = state.get_or_restore_identity().await.as_ref() {
                let _ = network.api.upsert(
                    "channel_members",
                    &serde_json::json!({
                        "channel_id": channel_uuid.to_string(),
                        "user_id": identity.id.to_string(),
                    }),
                    "channel_id,user_id",
                ).await;
            }
        }
    }

    let mut fresh: Vec<Message> = Vec::new();

    // Remote rows: ciphertext only — never plaintext crosses the wire.
    type RemoteRow = serde_json::Value;
    let rows: Vec<RemoteRow> = {
        let network = state.network.read().await;
        let filter = format!("channel_id=eq.{}&deleted_at=is.null&select=id,channel_id,sender_id,sender_device_id,ciphertext,iv,crypto_meta,message_type,attachments,reactions,schema_version,client_created_at,disappears_at,reply_to_id,pinned,deleted_at", channel_uuid);
        match network.api.select("messages", &filter, Some("client_created_at.asc"), Some(200)).await {
            Ok(rows) => rows,
            Err(e) => {
                error!("Message sync pull failed for channel {}: {}", channel_uuid, e);
                return Err(e);
            }
        }
    };

    // Resolve device → owning user once, as fallback for older rows
    let mut device_owners: std::collections::HashMap<String, Uuid> = std::collections::HashMap::new();
    {
        let network = state.network.read().await;
        let devices: Vec<serde_json::Value> = network
            .api
            .select("devices", "select=id,user_id", None, Some(500))
            .await
            .unwrap_or_default();
        for d in devices {
            if let (Some(id), Some(uid)) = (
                d.get("id").and_then(|v| v.as_str()),
                d.get("user_id").and_then(|v| v.as_str()),
            ) {
                if let (Ok(dev), Ok(usr)) = (Uuid::parse_str(id), Uuid::parse_str(uid)) {
                    device_owners.insert(dev.to_string(), usr);
                }
            }
        }
    }

    for row in rows {
        let Some(id_str) = row.get("id").and_then(|v| v.as_str()) else { continue };
        let Ok(id) = Uuid::parse_str(id_str) else { continue };
        let Some(ciphertext) = row.get("ciphertext").and_then(|v| v.as_str()) else { continue };
        let Some(iv) = row.get("iv").and_then(|v| v.as_str()) else { continue };
        let schema_version = row.get("schema_version").and_then(|v| v.as_i64()).unwrap_or(1) as u8;
        let crypto_meta = row.get("crypto_meta").and_then(|v| v.as_str()).map(str::to_string);
        let sender_device = row.get("sender_device_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let sender_id = row.get("sender_id")
            .and_then(|v| v.as_str())
            .and_then(|s| Uuid::parse_str(s).ok())
            .or_else(|| device_owners.get(&sender_device).copied())
            .unwrap_or_else(Uuid::nil);
        let reply_to_id = row.get("reply_to_id")
            .and_then(|v| v.as_str())
            .and_then(|s| Uuid::parse_str(s).ok());
        let pinned = row.get("pinned").and_then(|v| v.as_bool()).unwrap_or(false);
        let created_ts = row.get("client_created_at").and_then(|v| v.as_str())
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .map(|dt| dt.with_timezone(&chrono::Utc))
            .unwrap_or_else(chrono::Utc::now);
        let disappears_ts = row.get("disappears_at").and_then(|v| v.as_str())
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .map(|dt| dt.with_timezone(&chrono::Utc));

        let msg_type_str = row.get("message_type").and_then(|v| v.as_str()).unwrap_or("text");
        let msg_type = match msg_type_str {
            "image" => MessageType::Image,
            "video" => MessageType::Video,
            "audio" => MessageType::Audio,
            "file" => MessageType::File,
            "system" => MessageType::System,
            "call" => MessageType::Call,
            _ => MessageType::Text,
        };

        let attachments: Vec<AttachmentRef> = row.get("attachments")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();

        let reactions: Vec<Reaction> = row.get("reactions")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();

        // Skip rows we already have locally (idempotent merge).
        let exists: bool = {
            let db = state.db.read().await;
            db.query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE id = ?1)",
                rusqlite::params![id.to_string()],
                |r| r.get(0),
            )?
        };
        if exists {
            continue;
        }

        // Cache sender profile if not in SQLite
        if sender_id != Uuid::nil() {
            let has_prof = {
                let db = state.db.read().await;
                db.get_profile_by_id(&sender_id).ok().flatten().is_some()
            };
            if !has_prof {
                let network = state.network.read().await;
                let u_filter = format!("id=eq.{}&select=id,username,display_name,avatar_hash", sender_id);
                if let Ok(u_rows) = network.api.select::<serde_json::Value>("users", &u_filter, None, Some(1)).await {
                    if let Some(u) = u_rows.first() {
                        let uname = u.get("username").and_then(|v| v.as_str()).unwrap_or("");
                        let disp = u.get("display_name").and_then(|v| v.as_str()).unwrap_or("");
                        let av = u.get("avatar_hash").and_then(|v| v.as_str());
                        let db = state.db.read().await;
                        let _ = db.upsert_profile(&sender_id, uname, disp, av, None, None, None, None, None);
                    }
                }
            }
        }

        let message = Message {
            id,
            channel_id: channel_uuid,
            sender_id,
            sender_device_id: Uuid::parse_str(&sender_device).unwrap_or_default(),
            content: None,
            ciphertext: ciphertext.to_string(),
            iv: iv.to_string(),
            crypto_meta,
            message_type: msg_type,
            status: MessageStatus::Sent,
            reply_to_id,
            pinned,
            reactions,
            attachments,
            edited_at: None,
            created_at: created_ts,
            deleted_at: None,
            disappears_at: disappears_ts,
            schema_version,
        };

        {
            let db = state.db.read().await;
            if let Err(e) = db.insert_message(&message) {
                debug!("Sync insert skipped: {}", e);
                continue;
            }
        }
        fresh.push(message);
    }

    // Retry local rows that arrived before their key/session did: they were
    // written as ciphertext with status `locked` and would otherwise be skipped
    // forever by the "idempotent merge" above.
    let mut retry_rows: Vec<Message> = {
        let db = state.db.read().await;
        db.get_messages(&channel_uuid, None, 100)?
            .into_iter()
            .filter(|m| m.status == MessageStatus::Locked)
            .filter(|m| !fresh.iter().any(|f| f.id == m.id))
            .collect()
    };
    let retried = retry_rows.len();

    let mut to_decrypt = fresh;
    to_decrypt.append(&mut retry_rows);

    let responses = decrypt_batch(&state, &channel_uuid, to_decrypt).await?;

    info!(
        "Synced {} new message(s) for channel ({} locked retried)",
        responses.len(),
        retried
    );
    Ok(responses)
}

async fn peer_id_from_dm_channel(state: &AppState, channel_id: &Uuid) -> VeilResult<Uuid> {
    let identity = state.get_or_restore_identity().await;
    let identity = identity.as_ref().ok_or(VeilError::Unauthenticated)?;
    let db = state.db.read().await;
    let members = db.list_channel_members(channel_id)?;
    drop(db);
    members.iter()
        .find(|m| **m != identity.id)
        .copied()
        .ok_or(VeilError::InvalidInput("DM channel has no peer".into()))
}

pub(crate) async fn flush_pending_dm_messages(state: &AppState) {
    let identity = match state.get_or_restore_identity().await {
        Some(id) => id.clone(),
        None => return,
    };

    let peer_ids: Vec<Uuid> = {
        let db = state.db.read().await;
        match db.query_map(
            "SELECT DISTINCT peer_id FROM pending_dm_messages",
            [],
            |row| {
                let s: String = row.get(0)?;
                Ok(Uuid::parse_str(&s).unwrap_or_default())
            },
        ) {
            Ok(ids) => ids.into_iter().filter(|id| !id.is_nil()).collect(),
            Err(_) => return,
        }
    };

    for peer_id in peer_ids {
        let db_key = state.get_db_key().await;
        let pending = {
            let db = state.db.read().await;
            match (*db).get_pending_dms_by_peer_decrypted(&peer_id, db_key.as_ref()) {
                Ok(p) => p,
                Err(_) => continue,
            }
        };

        if pending.is_empty() {
            continue;
        }

        for (msg_id, channel_id, content, msg_type_str, reply_to_id, attachments, disappears_at) in pending {
            match ratchet_encrypt(state, &channel_id, &msg_id, content.as_bytes()).await {
                Ok((ciphertext_b64, iv_b64, crypto_meta)) => {
                    let reply_uuid = reply_to_id.as_ref().and_then(|s| Uuid::parse_str(s).ok());
                    let disappears_dt = disappears_at.and_then(|ts| chrono::DateTime::from_timestamp(ts, 0));
                    let now = Utc::now();
                    let msg_type = match msg_type_str.as_str() {
                        "image" => MessageType::Image,
                        "video" => MessageType::Video,
                        "audio" => MessageType::Audio,
                        "file" => MessageType::File,
                        "system" => MessageType::System,
                        "call" => MessageType::Call,
                        _ => MessageType::Text,
                    };

                    let message = Message {
                        id: msg_id,
                        channel_id,
                        sender_id: identity.id,
                        sender_device_id: identity.device_id,
                        content: Some(content),
                        ciphertext: ciphertext_b64.clone(),
                        iv: iv_b64.clone(),
                        crypto_meta: Some(crypto_meta.clone()),
                        message_type: msg_type.clone(),
                        status: MessageStatus::Sending,
                        reply_to_id: reply_uuid,
                        pinned: false,
                        reactions: Vec::new(),
                        attachments: attachments.clone(),
                        edited_at: None,
                        created_at: now,
                        deleted_at: None,
                        disappears_at: disappears_dt,
                        schema_version: 1,
                    };

                    {
                        let db = state.db.read().await;
                        let _ = db.insert_message(&message);
                    }

                    if !config::configured("VEILANON_SUPABASE_URL") {
                        debug!("Pending DM {} kept: no control plane configured", msg_id);
                        continue;
                    }

                    let payload = serde_json::json!({
                        "id": msg_id.to_string(),
                        "channel_id": channel_id.to_string(),
                        "sender_id": identity.id.to_string(),
                        "sender_device_id": identity.device_id.to_string(),
                        "ciphertext": ciphertext_b64,
                        "iv": iv_b64,
                        "crypto_meta": crypto_meta,
                        "message_type": match msg_type {
                            MessageType::File => "file",
                            MessageType::Image => "image",
                            MessageType::Video => "video",
                            MessageType::Audio => "audio",
                            MessageType::System => "system",
                            MessageType::Call => "call",
                            MessageType::Text => "text",
                        },
                        "reply_to_id": reply_uuid.map(|r| r.to_string()),
                        "attachments": attachments,
                        "schema_version": 1,
                        "client_created_at": now.to_rfc3339(),
                        "disappears_at": disappears_dt.map(|dt| dt.to_rfc3339()),
                    });
                    let payload = match payload {
                        serde_json::Value::Object(map) => serde_json::Value::Object(
                            map.into_iter().filter(|(_, v)| !v.is_null()).collect(),
                        ),
                        other => other,
                    };

                    match insert_message_remote(state, &channel_id, &identity.id, &payload).await {
                        Ok(()) => {
                            {
                                let db = state.db.read().await;
                                let _ = db.update_message_status(&msg_id, &MessageStatus::Sent);
                                let _ = (*db).delete_pending_dm(&msg_id);
                            }
                            let _ = state.app.emit("veilanon:realtime-message", serde_json::json!({
                                "channel_id": channel_id.to_string(),
                                "id": msg_id.to_string(),
                            }));
                            info!("Flushed pending DM message for peer {}", peer_id);
                        }
                        Err(e) if is_offline_error(&e) => {
                            // Keep the pending row so the next flush retries it.
                            let db = state.db.read().await;
                            let _ = db.update_message_status(&msg_id, &MessageStatus::Queued);
                            debug!("Pending DM {} still offline: {}", msg_id, e);
                        }
                        Err(e) => {
                            error!(
                                "Pending DM {} for channel {} rejected by server: {}",
                                msg_id, channel_id, e
                            );
                            {
                                let db = state.db.read().await;
                                let _ = db.update_message_status(&msg_id, &MessageStatus::Failed);
                                let _ = (*db).delete_pending_dm(&msg_id);
                            }
                            let _ = state.app.emit(
                                "veilanon:message-failed",
                                serde_json::json!({
                                    "channelId": channel_id.to_string(),
                                    "messageId": msg_id.to_string(),
                                    "error": e.to_string(),
                                }),
                            );
                        }
                    }
                }
                Err(VeilError::PeerKeyMissing) => {
                    debug!("Still waiting for peer {} key; message {} stays queued", peer_id, msg_id);
                }
                Err(e) => {
                    warn!("Could not encrypt pending DM {} for peer {}: {}", msg_id, peer_id, e);
                }
            }
        }
    }
}

/// Send messages that were queued because their MLS group was not ready yet.
/// The local row carries `mls_pending` plus a channel-key ciphertext, so it can
/// be re-encrypted for MLS and delivered as soon as the handshake completes.
pub(crate) async fn flush_pending_mls_messages(state: &AppState) {
    if !config::configured("VEILANON_SUPABASE_URL") {
        return;
    }
    let Some(identity) = state.get_or_restore_identity().await else {
        return;
    };
    let Some(db_key) = state.get_db_key().await else {
        return;
    };

    let channel_ids: Vec<Uuid> = {
        let db = state.db.read().await;
        db.query_map(
            "SELECT DISTINCT channel_id FROM messages WHERE status = 'waiting_key' AND crypto_meta = ?1",
            rusqlite::params![MLS_PENDING_META],
            |row| row.get::<_, String>(0),
        )
        .unwrap_or_default()
        .into_iter()
        .filter_map(|id| Uuid::parse_str(&id).ok())
        .collect()
    };

    for channel_id in channel_ids {
        match super::mls::sync_channel_with_timeout(state, &channel_id).await {
            Ok(status) if status.ready => {}
            Ok(status) => {
                debug!(
                    "MLS flush: channel {} not ready yet (epoch {})",
                    channel_id, status.epoch
                );
                continue;
            }
            Err(e) => {
                warn!("MLS flush sync failed for channel {}: {}", channel_id, e);
                continue;
            }
        }

        let pending: Vec<Message> = {
            let db = state.db.read().await;
            db.get_messages(&channel_id, None, 100)
                .unwrap_or_default()
                .into_iter()
                .filter(|m| {
                    m.status == MessageStatus::WaitingKey
                        && m.crypto_meta.as_deref() == Some(MLS_PENDING_META)
                })
                .collect()
        };

        for msg in pending {
            let Some(plain) = decrypt_message_content(&db_key, &msg) else {
                warn!(
                    "Queued MLS message {} in channel {} cannot be re-read locally; marking failed",
                    msg.id, channel_id
                );
                {
                    let db = state.db.read().await;
                    let _ = db.update_message_status(&msg.id, &MessageStatus::Failed);
                }
                let _ = state.app.emit(
                    "veilanon:message-failed",
                    serde_json::json!({
                        "channelId": channel_id.to_string(),
                        "messageId": msg.id.to_string(),
                        "error": "queued message could not be re-encrypted",
                    }),
                );
                continue;
            };

            let ct =
                match super::mls::encrypt_channel_message(state, &channel_id, &msg.id, &plain).await {
                    Ok(ct) => ct,
                    Err(e) if is_mls_pending(&e) => {
                        debug!(
                            "MLS flush: channel {} still pending, message {} stays queued",
                            channel_id, msg.id
                        );
                        continue;
                    }
                    Err(e) => {
                        warn!(
                            "MLS flush encrypt failed for message {} (channel {}): {}",
                            msg.id, channel_id, e
                        );
                        continue;
                    }
                };

            let ciphertext = B64.encode(&ct);
            {
                let db = state.db.read().await;
                if let Err(e) =
                    db.update_message_crypto(&msg.id, &ciphertext, MLS_IV_PLACEHOLDER, Some("mls"))
                {
                    warn!("Could not store MLS ciphertext for message {}: {}", msg.id, e);
                }
            }
            let payload = message_payload(&msg, &ciphertext, MLS_IV_PLACEHOLDER, Some("mls"));

            match insert_message_remote(state, &channel_id, &identity.id, &payload).await {
                Ok(()) => {
                    {
                        let db = state.db.read().await;
                        let _ = db.update_message_status(&msg.id, &MessageStatus::Sent);
                    }
                    // Reuse the realtime bridge event: the UI re-syncs the
                    // channel and replaces the "Anahtar bekleniyor" bubble.
                    let _ = state.app.emit(
                        "veilanon:realtime-message",
                        serde_json::json!({
                            "channel_id": channel_id.to_string(),
                            "id": msg.id.to_string(),
                        }),
                    );
                    info!(
                        "SERVER_MESSAGE_INSERT channel={} message={} status=201 rows=1 flushed=waiting_key",
                        channel_id, msg.id
                    );
                }
                Err(e) if is_offline_error(&e) => {
                    debug!("MLS flush message {} still offline: {}", msg.id, e);
                }
                Err(e) => {
                    error!(
                        "SERVER_MESSAGE_INSERT channel={} message={} status={} error={} (queued MLS message rejected)",
                        channel_id, msg.id, http_status_of(&e), e
                    );
                    {
                        let db = state.db.read().await;
                        let _ = db.update_message_status(&msg.id, &MessageStatus::Failed);
                    }
                    let _ = state.app.emit(
                        "veilanon:message-failed",
                        serde_json::json!({
                            "channelId": channel_id.to_string(),
                            "messageId": msg.id.to_string(),
                            "error": e.to_string(),
                        }),
                    );
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mls_payload_never_sends_empty_iv() {
        // Regression: `messages.iv` has CHECK (iv <> ''), so an MLS row with an
        // empty iv is rejected by PostgREST with 400 and the message is lost.
        let message = Message {
            id: Uuid::new_v4(),
            channel_id: Uuid::new_v4(),
            sender_id: Uuid::new_v4(),
            sender_device_id: Uuid::new_v4(),
            content: Some("merhaba".into()),
            ciphertext: B64.encode(b"mls-ciphertext"),
            iv: MLS_IV_PLACEHOLDER.to_string(),
            crypto_meta: Some("mls".into()),
            message_type: MessageType::Text,
            status: MessageStatus::Sending,
            reply_to_id: None,
            pinned: false,
            reactions: Vec::new(),
            attachments: Vec::new(),
            edited_at: None,
            created_at: Utc::now(),
            deleted_at: None,
            disappears_at: None,
            schema_version: 1,
        };

        let payload = message_payload(
            &message,
            &message.ciphertext,
            &message.iv,
            message.crypto_meta.as_deref(),
        );

        assert_eq!(payload["crypto_meta"], "mls");
        assert_eq!(payload["iv"], MLS_IV_PLACEHOLDER);
        assert!(!payload["iv"].as_str().unwrap_or_default().is_empty());
        assert!(!payload["ciphertext"].as_str().unwrap_or_default().is_empty());
        assert_eq!(payload["sender_id"], message.sender_id.to_string());
        assert!(payload["sender_device_id"].is_string());
        assert!(payload["client_created_at"].is_string());
        // Nulls are dropped so the DB defaults apply instead of 400ing.
        assert!(payload.get("reply_to_id").is_none());
        assert!(payload.get("disappears_at").is_none());
    }

    #[test]
    fn mls_pending_errors_are_detected() {
        assert!(is_mls_pending(&VeilError::InvalidInput(
            super::super::mls::MLS_PENDING_HANDSHAKE_MSG.into()
        )));
        assert!(!is_mls_pending(&VeilError::PermissionDenied));
    }

    #[tokio::test]
    async fn stage_timeout_is_typed_and_fails_visibly() {
        let err = await_stage::<(), _>("unit_test", Duration::from_millis(10), async {
            tokio::time::sleep(Duration::from_secs(5)).await;
            Ok(())
        })
        .await
        .expect_err("must time out");

        assert!(is_timeout_error(&err));
        match &err {
            VeilError::Network(message) => assert_eq!(message, SEND_TIMEOUT_MSG),
            other => panic!("expected typed Network timeout, got {other:?}"),
        }
        // A timeout must never be silently downgraded to the offline queue.
        assert_eq!(classify_send_failure(&err), SendFailureKind::Failed);
    }

    #[test]
    fn send_failure_classification_keeps_timeout_and_server_errors_visible() {
        assert_eq!(
            classify_send_failure(&VeilError::Network(SEND_TIMEOUT_MSG.into())),
            SendFailureKind::Failed
        );
        assert_eq!(
            classify_send_failure(&VeilError::Network(
                super::super::mls::MLS_SYNC_TIMEOUT_MSG.into()
            )),
            SendFailureKind::Failed
        );
        assert_eq!(
            classify_send_failure(&VeilError::Network("network request failed".into())),
            SendFailureKind::Queued
        );
        assert_eq!(
            classify_send_failure(&VeilError::ServerError { code: 503 }),
            SendFailureKind::Queued
        );
        assert_eq!(
            classify_send_failure(&VeilError::ServerError { code: 400 }),
            SendFailureKind::Failed
        );
        assert_eq!(
            classify_send_failure(&VeilError::PermissionDenied),
            SendFailureKind::Failed
        );
    }

    #[test]
    fn local_row_survives_send_failure() {
        use crate::db::Database;

        let path = std::env::temp_dir().join(format!("ldchat-send-test-{}.db", Uuid::new_v4()));
        let message_id = Uuid::new_v4();
        let channel_id = Uuid::new_v4();
        {
            let db = Database::open(&path).expect("open temp db");
            db.run_migrations().expect("run migrations");
            db.execute(
                "INSERT INTO channels (id, name) VALUES (?1, 'test')",
                rusqlite::params![channel_id.to_string()],
            )
            .expect("seed channel");

            // send_message persists this exact row BEFORE any network wait.
            let msg = Message {
                id: message_id,
                channel_id,
                sender_id: Uuid::new_v4(),
                sender_device_id: Uuid::new_v4(),
                content: Some("merhaba".into()),
                ciphertext: String::new(),
                iv: String::new(),
                crypto_meta: None,
                message_type: MessageType::Text,
                status: MessageStatus::Sending,
                reply_to_id: None,
                pinned: false,
                reactions: Vec::new(),
                attachments: Vec::new(),
                edited_at: None,
                created_at: Utc::now(),
                deleted_at: None,
                disappears_at: None,
                schema_version: 1,
            };
            db.insert_message(&msg).expect("early local insert");

            // Encryption fills the same row; a failed/timed-out send only flips
            // its status. It is never deleted.
            db.update_message_crypto(&message_id, "Y2lwaGVy", "aXY=", Some("mls"))
                .expect("store ciphertext");
            db.update_message_status(&message_id, &MessageStatus::Failed)
                .expect("mark failed");

            let row = db.get_message(&message_id).expect("read row").expect("row kept");
            assert_eq!(row.status, MessageStatus::Failed);
            assert_eq!(row.ciphertext, "Y2lwaGVy");
            assert_eq!(row.iv, "aXY=");
        }
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn dm_root_key_is_symmetric() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let shared = [7u8; 32];
        let k1 = derive_dm_root_key(&shared, &a, &b).unwrap();
        let k2 = derive_dm_root_key(&shared, &b, &a).unwrap();
        assert_eq!(k1, k2);
        assert_ne!(k1, [0u8; 32]);
    }

    #[test]
    fn add_reaction_dedupes_same_actor() {
        let actor = Uuid::new_v4();
        let mut reactions: Vec<Reaction> = Vec::new();

        mutate_reactions(&mut reactions, "g���", actor, true);
        mutate_reactions(&mut reactions, "g���", actor, true);

        assert_eq!(reactions.len(), 1);
        assert_eq!(reactions[0].user_ids, vec![actor]);
        assert_eq!(reactions[0].count, 1);
    }

    #[test]
    fn remove_reaction_drops_empty_entries() {
        let actor = Uuid::new_v4();
        let mut reactions = vec![Reaction {
            emoji: "g���".to_string(),
            user_ids: vec![actor],
            count: 1,
        }];

        mutate_reactions(&mut reactions, "g���", actor, false);

        assert!(reactions.is_empty());
    }

    #[test]
    fn remove_reaction_keeps_other_actors() {
        let actor_a = Uuid::new_v4();
        let actor_b = Uuid::new_v4();
        let mut reactions = vec![Reaction {
            emoji: "g���".to_string(),
            user_ids: vec![actor_a, actor_b],
            count: 2,
        }];

        mutate_reactions(&mut reactions, "g���", actor_a, false);

        assert_eq!(reactions.len(), 1);
        assert_eq!(reactions[0].user_ids, vec![actor_b]);
        assert_eq!(reactions[0].count, 1);
    }
}

/// Real two-client DM crypto simulation: two `DeviceIdentity`s, the same root
/// derivation the app uses, mirrored ratchets, and the persisted-state
/// round trip. No network, no Tauri app handle needed.
#[cfg(test)]
mod dm_crypto_tests {
    use super::*;
    use crate::crypto::identity::DeviceIdentity;

    fn devices() -> (DeviceIdentity, DeviceIdentity) {
        (
            DeviceIdentity::from_seeds([11u8; 32], [12u8; 32]),
            DeviceIdentity::from_seeds([21u8; 32], [22u8; 32]),
        )
    }

    fn ids() -> (Uuid, Uuid) {
        (
            Uuid::parse_str("aaaaaaaa-0000-4000-8000-000000000001").unwrap(),
            Uuid::parse_str("bbbbbbbb-0000-4000-8000-000000000002").unwrap(),
        )
    }

    fn session(device: &DeviceIdentity, peer_pub: &str, root: [u8; 32]) -> RatchetState {
        RatchetState::new(device.dh_private_bytes(), &device.dh_public_hex(), peer_pub, root).unwrap()
    }

    #[test]
    fn dm_root_key_is_order_independent_and_matches_on_both_devices() {
        let (alice, bob) = devices();
        let (alice_id, bob_id) = ids();

        // Both sides compute the same X25519 shared secret from device keys.
        let shared_alice = alice.dh_agree(&bob.dh_public_hex()).unwrap();
        let shared_bob = bob.dh_agree(&alice.dh_public_hex()).unwrap();
        assert_eq!(shared_alice, shared_bob);

        // ...and the same root key, whatever the argument order is.
        let root_ab = derive_dm_root_key(&shared_alice, &alice_id, &bob_id).unwrap();
        let root_ab_rev = derive_dm_root_key(&shared_alice, &bob_id, &alice_id).unwrap();
        let root_ba = derive_dm_root_key(&shared_bob, &bob_id, &alice_id).unwrap();
        assert_eq!(root_ab, root_ab_rev);
        assert_eq!(root_ab, root_ba);

        // The ratchet's header key must be the public half of the DH private key.
        assert_eq!(
            alice.dh_public_hex(),
            alice.public_identity().unwrap().dh_public_key
        );
    }

    #[test]
    fn two_clients_both_directions_race_and_reopen() {
        let (alice, bob) = devices();
        let (alice_id, bob_id) = ids();
        let root = derive_dm_root_key(
            &alice.dh_agree(&bob.dh_public_hex()).unwrap(),
            &alice_id,
            &bob_id,
        )
        .unwrap();

        let mut a = session(&alice, &bob.dh_public_hex(), root);
        let mut b = session(&bob, &alice.dh_public_hex(), root);

        // Alice -> Bob.
        let (h, ct, n, key) = a.encrypt(b"selam bob").unwrap();
        assert_eq!(h.dh_public, alice.dh_public_hex());
        assert_eq!(b.decrypt(&h, &ct, &n).unwrap().0, b"selam bob");
        // Sender re-reads its own message from the cached key.
        assert_eq!(decrypt_aes_gcm(&key, &ct, &n).unwrap(), b"selam bob");

        // Bob -> Alice.
        let (h, ct, n, _) = b.encrypt(b"selam alice").unwrap();
        assert_eq!(a.decrypt(&h, &ct, &n).unwrap().0, b"selam alice");

        // Both send before receiving (race), then both decrypt.
        let (ha, ca, na, _) = a.encrypt(b"race a").unwrap();
        let (hb, cb, nb, _) = b.encrypt(b"race b").unwrap();
        assert_eq!(b.decrypt(&ha, &ca, &na).unwrap().0, b"race a");
        assert_eq!(a.decrypt(&hb, &cb, &nb).unwrap().0, b"race b");

        // "Close and reopen": serialize both states and keep talking.
        let (aj, bj) = (
            serde_json::to_string(&a).unwrap(),
            serde_json::to_string(&b).unwrap(),
        );
        drop(a);
        drop(b);
        let mut a: RatchetState = serde_json::from_str(&aj).unwrap();
        let mut b: RatchetState = serde_json::from_str(&bj).unwrap();
        let (h, ct, n, _) = a.encrypt(b"after reopen").unwrap();
        assert_eq!(b.decrypt(&h, &ct, &n).unwrap().0, b"after reopen");
        let (h, ct, n, _) = b.encrypt(b"still here").unwrap();
        assert_eq!(a.decrypt(&h, &ct, &n).unwrap().0, b"still here");
    }

    /// Reproduces the reported bug: a peer session whose `remote_dh_public` is a
    /// different key than the sender's header (the old code put the identity key
    /// in the header while the private key stayed the device one) must fail, and
    /// must not mutate the session. Rebuilding from device keys then decrypts the
    /// very same ciphertext.
    #[test]
    fn foreign_header_key_fails_without_mutating_then_rebuild_succeeds() {
        let (alice, bob) = devices();
        let (alice_id, bob_id) = ids();
        let root = derive_dm_root_key(
            &alice.dh_agree(&bob.dh_public_hex()).unwrap(),
            &alice_id,
            &bob_id,
        )
        .unwrap();

        let mut a = session(&alice, &bob.dh_public_hex(), root);

        // Bob's broken session points at some other key (the v0.1.7 shape).
        let wrong_peer = DeviceIdentity::from_seeds([77u8; 32], [78u8; 32]);
        let mut broken = session(&bob, &wrong_peer.dh_public_hex(), root);
        assert!(!broken.session_matches(&bob.dh_public_hex(), &alice.dh_public_hex()));

        let (h, ct, n, _) = a.encrypt(b"merhaba").unwrap();
        let before = broken.dh_public.clone();
        assert!(broken.decrypt(&h, &ct, &n).is_err());
        assert_eq!(
            broken.dh_public, before,
            "failed decrypt must not keep a DH ratchet step"
        );

        // Rebuild the session with the correct device pairing: same ciphertext.
        let mut b = session(&bob, &alice.dh_public_hex(), root);
        assert!(b.session_matches(&bob.dh_public_hex(), &alice.dh_public_hex()));
        assert_eq!(b.decrypt(&h, &ct, &n).unwrap().0, b"merhaba");
    }

    /// A row persisted by an older build (or one whose key pairing changed) must
    /// fail the fingerprint gate, which is what makes the loader rebuild it.
    #[test]
    fn stale_session_rows_fail_the_fingerprint_gate() {
        let (alice, bob) = devices();
        let (alice_id, bob_id) = ids();
        let root = derive_dm_root_key(
            &alice.dh_agree(&bob.dh_public_hex()).unwrap(),
            &alice_id,
            &bob_id,
        )
        .unwrap();
        let mut old_row = session(&alice, &bob.dh_public_hex(), root);

        // v1 rows deserialize with the fingerprint fields empty.
        old_row.own_device_public.clear();
        old_row.peer_device_public.clear();
        assert!(!old_row.session_matches(&alice.dh_public_hex(), &bob.dh_public_hex()));

        // A session established for another device/peer must not match either.
        let other = session(&alice, &bob.dh_public_hex(), root);
        assert!(!other.session_matches(&bob.dh_public_hex(), &alice.dh_public_hex()));

        assert_ne!(
            crate::db::Database::DM_SESSION_VERSION,
            1,
            "rows written before migration 0019 must be reset on load"
        );
    }
}
