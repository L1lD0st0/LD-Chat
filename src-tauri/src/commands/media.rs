//! Media IPC commands — LiveKit voice/video coordination
//!
//! SECURITY: LiveKit tokens are short-lived (2h), room-scoped, and minted
//! exclusively server-side by the Supabase `livekit-token` Edge Function after
//! verifying the caller's Supabase JWT and channel/space membership.
//! The desktop client NEVER embeds or handles any LiveKit signing secret and
//! NEVER logs tokens. E2EE call keys are derived locally from MLS export
//! secrets and never leave the client.

use tauri::{Manager, State};
use serde::{Deserialize, Serialize};
use tracing::info;
use uuid::Uuid;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;

use crate::state::AppState;
use crate::error::{VeilError, VeilResult};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveKitTokenResponse {
    pub token: String,
    pub url: String,
    pub room_name: String,
    pub is_e2ee: bool,
    /// E2EE scope description shown to user
    pub e2ee_scope: String,
    /// MLS export secret'inden türetilmiş oda anahtarı (yalnızca IPC, sunucu görmez).
    pub e2ee_key: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // camera/screen hints consumed by the JS LiveKit client
pub struct JoinVoiceInput {
    pub channel_id: String,
    pub with_camera: bool,
    pub with_screen: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetLivekitTokenInput {
    pub channel_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetAudioDeviceInput {
    pub device_id: Option<String>,
    pub device_type: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetVideoDeviceInput {
    pub device_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EdgeLiveKitTokenResponse {
    token: String,
    url: String,
    room_name: String,
}

fn validate_channel_id(channel_id: &str) -> VeilResult<Uuid> {
    Uuid::parse_str(channel_id)
        .map_err(|_| VeilError::InvalidInput("Invalid channel ID".into()))
}

/// Request a short-lived, room-scoped LiveKit token from the server-side
/// `livekit-token` Supabase Edge Function using the caller's Bearer JWT.
/// Ensures an active Supabase session before calling and performs a one-shot
/// refresh retry on `401 Unauthenticated` (cold auto-unlock / 1h JWT expiry).
/// Zero local secret-based token signing fallback exists in the client binary.
async fn fetch_livekit_token_from_edge(
    state: &State<'_, AppState>,
    channel_id: &str,
    accent_color: Option<String>,
) -> VeilResult<EdgeLiveKitTokenResponse> {
    let _ = validate_channel_id(channel_id)?;

    let payload = serde_json::json!({
        "channel_id": channel_id,
        "accentColor": accent_color.unwrap_or_else(|| "var(--veil-brand)".into()),
        "themeColor": "var(--veil-brand)",
    });

    super::auth::ensure_supabase_session(state).await;

    let first = {
        let network = state.network.read().await;
        network
            .api
            .invoke_function::<EdgeLiveKitTokenResponse>("livekit-token", &payload)
            .await
    };

    let result = match first {
        Err(VeilError::Unauthenticated) => {
            if super::auth::force_refresh_supabase_session(state).await {
                let network = state.network.read().await;
                network
                    .api
                    .invoke_function::<EdgeLiveKitTokenResponse>("livekit-token", &payload)
                    .await
            } else {
                Err(VeilError::Unauthenticated)
            }
        }
        other => other,
    };

    let edge_resp = result.map_err(|e| {
        tracing::error!("livekit-token edge function call failed: {:?}", e);
        match e {
            VeilError::Unauthenticated
            | VeilError::PermissionDenied
            | VeilError::NotConfigured(_)
            | VeilError::InvalidInput(_) => e,
            _ => VeilError::VoiceConnectionError,
        }
    })?;

    if edge_resp.token.is_empty() || edge_resp.url.is_empty() || edge_resp.room_name.is_empty() {
        tracing::error!("livekit-token edge function returned incomplete response");
        return Err(VeilError::VoiceConnectionError);
    }

    Ok(edge_resp)
}

/// Join a voice channel — token minted server-side via the `livekit-token` Edge Function.
/// E2EE kanallarında oda anahtarı MLS export secret'inden türetilir ve yalnızca
/// IPC üzerinden istemciye verilir (sunucu anahtarı asla görmez).
#[tauri::command]
pub async fn join_voice_channel(
    input: JoinVoiceInput,
    state: State<'_, AppState>,
) -> Result<LiveKitTokenResponse, VeilError> {
    let identity = state.get_or_restore_identity().await.ok_or_else(|| {
        tracing::error!("join_voice_channel: user not authenticated");
        VeilError::Unauthenticated
    })?;

    info!("Joining voice channel '{}' for user: {} ({})", input.channel_id, identity.username, identity.id);

    let accent_color = state.settings.read().await.accent_color.clone();
    let edge = fetch_livekit_token_from_edge(&state, &input.channel_id, accent_color).await?;

    // Kanala ait MLS/DM E2EE oturumu varsa (veya DM kanalıysa) oda anahtarı türet.
    let mut is_e2ee = false;
    let mut e2ee_scope = "transport-encrypted".to_string();
    let mut e2ee_key = None;
    let (e2ee, is_dm_like): (i64, bool) = {
        let db = state.db.read().await;
        db.query_row(
            "SELECT is_e2ee, CASE WHEN space_id IS NULL OR channel_type IN ('dm','group_dm') THEN 1 ELSE 0 END FROM channels WHERE id = ?1",
            rusqlite::params![input.channel_id],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)? != 0)),
        )
        .unwrap_or((1, true))
    };
    if e2ee != 0 || is_dm_like {
        if let Ok(Some(key)) = super::mls::mls_call_key(input.channel_id.clone(), state.clone()).await {
            is_e2ee = true;
            e2ee_scope = if is_dm_like {
                "X25519 + HKDF DM media E2EE".to_string()
            } else {
                "MLS media E2EE (odadaki herkes için uçtan uca)".to_string()
            };
            e2ee_key = Some(key);
        }
    }

    // Ephemeral signal over realtime so non-connected users in the space can see who is in the voice channel
    let realtime = state.network.read().await.realtime.clone();
    realtime.broadcast(serde_json::json!({
        "type": "voice_presence",
        "action": "join",
        "channel_id": input.channel_id,
        "user_id": identity.id.to_string(),
        "username": identity.username,
        "display_name": identity.display_name,
        "avatar_hash": identity.avatar_hash,
    }));

    Ok(LiveKitTokenResponse {
        token: edge.token,
        url: edge.url,
        room_name: edge.room_name,
        is_e2ee,
        e2ee_scope,
        e2ee_key,
    })
}

/// Leave the current voice channel
#[tauri::command]
pub async fn leave_voice_channel(state: State<'_, AppState>) -> Result<(), VeilError> {
    info!("Leaving voice channel");
    if let Some(identity) = state.get_or_restore_identity().await {
        let realtime = state.network.read().await.realtime.clone();
        realtime.broadcast(serde_json::json!({
            "type": "voice_presence",
            "action": "leave",
            "user_id": identity.id.to_string(),
        }));
    }
    Ok(())
}

/// Get a LiveKit token (used by the JS LiveKit client) — minted server-side via Edge Function.
#[tauri::command]
pub async fn get_livekit_token(
    input: GetLivekitTokenInput,
    state: State<'_, AppState>,
) -> Result<LiveKitTokenResponse, VeilError> {
    let identity = state.get_or_restore_identity().await.ok_or(VeilError::Unauthenticated)?;

    let accent_color = state.settings.read().await.accent_color.clone();
    let edge = fetch_livekit_token_from_edge(&state, &input.channel_id, accent_color).await?;

    let mut is_e2ee = false;
    let mut e2ee_key = None;
    let e2ee: i64 = {
        let db = state.db.read().await;
        db.query_row(
            "SELECT is_e2ee FROM channels WHERE id = ?1",
            rusqlite::params![input.channel_id],
            |r| r.get(0),
        )
        .unwrap_or(0)
    };
    if e2ee != 0 {
        if let Ok(Some(key)) = super::mls::mls_call_key(input.channel_id.clone(), state.clone()).await {
            is_e2ee = true;
            e2ee_key = Some(key);
        }
    }

    // Ephemeral signal over realtime so non-connected users in the space can see who is in the voice channel
    let network = state.network.read().await;
    network.realtime.broadcast(serde_json::json!({
        "type": "voice_presence",
        "action": "join",
        "channel_id": input.channel_id,
        "user_id": identity.id.to_string(),
        "username": identity.username,
        "display_name": identity.display_name,
        "avatar_hash": identity.avatar_hash,
    }));

    Ok(LiveKitTokenResponse {
        token: edge.token,
        url: edge.url,
        room_name: edge.room_name,
        is_e2ee,
        e2ee_scope: if is_e2ee { "MLS media E2EE".into() } else { "transport-encrypted".into() },
        e2ee_key,
    })
}

/// Start screen sharing — requires explicit OS permission grant
#[tauri::command]
pub async fn start_screen_share(_state: State<'_, AppState>) -> Result<(), VeilError> {
    info!("Screen share requested — awaiting OS permission");
    // The JS LiveKit client handles the actual screen capture API
    Ok(())
}

/// Stop screen sharing
#[tauri::command]
pub async fn stop_screen_share(_state: State<'_, AppState>) -> Result<(), VeilError> {
    info!("Screen share stopped");
    Ok(())
}

/// Set audio input/output device
#[tauri::command]
pub async fn set_audio_device(
    input: SetAudioDeviceInput,
    state: State<'_, AppState>,
) -> Result<(), VeilError> {
    let data_dir = state.app.path().app_data_dir()
        .map_err(|_| VeilError::FileError(std::io::Error::new(std::io::ErrorKind::NotFound, "app data dir")))?;
    let mut settings = state.settings.write().await;
    let SetAudioDeviceInput { device_id, device_type } = input;
    match device_type.as_str() {
        "input" => settings.input_device_id = device_id,
        "output" => settings.output_device_id = device_id,
        _ => return Err(VeilError::InvalidInput("device_type must be 'input' or 'output'".into())),
    }
    settings.save(&data_dir)?;
    Ok(())
}

/// Set video device
#[tauri::command]
pub async fn set_video_device(
    input: SetVideoDeviceInput,
    state: State<'_, AppState>,
) -> Result<(), VeilError> {
    let data_dir = state.app.path().app_data_dir()
        .map_err(|_| VeilError::FileError(std::io::Error::new(std::io::ErrorKind::NotFound, "app data dir")))?;
    let mut settings = state.settings.write().await;
    settings.video_device_id = input.device_id;
    settings.save(&data_dir)?;
    Ok(())
}

/// Toggle microphone mute
#[tauri::command]
#[allow(unused_variables)]
pub async fn toggle_mute(state: State<'_, AppState>) -> Result<(), VeilError> {
    // Mute state managed by JS LiveKit client; this is for persistence
    Ok(())
}

/// Toggle camera
#[tauri::command]
#[allow(unused_variables)]
pub async fn toggle_camera(state: State<'_, AppState>) -> Result<(), VeilError> {
    // Camera state managed by JS LiveKit client
    Ok(())
}

/// Broadcast voice state (mute, deafen, camera, screenshare, speaking) to all users in space
#[derive(Debug, Deserialize)]
pub struct BroadcastVoiceStateInput {
    pub channel_id: String,
    pub is_muted: bool,
    pub is_deafened: bool,
    pub is_camera_on: bool,
    pub is_screen_sharing: bool,
    pub is_speaking: bool,
}

#[tauri::command]
pub async fn broadcast_voice_state(
    input: BroadcastVoiceStateInput,
    state: State<'_, AppState>,
) -> Result<(), VeilError> {
    if let Some(identity) = state.get_or_restore_identity().await {
        let network = state.network.read().await;
        network.realtime.broadcast(serde_json::json!({
            "type": "voice_presence",
            "action": "state",
            "channel_id": input.channel_id,
            "user_id": identity.id.to_string(),
            "username": identity.username,
            "display_name": identity.display_name,
            "avatar_hash": identity.avatar_hash,
            "is_muted": input.is_muted,
            "is_deafened": input.is_deafened,
            "is_camera_on": input.is_camera_on,
            "is_screen_sharing": input.is_screen_sharing,
            "is_speaking": input.is_speaking,
        }));
    }
    Ok(())
}

/// 1:1 çağrı sinyali (`call_invite` / `call_decline` / `call_end`).
/// Ephemeral: realtime broadcast kanalından gider, veritabanına yazılmaz.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallSignalInput {
    pub kind: String,
    pub channel_id: String,
    pub peer_id: String,
    pub video: bool,
}

#[tauri::command]
pub async fn broadcast_call_signal(
    input: CallSignalInput,
    state: State<'_, AppState>,
) -> Result<(), VeilError> {
    let kind = match input.kind.as_str() {
        "call_invite" | "call_decline" | "call_end" => input.kind.as_str(),
        _ => return Err(VeilError::InvalidInput("invalid call signal kind".into())),
    };
    let Some(identity) = state.get_or_restore_identity().await else {
        return Ok(());
    };
    let realtime = state.network.read().await.realtime.clone();
    realtime.broadcast(serde_json::json!({
        "type": kind,
        "channelId": input.channel_id,
        "targetId": input.peer_id,
        "fromUserId": identity.id.to_string(),
        "fromUsername": identity.username,
        "fromDisplayName": identity.display_name,
        "fromAvatarHash": identity.avatar_hash,
        "video": input.video,
        "sentAt": chrono::Utc::now().timestamp_millis(),
    }));
    Ok(())
}

/// Read a local image file and return it as a base64 data URL for inline preview.
#[tauri::command]
pub async fn read_image_as_base64(path: String) -> Result<String, VeilError> {
    let ext = std::path::Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .filter(|e| matches!(e.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif"))
        .ok_or_else(|| VeilError::InvalidInput("Geçersiz görüntü dosyası.".into()))?;
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "jpeg",
        other => other,
    };
    let bytes = std::fs::read(&path).map_err(VeilError::FileError)?;
    Ok(format!("data:image/{mime};base64,{}", B64.encode(&bytes)))
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edge_livekit_token_response_deserializes_camel_case() {
        let raw = r#"{"token":"jwt.part.sig","url":"wss://rtc.example.com","roomName":"channel-123"}"#;
        let parsed: EdgeLiveKitTokenResponse =
            serde_json::from_str(raw).expect("edge response must deserialize");
        assert_eq!(parsed.token, "jwt.part.sig");
        assert_eq!(parsed.url, "wss://rtc.example.com");
        assert_eq!(parsed.room_name, "channel-123");
    }

    #[test]
    fn validate_channel_id_rejects_non_uuid() {
        assert!(validate_channel_id("not-a-uuid").is_err());
        let id = Uuid::new_v4().to_string();
        assert!(validate_channel_id(&id).is_ok());
    }

    fn temp_media_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("veil-media-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir must be creatable");
        dir
    }

    #[tokio::test]
    async fn read_image_as_base64_rejects_non_image_extension() {
        let dir = temp_media_dir();
        let path = dir.join("note.txt");
        std::fs::write(&path, b"not an image").expect("fixture write");

        let err =
            read_image_as_base64(path.to_string_lossy().to_string()).await.unwrap_err();
        assert!(matches!(err, VeilError::InvalidInput(_)));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn read_image_as_base64_round_trips_png_bytes() {
        use base64::Engine as _;

        let source: &[u8] = b"\x89PNG\r\n\x1a\nfake-png-payload";
        let dir = temp_media_dir();
        let path = dir.join("avatar.png");
        std::fs::write(&path, source).expect("fixture write");

        let data_url =
            read_image_as_base64(path.to_string_lossy().to_string()).await.unwrap();
        assert!(data_url.starts_with("data:image/png;base64,"));

        let payload = data_url.split_once(',').expect("data URL must contain a comma").1;
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(payload)
            .expect("payload must be valid base64");
        assert_eq!(decoded, source);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
