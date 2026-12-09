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
use super::activity_history;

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

/// Executable → (display name, optional Steam AppID). First match wins, so order is priority.
#[cfg(target_os = "windows")]
const GAMES: &[(&str, &str, Option<u32>)] = &[
    ("valorant-win64-shipping.exe", "VALORANT", None),
    ("valorant.exe", "VALORANT", None),
    ("league of legends.exe", "League of Legends", None),
    ("leagueclientux.exe", "League of Legends", None),
    ("lor.exe", "Legends of Runeterra", None),
    ("fortniteclient-win64-shipping.exe", "Fortnite", None),
    ("robloxplayerbeta.exe", "Roblox", None),
    ("overwatch.exe", "Overwatch 2", None),
    ("wow.exe", "World of Warcraft", None),
    ("wowclassic.exe", "World of Warcraft", None),
    ("cs2.exe", "Counter-Strike 2", Some(730)),
    ("cyberpunk2077.exe", "Cyberpunk 2077", Some(1091500)),
    ("gta5.exe", "GTA V", Some(271590)),
    ("gtaiv.exe", "GTA IV", Some(12210)),
    ("stardew valley.exe", "Stardew Valley", Some(413150)),
    ("stardewmoddingapi.exe", "Stardew Valley", Some(413150)),
    ("phasmophobia.exe", "Phasmophobia", Some(739630)),
    ("fc26.exe", "EA SPORTS FC 26", Some(3405690)),
    ("rocketleague.exe", "Rocket League", Some(252950)),
    ("minecraft.windows.exe", "Minecraft", None),
    ("eldenring.exe", "Elden Ring", Some(1245620)),
    ("bg3.exe", "Baldur's Gate 3", Some(1086940)),
    ("bg3_dx11.exe", "Baldur's Gate 3", Some(1086940)),
    ("terraria.exe", "Terraria", Some(105600)),
    ("rustclient.exe", "Rust", Some(252490)),
    ("r5apex.exe", "Apex Legends", Some(1172470)),
    ("dota2.exe", "Dota 2", Some(570)),
    ("lethal company.exe", "Lethal Company", Some(1966720)),
    ("hades.exe", "Hades", Some(1145360)),
    ("hollow_knight.exe", "Hollow Knight", Some(367520)),
];

/// Helper/launcher processes that must never count as gameplay.
#[cfg(target_os = "windows")]
const NOT_GAMES: &[&str] = &[
    "riotclientservices.exe", "riotclientux.exe", "riotclientcrashhandler.exe",
    "vgc.exe", "vgtray.exe", "epicgameslauncher.exe", "epicwebhelper.exe",
    "crashreportclient.exe", "unrealcefsubprocess.exe",
];

fn steam_header_url(app_id: u32) -> String {
    // Vertical library capsule keeps logos uncropped in the profile showcase.
    format!("https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{app_id}/library_600x900.jpg")
}

#[cfg(target_os = "windows")]
fn known_steam_app_id_by_name(name: &str) -> Option<u32> {
    let lower = name.trim().to_lowercase();
    GAMES
        .iter()
        .find_map(|(_, game_name, app_id)| (game_name.to_lowercase() == lower).then_some(*app_id).flatten())
}

#[cfg(target_os = "windows")]
fn parse_epic_manifest(json: &str) -> Option<(String, String)> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    let name = value.get("DisplayName")?.as_str()?.trim();
    let exe = value.get("LaunchExecutable")?.as_str()?.trim();
    if name.is_empty() || exe.is_empty() {
        return None;
    }
    let file = std::path::Path::new(exe).file_name()?.to_string_lossy().to_ascii_lowercase();
    Some((file, name.to_string()))
}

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
            .timeout(Duration::from_secs(3))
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
    fn clean_artist(raw: &str) -> String {
        let trimmed = raw.trim();
        let bullet = trimmed.split('•').next().unwrap_or(trimmed).trim();
        let dash = bullet.split(" - ").next().unwrap_or(bullet).trim();
        normalize_artist(dash)
    }

    /// Pick the first actively playing SMTC session, not just the current one.
    pub fn detect_music() -> Option<LocalActivity> {
        use windows::Media::Control::{
            GlobalSystemMediaTransportControlsSessionManager as Manager,
            GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
        };

        let manager = Manager::RequestAsync().ok()?.GetResults().ok()?;
        let sessions = manager.GetSessions().ok()?;
        let session = sessions.into_iter().find(|session| {
            session
                .GetPlaybackInfo()
                .ok()
                .and_then(|info| info.PlaybackStatus().ok())
                .map(|status| status == PlaybackStatus::Playing)
                .unwrap_or(false)
        })?;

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
        let mut raw_artist = props
            .Artist()
            .map(|value| value.to_string())
            .unwrap_or_default();
        if raw_artist.trim().is_empty() {
            raw_artist = props
                .AlbumArtist()
                .map(|value| value.to_string())
                .unwrap_or_default();
        }
        if raw_artist.trim().is_empty() {
            raw_artist = props
                .Subtitle()
                .map(|value| value.to_string())
                .unwrap_or_default();
        }
        let artist = clean_artist(&raw_artist);
        if !is_music_metadata(&title, &artist) {
            return None;
        }

        // Timeline position -> wall-clock start (100 ns ticks).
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
    /// YouTube Music reports label channels as "Artist - Topic"; strip the suffix
/// before displaying or searching iTunes.
pub(crate) fn normalize_artist(artist: &str) -> String {
    let trimmed = artist.trim();
    let lower = trimmed.to_lowercase();
    let suffix = " - topic";
    if lower.ends_with(suffix) {
        trimmed[..trimmed.len() - suffix.len()].trim().to_string()
    } else {
        trimmed.to_string()
    }
}

/// Reject SMTC entries that are clearly videos, streams, podcasts or browser
/// placeholders. Empty artists are never counted as listening history.
pub(crate) fn is_music_metadata(title: &str, artist: &str) -> bool {
    let title = title.trim().to_lowercase();
    let artist = artist.trim().to_lowercase();
    if title.is_empty() || artist.is_empty() {
        return false;
    }
    if matches!(artist.as_str(), "youtube" | "youtube music" | "spotify" | "browser") {
        return false;
    }
    const REJECT: &[&str] = &[
        "official video", "music video", "lyrics video", "lyric video", "official audio",
        "live at", "live performance", "concert", "full album", "podcast", "interview",
        "trailer", "teaser", "stream", "canlı", "yayın", "radyo", "radio", "mix",
    ];
    !REJECT.iter().any(|needle| title.contains(needle))
}

    fn epic_games() -> Vec<(String, String)> {
        static CACHE: Lazy<Mutex<Option<(Instant, Vec<(String, String)>)>>> = Lazy::new(|| Mutex::new(None));
        {
            let guard = CACHE.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((at, list)) = guard.as_ref() {
                if at.elapsed() < Duration::from_secs(300) { return list.clone(); }
            }
        }
        let root = std::env::var("ProgramData").unwrap_or_else(|_| "C:\\ProgramData".into());
        let dir = std::path::Path::new(&root).join("Epic/EpicGamesLauncher/Data/Manifests");
        let mut games = Vec::new();
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                if entry.path().extension().and_then(|v| v.to_str()) != Some("item") { continue; }
                if let Ok(text) = std::fs::read_to_string(entry.path()) {
                    if let Some(pair) = super::parse_epic_manifest(&text) { games.push(pair); }
                }
            }
        }
        *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), games.clone()));
        games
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

        if let Some((exe, name, app_id)) = GAMES
            .iter()
            .find(|(exe, _, _)| running.contains(*exe))
        {
            let started_at = *first_seen.entry((*exe).to_string()).or_insert(now);
            return Some(LocalActivity {
                kind: "playing".to_string(),
                name: (*name).to_string(),
                detail: None,
                image_url: app_id.map(super::steam_header_url),
                started_at: Some(started_at),
            });
        }

        // Epic manifests: match the launch executable from installed *.item data.
        for (exe, name) in epic_games() {
            if running.contains(&exe) && !super::NOT_GAMES.contains(&exe.as_str()) {
                let started_at = *first_seen.entry(exe.clone()).or_insert(now);
                return Some(LocalActivity {
                    kind: "playing".to_string(),
                    name,
                    detail: Some("Epic Games".to_string()),
                    image_url: None,
                    started_at: Some(started_at),
                });
            }
        }
        None
    }

    /// Steam Store public search / known AppID cover art. Cached for 10 minutes; any failure is None.
    pub async fn game_art(name: &str, steam_app_id: Option<u32>) -> Option<String> {
        if let Some(id) = steam_app_id.or_else(|| super::known_steam_app_id_by_name(name)) {
            return Some(super::steam_header_url(id));
        }
        let term = name.trim();
        if term.is_empty() {
            return None;
        }
        let key = format!("game|{}", term.to_lowercase());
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
                .get("https://store.steampowered.com/api/storesearch/")
                .query(&[("term", term), ("l", "english"), ("cc", "US")])
                .send()
                .await;
            if let Ok(response) = response {
                if let Ok(body) = response.json::<serde_json::Value>().await {
                    found = body
                        .pointer("/items/0/id")
                        .and_then(|v| v.as_u64())
                        .map(|id| super::steam_header_url(id as u32))
                        .or_else(|| {
                            body.pointer("/items/0/tiny_image")
                                .and_then(|v| v.as_str())
                                .map(str::to_string)
                        });
                }
            }
        }

        ART_CACHE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key, (found.clone(), Instant::now()));
        found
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
                        .map(|url| url.replace("100x100bb", "600x600bb"));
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
        // Oyun etkinliği her zaman arka plan tarayıcı/müzik oturumundan önceliklidir.
        let game = tauri::async_runtime::spawn_blocking(windows_sources::detect_game)
            .await
            .ok()
            .flatten();
        if let Some(mut activity) = game {
            if activity.image_url.is_none() {
                activity.image_url = windows_sources::game_art(&activity.name, None).await;
            }
            return Some(activity);
        }

        let music = tauri::async_runtime::spawn_blocking(windows_sources::detect_music)
            .await
            .ok()
            .flatten();
        if let Some(mut activity) = music {
            if let Some(detail) = activity.detail.clone() {
                activity.image_url = windows_sources::album_art(&detail, &activity.name).await;
            }
            return Some(activity);
        }
        None
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

/// Tıklanan kullanıcı/aktivite kartı için oyun kapağı veya albüm görseli çözer.
#[tauri::command]
pub async fn get_activity_artwork(
    kind: String,
    name: String,
    detail: Option<String>,
) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        if kind == "listening" {
            let artist = detail.unwrap_or_default();
            return windows_sources::album_art(&artist, &name).await;
        }
        return windows_sources::game_art(&name, None).await;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (kind, name, detail);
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
    let summary = {
        let db = state.db.read().await;
        activity_history::summary_snapshot(&db)
    };
    let realtime = state.network.read().await.realtime.clone();
    realtime.broadcast(serde_json::json!({
        "type": "presence_activity",
        "user_id": identity.id.to_string(),
        "activity": activity,
        "summary": summary,
    }));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "windows")]
    use super::windows_sources::{is_music_metadata, normalize_artist};

    #[test]
    fn riot_launchers_are_excluded() {
        for exe in ["riotclientservices.exe", "vgc.exe", "vgtray.exe"] {
            assert!(NOT_GAMES.contains(&exe));
        }
        assert!(GAMES.iter().any(|(exe, name, _)| *exe == "leagueclientux.exe" && *name == "League of Legends"));
    }

    #[test]
    fn parses_epic_manifest_launch_executable() {
        let json = r#"{"DisplayName":"Fortnite","InstallLocation":"C:\\Games\\Fortnite","LaunchExecutable":"FortniteGame\\Binaries\\Win64\\FortniteClient-Win64-Shipping.exe"}"#;
        assert_eq!(
            parse_epic_manifest(json),
            Some(("fortniteclient-win64-shipping.exe".into(), "Fortnite".into()))
        );
    }

    #[test]
    fn rejects_browser_video_and_empty_artist_metadata() {
        assert!(is_music_metadata("Song", "Artist"));
        assert!(!is_music_metadata("Song", ""));
        assert!(!is_music_metadata("Song (Official Video)", "Artist"));
        assert!(!is_music_metadata("Live at Wembley", "Artist"));
        assert!(!is_music_metadata("Song", "YouTube Music"));
        assert_eq!(normalize_artist("Tarkan - Topic"), "Tarkan");
    }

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

    #[test]
    fn steam_header_url_formats_known_appid() {
        assert_eq!(
            steam_header_url(413150),
            "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/413150/library_600x900.jpg"
        );
    }
}
