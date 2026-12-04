//! "Şu An Dinliyor / Oynuyor" rich presence — local, best-effort.
//!
//! Nothing here is persisted: the activity is computed on demand, mirrored to
//! peers only through the existing realtime broadcast channel, and dropped as
//! soon as the media session or process disappears.
//!
//! Windows-only sources:
//!   - Music: Windows SMTC (`Windows.Media.Control`) current session.
//!   - Games: `tasklist` scan against a known executable map.
//! Cover art comes from the public iTunes Search API (title + artist only, no
//! account data) and is silently dropped on any failure.

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::error::VeilError;
use crate::state::AppState;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalActivity {
    /// "playing" (game) or "listening" (music).
    pub kind: String,
    pub name: String,
    pub detail: Option<String>,
    pub image_url: Option<String>,
    /// Unix seconds — when the song/game started (best effort).
    pub started_at: Option<i64>,
}

/// Executable → display name. First match wins, so the order is the priority.
#[cfg(target_os = "windows")]
const GAMES: &[(&str, &str)] = &[
    ("valorant-win64-shipping.exe", "Valorant"),
    ("league of legends.exe", "League of Legends"),
    ("cs2.exe", "Counter-Strike 2"),
    ("cyberpunk2077.exe", "Cyberpunk 2077"),
    ("gta5.exe", "GTA V"),
    ("gtaiv.exe", "GTA IV"),
    ("stardew valley.exe", "Stardew Valley"),
    ("phasmophobia.exe", "Phasmophobia"),
    ("fc26.exe", "EA SPORTS FC 26"),
    ("rocketleague.exe", "Rocket League"),
    ("minecraft.windows.exe", "Minecraft"),
];

#[cfg(target_os = "windows")]
fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// `tasklist /FO CSV /NH` output → executable names (lowercased, first CSV column).
fn parse_tasklist_csv(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|line| {
            let rest = line.trim().strip_prefix('"')?;
            let end = rest.find('"')?;
            let name = rest[..end].trim().to_lowercase();
            (!name.is_empty()).then_some(name)
        })
        .collect()
}

#[cfg(target_os = "windows")]
mod windows_sources {
    use super::{parse_tasklist_csv, GAMES, LocalActivity};
    use std::collections::{HashMap, HashSet};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    use once_cell::sync::Lazy;

    /// exe → first time seen (unix seconds). Pruned to running processes so a
    /// restart of the same game resets its `started_at`.
    static FIRST_SEEN: Lazy<Mutex<HashMap<String, i64>>> = Lazy::new(|| Mutex::new(HashMap::new()));

    /// `{artist}|{title}` → (cover url, fetched at). 10 min TTL, negatives cached too.
    static ART_CACHE: Lazy<Mutex<HashMap<String, (Option<String>, Instant)>>> =
        Lazy::new(|| Mutex::new(HashMap::new()));

    static HTTP: Lazy<Option<reqwest::Client>> = Lazy::new(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(4))
            .build()
            .ok()
    });

    fn running_processes() -> Vec<String> {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let output = std::process::Command::new("tasklist")
            .args(["/FO", "CSV", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        match output {
            Ok(out) => parse_tasklist_csv(&String::from_utf8_lossy(&out.stdout)),
            Err(_) => Vec::new(),
        }
    }

    /// SMTC current session → (title, artist, started_at). None unless playing.
    pub fn detect_music() -> Option<LocalActivity> {
        use windows::Media::Control::{
            GlobalSystemMediaTransportControlsSessionManager as Manager,
            GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
        };

        let manager = Manager::RequestAsync().ok()?.GetResults().ok()?;
        let session = manager.GetCurrentSession().ok()?;
        let playing = session
            .GetPlaybackInfo()
            .ok()
            .and_then(|info| info.PlaybackStatus().ok())
            .map(|status| status == PlaybackStatus::Playing)
            .unwrap_or(false);
        if !playing {
            return None;
        }

        let props = session.TryGetMediaPropertiesAsync().ok()?.GetResults().ok()?;
        let title = props
            .Title()
            .map(|value| value.to_string())
            .unwrap_or_default()
            .trim()
            .to_string();
        if title.is_empty() {
            return None;
        }
        let artist = props
            .Artist()
            .map(|value| value.to_string())
            .unwrap_or_default()
            .trim()
            .to_string();

        // Timeline position → wall-clock start (100 ns ticks).
        let started_at = session
            .GetTimelineProperties()
            .ok()
            .and_then(|timeline| timeline.Position().ok())
            .map(|position| super::now_unix() - position.Duration / 10_000_000)
            .filter(|started| *started > 0);

        Some(LocalActivity {
            kind: "listening".to_string(),
            name: title,
            detail: (!artist.is_empty()).then_some(artist),
            image_url: None,
            started_at,
        })
    }

    /// First known game in `GAMES` that currently runs.
    pub fn detect_game() -> Option<LocalActivity> {
        let running: HashSet<String> = running_processes().into_iter().collect();
        if running.is_empty() {
            return None;
        }

        let now = super::now_unix();
        let mut first_seen = FIRST_SEEN.lock().unwrap_or_else(|e| e.into_inner());
        first_seen.retain(|exe, _| running.contains(exe));

        let (exe, name) = GAMES
            .iter()
            .find(|(exe, _)| running.contains(*exe))?;
        let started_at = *first_seen.entry((*exe).to_string()).or_insert(now);

        Some(LocalActivity {
            kind: "playing".to_string(),
            name: (*name).to_string(),
            detail: None,
            image_url: None,
            started_at: Some(started_at),
        })
    }

    /// iTunes Search API cover art, 300x300. Cached for 10 minutes; any failure is None.
    pub async fn album_art(artist: &str, title: &str) -> Option<String> {
        let term = format!("{artist} {title}").trim().to_string();
        if term.is_empty() {
            return None;
        }
        let key = format!("{artist}|{title}");
        if let Some((cached, at)) = ART_CACHE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&key)
            .cloned()
        {
            if at.elapsed() < Duration::from_secs(600) {
                return cached;
            }
        }

        let mut found: Option<String> = None;
        if let Some(client) = HTTP.as_ref() {
            let response = client
                .get("https://itunes.apple.com/search")
                .query(&[("term", term.as_str()), ("limit", "1"), ("entity", "song")])
                .send()
                .await;
            if let Ok(response) = response {
                if let Ok(body) = response.json::<serde_json::Value>().await {
                    found = body
                        .pointer("/results/0/artworkUrl100")
                        .and_then(|value| value.as_str())
                        .map(|url| url.replace("100x100bb", "300x300bb"));
                }
            }
        }

        ART_CACHE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key, (found.clone(), Instant::now()));
        found
    }
}

/// Current local rich presence. `None` when nothing is playing or on any failure —
/// this command never panics and never blocks the async runtime.
#[tauri::command]
pub async fn get_local_activity() -> Option<LocalActivity> {
    #[cfg(target_os = "windows")]
    {
        let music = tauri::async_runtime::spawn_blocking(windows_sources::detect_music)
            .await
            .ok()
            .flatten();
        if let Some(mut activity) = music {
            // Music wins over a running game.
            if let Some(detail) = activity.detail.clone() {
                activity.image_url = windows_sources::album_art(&detail, &activity.name).await;
            }
            return Some(activity);
        }
        return tauri::async_runtime::spawn_blocking(windows_sources::detect_game)
            .await
            .ok()
            .flatten();
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

/// Mirror the local activity to peers over the existing realtime broadcast
/// channel (`presence_activity`, same topic as typing/voice presence).
#[tauri::command]
pub async fn broadcast_activity(
    activity: Option<LocalActivity>,
    state: State<'_, AppState>,
) -> Result<(), VeilError> {
    let Some(identity) = state.get_or_restore_identity().await else {
        return Ok(());
    };
    let realtime = state.network.read().await.realtime.clone();
    realtime.broadcast(serde_json::json!({
        "type": "presence_activity",
        "user_id": identity.id.to_string(),
        "activity": activity,
    }));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tasklist_csv_process_names() {
        let sample = "\"VALORANT-Win64-Shipping.exe\",\"4242\",\"Console\",\"1\",\"1.234 K\"\r\n\
                      \"cs2.exe\",\"12\",\"Console\",\"1\",\"900 K\"\r\n\
                      \r\n";
        assert_eq!(
            parse_tasklist_csv(sample),
            vec![
                "valorant-win64-shipping.exe".to_string(),
                "cs2.exe".to_string()
            ]
        );
        assert!(parse_tasklist_csv("INFO: No tasks are running").is_empty());
    }

    #[test]
    fn local_activity_serializes_camel_case() {
        let activity = LocalActivity {
            kind: "listening".into(),
            name: "Şarkı".into(),
            detail: Some("Sanatçı".into()),
            image_url: None,
            started_at: Some(1),
        };
        let json = serde_json::to_value(&activity).unwrap();
        assert_eq!(json["kind"], "listening");
        assert_eq!(json["name"], "Şarkı");
        assert_eq!(json["detail"], "Sanatçı");
        assert!(json["imageUrl"].is_null());
        assert_eq!(json["startedAt"], 1);
    }
}
