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

pub(crate) fn builtin_cover(name: &str) -> Option<&'static str> {
    match normalize_game_name(name).as_str() {
        "league of legends" => Some("https://ddragon.leagueoflegends.com/cdn/img/champion/loading/Ahri_0.jpg"),
        "valorant" => Some("https://media.valorant-api.com/agents/add6443a-41bd-e414-f6ad-e58d267f4e95/fullportrait.png"),
        "legends of runeterra" => Some("https://ddragon.leagueoflegends.com/cdn/14.1.1/img/profileicon/588.png"),
        "fortnite" => Some("https://cdn2.unrealengine.com/fnbr-keyart-1920x1080-6f1b8f0c0f5d.jpg"),
        "minecraft" => Some("https://www.minecraft.net/content/dam/games/minecraft/key-art/ge-minecraft-keyart.jpg"),
        "roblox" => Some("https://images.rbxcdn.com/3d5b2f2a4b6f4f1f5c1e0b2c9d8a7f6e.jpg"),
        "world of warcraft" => Some("https://bnetcmsus-a.akamaihd.net/cms/blog_header/2g/2G4VHH4Q7M0B1600000000000.jpg"),
        "overwatch 2" => Some("https://bnetcmsus-a.akamaihd.net/cms/blog_header/2g/2G4VHH4Q7M0B1600000000000.jpg"),
        _ => None,
    }
}

pub(crate) fn normalize_game_name(name: &str) -> String {
    let cleaned: String = name.to_lowercase().chars()
        .map(|c| if c.is_alphanumeric() || c.is_whitespace() { c } else { ' ' })
        .collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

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
fn parse_epic_manifest(json: &str) -> Option<(String, String, String)> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    if value.get("bIsIncompleteInstall").and_then(|v| v.as_bool()).unwrap_or(false) { return None; }
    let name = value.get("DisplayName")?.as_str()?.trim();
    let install = value.get("InstallLocation")?.as_str()?.trim();
    let exe = value.get("LaunchExecutable")?.as_str()?.trim();
    if name.is_empty() || install.is_empty() || exe.is_empty() { return None; }
    Some((name.to_string(), normalize_win_path(install), exe.to_string()))
}

fn normalize_win_path(path: &str) -> String {
    path.replace('/', "\\").replace("\\\\", "\\")
        .trim_end_matches('\\').to_ascii_lowercase()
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

    pub(super) fn allowed_music_source(aumid: &str) -> bool {
        let id = aumid.trim().to_lowercase();
        if id.is_empty() { return false; }
        const ALLOWED: &[&str] = &[
            "youtube_music_desktop_app", "ytmdesktop", "th-ch.youtube-music", "youtube-music",
            "spotify", "applemusic", "appleinc.applemusicwin", "itunes",
            "tidal", "deezer", "foobar2000", "aimp", "musicbee", "soundcloud",
        ];
        ALLOWED.iter().any(|needle| id.contains(needle))
    }

    /// Run WinRT on a dedicated MTA thread. The Tauri main thread is STA and
    /// SMTC calls there can fail with RPC_E_CHANGED_MODE.
    pub fn detect_music() -> Option<LocalActivity> {
        match std::thread::Builder::new().name("smtc-music".into()).spawn(detect_music_inner) {
            Ok(handle) => match handle.join() {
                Ok(value) => value,
                Err(_) => { eprintln!("[activity:music] SMTC worker panicked"); None }
            },
            Err(err) => { eprintln!("[activity:music] worker spawn failed: {err}"); None }
        }
    }

    /// Pick the first actively playing SMTC session, not just the current one.
    fn detect_music_inner() -> Option<LocalActivity> {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        use std::future::IntoFuture;
        use windows::Media::Control::{
            GlobalSystemMediaTransportControlsSessionManager as Manager,
            GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
        };
        use windows::Media::MediaPlaybackType;
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };

        let manager = match Manager::RequestAsync().and_then(|op| tauri::async_runtime::block_on(op.into_future())) {
            Ok(manager) => manager,
            Err(err) => { eprintln!("[activity:music] manager failed: {err:?}"); return None; }
        };
        let sessions = match manager.GetSessions() {
            Ok(sessions) => sessions,
            Err(err) => { eprintln!("[activity:music] GetSessions failed: {err:?}"); return None; }
        };
        let session = sessions.into_iter().find(|session| {
            let aumid = session.SourceAppUserModelId().map(|v| v.to_string()).unwrap_or_default();
            let playing = session
                .GetPlaybackInfo()
                .ok()
                .and_then(|info| info.PlaybackStatus().ok())
                .map(|status| status == PlaybackStatus::Playing)
                .unwrap_or(false);
            if playing && !allowed_music_source(&aumid) {
                eprintln!("[activity:music] ignoring non-whitelisted source: {aumid}");
            }
            playing && allowed_music_source(&aumid)
        });
        let Some(session) = session else {
            eprintln!("[activity:music] no allowed playing SMTC session");
            return None;
        };

        let props = match session.TryGetMediaPropertiesAsync().and_then(|op| tauri::async_runtime::block_on(op.into_future())) {
            Ok(props) => props,
            Err(err) => { eprintln!("[activity:music] media properties failed: {err:?}"); return None; }
        };
        if let Ok(kind) = props.PlaybackType() {
            if kind.Value().ok() == Some(MediaPlaybackType::Video) {
                eprintln!("[activity:music] ignoring video playback");
                return None;
            }
        }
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

    fn process_paths() -> Vec<(String, String)> {
        use sysinfo::{ProcessRefreshKind, RefreshKind, System};
        let mut system = System::new_with_specifics(RefreshKind::new().with_processes(ProcessRefreshKind::new()));
        system.refresh_processes(sysinfo::ProcessesToUpdate::All);
        system.processes().values().filter_map(|p| {
            let path = p.exe()?.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
            let path = path.strip_prefix("\\\\?\\").unwrap_or(&path).to_string();
            Some((p.name().to_string_lossy().to_ascii_lowercase(), path))
        }).collect()
    }

    fn epic_games() -> Vec<(String, String, String)> {
        static CACHE: Lazy<Mutex<Option<(Instant, Vec<(String, String, String)>)>>> = Lazy::new(|| Mutex::new(None));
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
    fn reg_value(key: &str, value: &str) -> Option<String> {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = std::process::Command::new("reg").args(["query", key, "/v", value]).creation_flags(CREATE_NO_WINDOW).output().ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        let line = text.lines().find(|l| l.contains(value))?;
        if let Some(pos) = line.find("REG_SZ") {
            return Some(line[pos + 6..].trim().trim_matches('"').to_string());
        }
        line.split_whitespace().last().map(str::to_string)
    }
    pub(super) fn parse_running_appid(raw: &str) -> u32 {
        let value = raw.trim();
        if let Some(hex) = value.strip_prefix("0x").or_else(|| value.strip_prefix("0X")) {
            u32::from_str_radix(hex, 16).unwrap_or(0)
        } else {
            value.parse().unwrap_or(0)
        }
    }
    pub(super) fn parse_vdf_paths(text: &str) -> Vec<String> {
        let mut paths = Vec::new();
        for line in text.lines() {
            if !line.to_ascii_lowercase().contains("\"path\"") { continue; }
            if let Some(path) = line.split('"').filter(|s| !s.trim().is_empty()).last() {
                paths.push(path.replace("\\\\", "\\").trim_end_matches('\\').to_string());
            }
        }
        paths
    }
    fn acf_value(text: &str, key: &str) -> Option<String> {
        let marker = format!("\"{key}\"");
        let rest = &text[text.find(&marker)? + marker.len()..];
        let start = rest.find('"')? + 1;
        let end = rest[start..].find('"')? + start;
        Some(rest[start..end].to_string())
    }
    pub(super) fn steam_games() -> Vec<(u32, String, String, String)> {
        static CACHE: Lazy<Mutex<Option<(Instant, Vec<(u32, String, String, String)>)>>> = Lazy::new(|| Mutex::new(None));
        if let Some((at, list)) = CACHE.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            if at.elapsed() < Duration::from_secs(300) { return list.clone(); }
        }
        let root = reg_value("HKCU\\Software\\Valve\\Steam", "SteamPath").unwrap_or_else(|| "C:\\Program Files (x86)\\Steam".into());
        let root = super::normalize_win_path(&root);
        let mut libs = vec![root.clone()];
        if let Ok(text) = std::fs::read_to_string(std::path::Path::new(&root).join("steamapps/libraryfolders.vdf")) {
            libs.extend(parse_vdf_paths(&text).into_iter().map(|p| super::normalize_win_path(&p)));
        }
        libs.sort(); libs.dedup();
        let mut games = Vec::new();
        for lib in libs {
            let Ok(entries) = std::fs::read_dir(std::path::Path::new(&lib).join("steamapps")) else { continue };
            for entry in entries.flatten() {
                let file = entry.file_name().to_string_lossy().to_string();
                if !file.starts_with("appmanifest_") || !file.ends_with(".acf") { continue; }
                let Ok(text) = std::fs::read_to_string(entry.path()) else { continue };
                let Some(appid) = acf_value(&text, "appid").and_then(|v| v.parse().ok()) else { continue };
                let Some(display) = acf_value(&text, "name") else { continue };
                let Some(dir) = acf_value(&text, "installdir") else { continue };
                if display.eq_ignore_ascii_case("Steamworks Common Redistributables") { continue; }
                games.push((appid, display, dir.clone(), format!("{}\\common\\{}", lib, dir).to_ascii_lowercase()));
            }
        }
        *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), games.clone()));
        games
    }
    pub fn detect_game() -> Option<LocalActivity> {
        let running: HashSet<String> = running_processes().into_iter().collect();
        if running.is_empty() {
            return None;
        }

        let now = super::now_unix();
        let mut first_seen = FIRST_SEEN.lock().unwrap_or_else(|e| e.into_inner());
        first_seen.retain(|exe, _| running.contains(exe));

        let games = steam_games();
        let running_appid = reg_value("HKCU\\Software\\Valve\\Steam", "RunningAppID")
            .map(|v| parse_running_appid(&v)).unwrap_or(0);
        if running_appid > 0 {
            if let Some((appid, name, _dir, _path)) = games.iter().find(|g| g.0 == running_appid) {
                return Some(LocalActivity {
                    kind: "playing".into(), name: name.clone(), detail: None,
                    image_url: Some(super::steam_header_url(*appid)),
                    started_at: Some(now),
                });
            }
        }
        let procs = process_paths();
        for (_appid, name, _dir, install_path) in &games {
            for (proc_name, path) in &procs {
                if super::NOT_GAMES.contains(&proc_name.as_str()) { continue; }
                if path.starts_with(&(install_path.clone() + "\\")) {
                    return Some(LocalActivity {
                        kind: "playing".into(), name: name.clone(), detail: None,
                        image_url: Some(super::steam_header_url(*_appid)),
                        started_at: Some(now),
                    });
                }
            }
        }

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
        for (name, install, _launch) in epic_games() {
            for (proc_name, path) in process_paths() {
                if super::NOT_GAMES.contains(&proc_name.as_str()) { continue; }
                if path.starts_with(&(install.clone() + "\\")) {
                    let key = format!("epic:{path}");
                    let started_at = *first_seen.entry(key).or_insert(now);
                    return Some(LocalActivity {
                        kind: "playing".to_string(), name,
                        detail: Some("Epic Games".to_string()), image_url: None,
                        started_at: Some(started_at),
                    });
                }
            }
        }
        None
    }

    /// Steam Store public search / known AppID cover art. Cached for 10 minutes; any failure is None.
    pub async fn game_art(name: &str, steam_app_id: Option<u32>) -> Option<String> {
        if let Some(url) = super::builtin_cover(name) { return Some(url.to_string()); }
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
                    let wanted = super::normalize_game_name(term);
                    if let Some(items) = body.get("items").and_then(|v| v.as_array()) {
                        for item in items {
                            let candidate = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                            if super::normalize_game_name(candidate) == wanted {
                                found = item.get("id").and_then(|v| v.as_u64())
                                    .map(|id| super::steam_header_url(id as u32));
                                if found.is_some() { break; }
                            }
                        }
                    }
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
    #[ignore]
    fn live_detect_music_check() {
        let value = windows_sources::detect_music();
        println!("LIVE_MUSIC {:?}", value);
        assert!(value.is_some(), "SMTC returned None");
    }

    #[test]
    fn strict_music_source_whitelist() {
        for id in [
            "com.squirrel.youtube_music_desktop_app.youtube-music-desktop-app",
            "Spotify.exe",
            "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify",
            "AppleInc.AppleMusicWin_nzyj5cx40ttqa!App",
        ] { assert!(windows_sources::allowed_music_source(id), "{id}"); }
        for id in [
            "308046B0AF4A39CB", "Chrome", "MSEdge", "Zen", "OperaGX", "VLC", "", "random-unknown",
        ] { assert!(!windows_sources::allowed_music_source(id), "{id}"); }
    }

    #[test]
    fn parses_steam_vdf_and_running_appid() {
        let vdf = r#""libraryfolders"
{
  "0"
  {
    "path" "C:\\Program Files (x86)\\Steam"
  }
  "1"
  {
    "path" "D:\\SteamLibrary"
  }
}"#;
        let paths = windows_sources::parse_vdf_paths(vdf);
        assert!(paths.iter().any(|p| p.eq_ignore_ascii_case("D:\\SteamLibrary")));
        assert_eq!(windows_sources::parse_running_appid("413150"), 413150);
    }

    #[test]
    #[ignore]
    fn live_detect_game_check() {
        let value = windows_sources::detect_game();
        println!("LIVE_GAME {:?}", value);
    }

    #[test]
    #[ignore]
    fn live_steam_games_check() {
        let games = windows_sources::steam_games();
        println!("STEAM_COUNT {}", games.len());
        for (id, name, dir, path) in &games {
            println!("STEAM {id} | {name} | {dir} | {path}");
        }
        assert!(games.iter().any(|(_, n, _, _)| n == "How to Fish"));
        assert!(games.iter().any(|(_, n, _, _)| n == "Stardew Valley"));
    }

    #[test]
    fn steam_exact_match_rejects_spin_off() {
        assert_ne!(
            normalize_game_name("League of Legends"),
            normalize_game_name("CONVERGENCE: A League of Legends Story")
        );
        assert_eq!(normalize_game_name("VALORANT™"), "valorant");
    }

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
            Some(("Fortnite".into(), "c:\\games\\fortnite".into(), "FortniteGame\\Binaries\\Win64\\FortniteClient-Win64-Shipping.exe".into()))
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
