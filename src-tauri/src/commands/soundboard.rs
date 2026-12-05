//! Soundboard usage stats — persisted in the local SQLite database.

use serde::Serialize;
use tauri::State;

use crate::error::VeilResult;
use crate::state::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundStat {
    pub id: String,
    pub play_count: u32,
    pub favorite: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundFavorite {
    pub id: String,
    pub name: String,
    pub url: String,
}

fn ensure_table(db: &crate::db::Database) -> VeilResult<()> {
    db.execute(
        "CREATE TABLE IF NOT EXISTS soundboard_stats (
            id         TEXT PRIMARY KEY,
            play_count INTEGER NOT NULL DEFAULT 0,
            favorite   INTEGER NOT NULL DEFAULT 0
        )",
        [],
    )?;
    db.execute(
        "CREATE TABLE IF NOT EXISTS soundboard_favorites (
            id   TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            url  TEXT NOT NULL
        )",
        [],
    )?;
    Ok(())
}

#[tauri::command]
pub async fn soundboard_stats(state: State<'_, AppState>) -> Result<Vec<SoundStat>, crate::error::VeilError> {
    let db = state.db.read().await;
    ensure_table(&db)?;
    let rows = db.query_map(
        "SELECT id, play_count, favorite FROM soundboard_stats",
        [],
        |row| {
            Ok(SoundStat {
                id: row.get(0)?,
                play_count: row.get::<_, i64>(1)?.max(0) as u32,
                favorite: row.get::<_, i64>(2)? != 0,
            })
        },
    )?;
    Ok(rows)
}

#[tauri::command]
pub async fn soundboard_register_play(
    id: String,
    state: State<'_, AppState>,
) -> Result<u32, crate::error::VeilError> {
    let db = state.db.read().await;
    ensure_table(&db)?;
    db.execute(
        "INSERT INTO soundboard_stats (id, play_count, favorite) VALUES (?1, 1, 0)
         ON CONFLICT(id) DO UPDATE SET play_count = soundboard_stats.play_count + 1",
        rusqlite::params![id],
    )?;
    let count: i64 = db.query_row(
        "SELECT play_count FROM soundboard_stats WHERE id = ?1",
        rusqlite::params![id],
        |row| row.get(0),
    )?;
    Ok(count.max(0) as u32)
}

#[tauri::command]
pub async fn soundboard_favorites(
    state: State<'_, AppState>,
) -> Result<Vec<SoundFavorite>, crate::error::VeilError> {
    let db = state.db.read().await;
    ensure_table(&db)?;
    let rows = db.query_map(
        "SELECT id, name, url FROM soundboard_favorites ORDER BY rowid DESC",
        [],
        |row| {
            Ok(SoundFavorite {
                id: row.get(0)?,
                name: row.get(1)?,
                url: row.get(2)?,
            })
        },
    )?;
    Ok(rows)
}

#[tauri::command]
pub async fn soundboard_toggle_favorite(
    id: String,
    name: Option<String>,
    url: Option<String>,
    state: State<'_, AppState>,
) -> Result<bool, crate::error::VeilError> {
    let db = state.db.read().await;
    ensure_table(&db)?;
    let exists: i64 = db.query_row(
        "SELECT COUNT(*) FROM soundboard_favorites WHERE id = ?1",
        rusqlite::params![id],
        |row| row.get(0),
    )?;
    let favorite = if exists > 0 {
        db.execute("DELETE FROM soundboard_favorites WHERE id = ?1", rusqlite::params![id])?;
        false
    } else {
        if let (Some(name), Some(url)) = (name, url) {
            db.execute(
                "INSERT OR REPLACE INTO soundboard_favorites (id, name, url) VALUES (?1, ?2, ?3)",
                rusqlite::params![id, name, url],
            )?;
        }
        true
    };
    db.execute(
        "INSERT INTO soundboard_stats (id, play_count, favorite) VALUES (?1, 0, ?2)
         ON CONFLICT(id) DO UPDATE SET favorite = ?2",
        rusqlite::params![id, favorite as i32],
    )?;
    Ok(favorite)
}
