//! Watch Together media resolver (yt-dlp bridge).

use std::collections::HashMap;
use std::process::Command;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use serde::Serialize;
use serde_json::Value;

use crate::error::{VeilError, VeilResult};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchMedia {
    pub stream_url: String,
    pub title: String,
    pub is_live: bool,
    pub duration: Option<f64>,
    pub webpage_url: String,
}

struct CacheEntry {
    at: Instant,
    value: WatchMedia,
}

static CACHE: Lazy<Mutex<HashMap<String, CacheEntry>>> = Lazy::new(|| Mutex::new(HashMap::new()));
static INFLIGHT: Lazy<Mutex<std::collections::HashSet<String>>> = Lazy::new(|| Mutex::new(std::collections::HashSet::new()));
const TTL: Duration = Duration::from_secs(15 * 60);

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn ytdlp_command(bin: &str) -> Command {
    let mut cmd = Command::new(bin);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn find_ytdlp() -> Option<String> {
    for candidate in ["yt-dlp", "yt-dlp.exe"] {
        if ytdlp_command(candidate).arg("--version").output().map(|o| o.status.success()).unwrap_or(false) {
            return Some(candidate.to_string());
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let bundled = format!("{}\\Programs\\Python\\Python312\\Scripts\\yt-dlp.exe", local);
        if std::path::Path::new(&bundled).exists() {
            return Some(bundled);
        }
    }
    None
}

fn resolve_sync(url: &str) -> VeilResult<WatchMedia> {
    // Accept direct media URLs without yt-dlp.
    if url.ends_with(".mp4") || url.ends_with(".webm") || url.ends_with(".m3u8") || url.ends_with(".ogg") {
        return Ok(WatchMedia {
            stream_url: url.to_string(),
            title: url.rsplit('/').next().unwrap_or("Video").to_string(),
            is_live: url.ends_with(".m3u8"),
            duration: None,
            webpage_url: url.to_string(),
        });
    }

    let bin = find_ytdlp().ok_or_else(|| {
        VeilError::NotConfigured(
            "yt-dlp bulunamadı. Birlikte İzle için yt-dlp kurun veya doğrudan .mp4/.m3u8 bağlantısı kullanın.".into(),
        )
    })?;

    let output = ytdlp_command(&bin)
        .args([
            "--no-warnings",
            "--no-playlist",
            "-j",
            "-f",
            "b[height<=1080]/b/best",
            url,
        ])
        .output()
        .map_err(|e| VeilError::Network(format!("yt-dlp çalıştırılamadı: {e}")))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(VeilError::Network(format!(
            "Video çözümlenemedi: {}",
            err.lines().last().unwrap_or("bilinmeyen hata").chars().take(180).collect::<String>()
        )));
    }

    let json: Value = serde_json::from_slice(&output.stdout)
        .map_err(|_| VeilError::SerializationError)?;
    let stream_url = json
        .get("url")
        .and_then(|v| v.as_str())
        .or_else(|| {
            json.get("requested_formats")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.iter().find_map(|f| f.get("url").and_then(|u| u.as_str())))
        })
        .or_else(|| json.get("manifest_url").and_then(|v| v.as_str()))
        .ok_or_else(|| VeilError::Network("Video akışı bulunamadı.".into()))?
        .to_string();
    let title = json
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Birlikte İzle")
        .to_string();
    let is_live = json.get("is_live").and_then(|v| v.as_bool()).unwrap_or(false);
    let duration = json.get("duration").and_then(|v| v.as_f64());

    Ok(WatchMedia {
        stream_url,
        title,
        is_live,
        duration,
        webpage_url: url.to_string(),
    })
}

#[tauri::command]
pub async fn resolve_watch_media(url: String) -> Result<WatchMedia, VeilError> {
    let trimmed = url.trim().to_string();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err(VeilError::InvalidInput("Geçerli bir https bağlantısı gir.".into()));
    }
    if let Ok(cache) = CACHE.lock() {
        if let Some(hit) = cache.get(&trimmed) {
            if hit.at.elapsed() < TTL {
                return Ok(hit.value.clone());
            }
        }
    }

    // Deduplicate concurrent resolves for the same URL.
    let already_inflight = {
        let mut inflight = INFLIGHT.lock().unwrap();
        !inflight.insert(trimmed.clone())
    };
    if already_inflight {
        for _ in 0..100 {
            tokio::time::sleep(Duration::from_millis(200)).await;
            if let Ok(cache) = CACHE.lock() {
                if let Some(hit) = cache.get(&trimmed) {
                    if hit.at.elapsed() < TTL {
                        return Ok(hit.value.clone());
                    }
                }
            }
        }
    }
    let key = trimmed.clone();
    let resolved = tauri::async_runtime::spawn_blocking(move || resolve_sync(&key))
        .await
        .map_err(|_| VeilError::Network("Video çözümleme iptal edildi.".into()))??;

    if let Ok(mut inflight) = INFLIGHT.lock() {
        inflight.remove(&trimmed);
    }
    if let Ok(mut cache) = CACHE.lock() {
        if cache.len() > 100 {
            cache.clear();
        }
        cache.insert(trimmed, CacheEntry { at: Instant::now(), value: resolved.clone() });
    }
    Ok(resolved)
}
