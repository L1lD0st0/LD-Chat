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

fn ensure_table(db: &crate::db::Database) -> VeilResult<()> {
    db.execute(
        "CREATE TABLE IF NOT EXISTS soundboard_stats (
            id         TEXT PRIMARY KEY,
            play_count INTEGER NOT NULL DEFAULT 0,
            favorite   INTEGER NOT NULL DEFAULT 0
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
pub async fn soundboard_toggle_favorite(
    id: String,
    state: State<'_, AppState>,
) -> Result<bool, crate::error::VeilError> {
    let db = state.db.read().await;
    ensure_table(&db)?;
    db.execute(
        "INSERT INTO soundboard_stats (id, play_count, favorite) VALUES (?1, 0, 1)
         ON CONFLICT(id) DO UPDATE SET favorite = 1 - soundboard_stats.favorite",
        rusqlite::params![id],
    )?;
    let favorite: i64 = db.query_row(
        "SELECT favorite FROM soundboard_stats WHERE id = ?1",
        rusqlite::params![id],
        |row| row.get(0),
    )?;
    Ok(favorite != 0)
}
