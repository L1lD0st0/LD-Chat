//! Persistent game/music activity history and profile showcase data.
//!
//! Tables are created lazily; no schema migration is required for existing
//! installs. Only aggregate metadata is stored (no message content).

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::db::Database;
use crate::error::VeilResult;
use crate::state::AppState;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameStat {
    pub name: String,
    pub total_minutes: i64,
    pub last_played_at: i64,
    pub cover_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackStat {
    pub title: String,
    pub artist: String,
    pub art_url: Option<String>,
    pub played_at: i64,
    pub play_count: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivitySummary {
    pub recent_games: Vec<GameStat>,
    pub top_games: Vec<GameStat>,
    pub recent_tracks: Vec<TrackStat>,
    pub top_tracks: Vec<TrackStat>,
}

fn ensure_tables(db: &Database) -> VeilResult<()> {
    db.execute(
        "CREATE TABLE IF NOT EXISTS activity_games (
            game_key TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            total_seconds INTEGER NOT NULL DEFAULT 0,
            last_played_at INTEGER NOT NULL DEFAULT 0,
            cover_url TEXT
        )",
        [],
    )?;
    db.execute(
        "CREATE TABLE IF NOT EXISTS activity_tracks (
            track_key TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            artist TEXT NOT NULL,
            art_url TEXT,
            played_at INTEGER NOT NULL DEFAULT 0,
            play_count INTEGER NOT NULL DEFAULT 1
        )",
        [],
    )?;
    // Migrate databases created before play_count existed.
    let has_play_count = db.query_map("PRAGMA table_info(activity_tracks)", [], |row| row.get::<_, String>(1))
        .map(|rows| rows.iter().any(|name| name == "play_count"))
        .unwrap_or(false);
    if !has_play_count {
        db.execute("ALTER TABLE activity_tracks ADD COLUMN play_count INTEGER NOT NULL DEFAULT 1", [])?;
    }
    Ok(())
}

fn game_key(name: &str, app_id: Option<&str>) -> String {
    app_id
        .filter(|v| !v.trim().is_empty())
        .map(|v| format!("app:{}", v.trim()))
        .unwrap_or_else(|| format!("name:{}", name.trim().to_lowercase()))
}

fn vertical_cover(url: Option<String>) -> Option<String> {
    let value = url?;
    let rest = value.split("/apps/").nth(1)?;
    let app_id: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if app_id.is_empty() || value.contains("library_600x900") {
        return Some(value);
    }
    Some(format!("https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{app_id}/library_600x900.jpg"))
}

fn track_key(title: &str, artist: &str) -> String {
    format!(
        "{}|{}",
        title.trim().to_lowercase(),
        artist.trim().to_lowercase()
    )
}

#[tauri::command]
pub async fn record_game_activity(
    name: String,
    seconds: u64,
    cover_url: Option<String>,
    app_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    // Ignore accidental sub-minute launches entirely.
    if seconds < 60 || name.trim().is_empty() {
        return Ok(());
    }
    let db = state.db.read().await;
    ensure_tables(&db).map_err(|e| e.to_string())?;
    db.execute(
        "INSERT INTO activity_games (game_key, name, total_seconds, last_played_at, cover_url)
         VALUES (?1, ?2, ?3, unixepoch(), ?4)
         ON CONFLICT(game_key) DO UPDATE SET
           name = excluded.name,
           total_seconds = activity_games.total_seconds + excluded.total_seconds,
           last_played_at = unixepoch(),
           cover_url = COALESCE(excluded.cover_url, activity_games.cover_url)",
        rusqlite::params![
            game_key(&name, app_id.as_deref()),
            name.trim(),
            seconds as i64,
            vertical_cover(cover_url)
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn record_track_activity(
    title: String,
    artist: String,
    art_url: Option<String>,
    seconds: u64,
    state: State<'_, AppState>,
) -> Result<(), String> {
    // Only count a track once it has actually been listened to for 15+ s.
    if seconds < 15 || title.trim().is_empty() {
        return Ok(());
    }
    let artist = artist.trim().trim_end_matches(" - Topic").trim_end_matches(" - topic").trim().to_string();
    let db = state.db.read().await;
    ensure_tables(&db).map_err(|e| e.to_string())?;
    db.execute(
        "INSERT INTO activity_tracks (track_key, title, artist, art_url, played_at, play_count)
         VALUES (?1, ?2, ?3, ?4, unixepoch(), 1)
         ON CONFLICT(track_key) DO UPDATE SET
           art_url = COALESCE(excluded.art_url, activity_tracks.art_url),
           play_count = activity_tracks.play_count +
             (CASE WHEN activity_tracks.played_at < unixepoch() - 60 THEN 1 ELSE 0 END),
           played_at = unixepoch()",
        rusqlite::params![
            track_key(&title, &artist),
            title.trim(),
            artist.trim(),
            art_url
        ],
    )
    .map_err(|e| e.to_string())?;
    // Keep only the 20 newest unique tracks; the profile shows the latest 3.
    db.execute(
        "DELETE FROM activity_tracks WHERE track_key NOT IN (
           SELECT track_key FROM activity_tracks ORDER BY played_at DESC LIMIT 20
         )",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn game_rows(db: &Database, order: &str) -> VeilResult<Vec<GameStat>> {
    ensure_tables(db)?;
    db.query_map(
        &format!(
            "SELECT name, total_seconds, last_played_at, cover_url
             FROM activity_games ORDER BY {order} LIMIT 3"
        ),
        [],
        |row| {
            let name: String = row.get(0)?;
            let stored: Option<String> = row.get(3)?;
            let official = super::activity::builtin_cover(&name).map(str::to_string);
            Ok(GameStat {
                name,
                total_minutes: row.get::<_, i64>(1)? / 60,
                last_played_at: row.get(2)?,
                cover_url: official.or_else(|| vertical_cover(stored)),
            })
        },
    )
}

fn track_rows(db: &Database, order: &str, limit: i64) -> Vec<TrackStat> {
    db.query_map(
        &format!("SELECT title, artist, art_url, played_at, COALESCE(play_count, 1) FROM activity_tracks ORDER BY {order} LIMIT {limit}"),
        [],
        |row| Ok(TrackStat {
            title: row.get(0)?,
            artist: row.get(1)?,
            art_url: row.get(2)?,
            played_at: row.get(3)?,
            play_count: row.get::<_, Option<i64>>(4)?.unwrap_or(1),
        }),
    ).unwrap_or_default()
}

pub(crate) fn summary_snapshot(db: &Database) -> ActivitySummary {
    let recent_games = game_rows(db, "last_played_at DESC").unwrap_or_default();
    let top_games = game_rows(db, "total_seconds DESC").unwrap_or_default();
    let _ = ensure_tables(db);
    let recent_tracks = track_rows(db, "played_at DESC", 5);
    let top_tracks = track_rows(db, "play_count DESC, played_at DESC", 5);
    ActivitySummary { recent_games, top_games, recent_tracks, top_tracks }
}

#[tauri::command]
pub async fn get_activity_summary(
    user_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<ActivitySummary, String> {
    let _ = user_id;
    let db = state.db.read().await;
    Ok(summary_snapshot(&db))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn test_db() -> (Database, PathBuf) {
        let mut path = std::env::temp_dir();
        path.push(format!("ldchat-activity-{}.db", uuid::Uuid::new_v4()));
        (Database::open(&path).unwrap(), path)
    }

    #[test]
    fn game_rows_are_ordered_and_capped() {
        let (db, path) = test_db();
        ensure_tables(&db).unwrap();
        for (name, seconds) in [("A", 3600), ("B", 7200), ("C", 1800), ("D", 300)] {
            db.execute(
                "INSERT INTO activity_games (game_key,name,total_seconds,last_played_at) VALUES (?1,?2,?3,?4)",
                rusqlite::params![name, name, seconds, seconds],
            ).unwrap();
        }
        let top = game_rows(&db, "total_seconds DESC").unwrap();
        assert_eq!(top.len(), 3);
        assert_eq!(top[0].name, "B");
        assert_eq!(top[1].name, "A");
        let recent = game_rows(&db, "last_played_at DESC").unwrap();
        assert_eq!(recent[0].name, "B");
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn track_rows_dedupe_and_keep_recent_order() {
        let (db, path) = test_db();
        ensure_tables(&db).unwrap();
        for (title, artist, at) in [("A", "X", 100), ("B", "Y", 200), ("A", "X", 300)] {
            db.execute(
                "INSERT INTO activity_tracks (track_key,title,artist,played_at) VALUES (?1,?2,?3,?4)
                 ON CONFLICT(track_key) DO UPDATE SET played_at=excluded.played_at",
                rusqlite::params![track_key(title, artist), title, artist, at],
            ).unwrap();
        }
        let count: i64 = db.query_row("SELECT COUNT(*) FROM activity_tracks", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 2);
        let newest: String = db.query_row("SELECT title FROM activity_tracks ORDER BY played_at DESC LIMIT 1", [], |r| r.get(0)).unwrap();
        assert_eq!(newest, "A");
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn migrates_old_track_table_without_play_count() {
        let (db, path) = test_db();
        db.execute("CREATE TABLE activity_tracks (track_key TEXT PRIMARY KEY,title TEXT NOT NULL,artist TEXT NOT NULL,art_url TEXT,played_at INTEGER NOT NULL DEFAULT 0)", []).unwrap();
        ensure_tables(&db).unwrap();
        let cols = db.query_map("PRAGMA table_info(activity_tracks)", [], |r| r.get::<_, String>(1)).unwrap();
        assert!(cols.iter().any(|c| c == "play_count"));
        drop(db); let _ = std::fs::remove_file(path);
    }

    #[test]
    fn polling_does_not_inflate_play_count() {
        let (db, path) = test_db();
        ensure_tables(&db).unwrap();
        let sql = "INSERT INTO activity_tracks (track_key,title,artist,played_at,play_count) VALUES (?1,?2,?3,unixepoch(),1)
            ON CONFLICT(track_key) DO UPDATE SET play_count=activity_tracks.play_count+(CASE WHEN activity_tracks.played_at < unixepoch()-60 THEN 1 ELSE 0 END), played_at=unixepoch()";
        for _ in 0..3 { db.execute(sql, rusqlite::params!["a|b","A","B"]).unwrap(); }
        let count: i64 = db.query_row("SELECT play_count FROM activity_tracks WHERE track_key='a|b'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1);
        db.execute("UPDATE activity_tracks SET played_at=unixepoch()-120 WHERE track_key='a|b'", []).unwrap();
        db.execute(sql, rusqlite::params!["a|b","A","B"]).unwrap();
        let count: i64 = db.query_row("SELECT play_count FROM activity_tracks WHERE track_key='a|b'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 2);
        drop(db); let _ = std::fs::remove_file(path);
    }

    #[test]
    fn top_tracks_order_by_play_count() {
        let (db, path) = test_db();
        ensure_tables(&db).unwrap();
        for (key, title, count) in [("a","A",2),("b","B",9),("c","C",5)] {
            db.execute("INSERT INTO activity_tracks (track_key,title,artist,art_url,played_at,play_count) VALUES (?1,?2,'X',NULL,unixepoch(),?3)", rusqlite::params![key,title,count]).unwrap();
        }
        let summary = summary_snapshot(&db);
        assert_eq!(summary.top_tracks[0].title, "B");
        assert_eq!(summary.top_tracks[1].title, "C");
        assert_eq!(summary.top_tracks[0].play_count, 9);
        drop(db); let _ = std::fs::remove_file(path);
    }

    #[test]
    #[ignore]
    fn live_summary_old_db_check() {
        let src = std::path::Path::new(&std::env::var("APPDATA").unwrap()).join("com.ldchat.desktop/ldchat.db");
        let copy = std::env::temp_dir().join("ldchat-live-crash-copy.db");
        let _ = std::fs::copy(&src, &copy);
        let db = Database::open(&copy).unwrap();
        let summary = summary_snapshot(&db);
        println!("LIVE_SUMMARY games={} tracks={}", summary.recent_games.len(), summary.recent_tracks.len());
        drop(db); let _ = std::fs::remove_file(copy);
    }

    #[test]
    fn summary_handles_turkish_names_and_null_play_count() {
        let (db, path) = test_db();
        db.execute("CREATE TABLE activity_games (game_key TEXT PRIMARY KEY,name TEXT NOT NULL,total_seconds INTEGER NOT NULL DEFAULT 0,last_played_at INTEGER NOT NULL DEFAULT 0,cover_url TEXT)", []).unwrap();
        db.execute("CREATE TABLE activity_tracks (track_key TEXT PRIMARY KEY,title TEXT NOT NULL,artist TEXT NOT NULL,art_url TEXT,played_at INTEGER NOT NULL DEFAULT 0,play_count INTEGER)", []).unwrap();
        db.execute("INSERT INTO activity_games (game_key,name,total_seconds,last_played_at,cover_url) VALUES ('g','Çığlık Oyunu',125,unixepoch(),NULL)", []).unwrap();
        db.execute("INSERT INTO activity_tracks (track_key,title,artist,art_url,played_at,play_count) VALUES ('t','Şımarık','Tarkan',NULL,unixepoch(),NULL)", []).unwrap();
        let summary = summary_snapshot(&db);
        assert_eq!(summary.recent_games[0].name, "Çığlık Oyunu");
        assert_eq!(summary.recent_games[0].total_minutes, 2);
        assert_eq!(summary.recent_tracks[0].title, "Şımarık");
        assert_eq!(summary.recent_tracks[0].play_count, 1);
        drop(db); let _ = std::fs::remove_file(path);
    }

    #[test]
    fn track_keys_are_case_insensitive() {
        assert_eq!(track_key(" Song ", " Artist "), "song|artist");
    }
}
