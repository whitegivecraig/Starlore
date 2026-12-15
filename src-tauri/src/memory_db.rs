use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use tauri::Manager;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryMsgInput {
  pub msg_index: usize,
  pub msg_id: String,
  pub role: String,
  pub content: String,
  /// 战争迷雾：空 / None 表示全场公开
  #[serde(default)]
  pub visible_to: Option<Vec<String>>,
  /// solo 单线隔离：本条发言所属面具 id
  #[serde(default)]
  pub persona_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySearchHit {
  /// 消息为自然序号；摘要为负数占位（-1, -2 …），前端据 docType 区分用途
  pub msg_index: i64,
  pub msg_id: String,
  pub role: String,
  pub content: String,
  pub score: f64,
  /// 'message' | 'summary'（Schema v2 起区分；旧库迁移后统一为 message）
  pub doc_type: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySummaryInput {
  pub summary_id: String,
  pub content: String,
  /// 预留：摘要生成时间，当前仅用于前端排序决策，索引侧不单独落库
  #[allow(dead_code)]
  pub created_at: i64,
  /// 战争迷雾：往期幕志的知情角色白名单
  #[serde(default)]
  pub visible_to: Option<Vec<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryEmbeddingRow {
  pub msg_index: usize,
  pub msg_id: String,
  pub role: String,
  pub content: String,
  pub embedding: Vec<f32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryEmbeddingPut {
  pub msg_index: usize,
  pub embedding: Vec<f32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryStats {
  pub indexed_count: usize,
  pub embedded_count: usize,
  pub db_size_bytes: u64,
  pub summary_count: usize,
}

pub const DOC_TYPE_MESSAGE: &str = "message";
pub const DOC_TYPE_SUMMARY: &str = "summary";

/// 把可选白名单序列化成 JSON 文本入库；None 保持 NULL，语义即「全场公开」。
fn option_strings_json(v: &Option<Vec<String>>) -> Option<String> {
  v.as_ref().map(|l| serde_json::to_string(l).unwrap_or_else(|_| "[]".into()))
}

fn db_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  Ok(dir.join("memory.db"))
}

fn table_columns(conn: &Connection, table: &str) -> Result<Vec<String>, String> {
  let mut stmt = conn
    .prepare(&format!("PRAGMA table_info({table})"))
    .map_err(|e| e.to_string())?;
  let cols = stmt
    .query_map([], |row| row.get::<_, String>(1))
    .map_err(|e| e.to_string())?
    .flatten()
    .collect::<Vec<_>>();
  Ok(cols)
}

/// Schema v2 迁移：为 docs 与 FTS 增加 doc_type，使长期摘要也能被 CJK bigram 检索召回。
/// Schema v3：为 docs 原地 ALTER 追加 visibility_json / persona_id（战争迷雾与 solo 隔离）。
///
/// 旧库（v1）只在表缺少 doc_type 时走 ALTER / 重建 FTS，已有消息索引与向量缓存全部保留：
/// - `memory_docs` 用 ALTER TABLE 加列，默认值 'message'，行数据与 rowid 不变；
/// - v3 两列可空、无默认值，纯 ALTER 追加，不重建 FTS5、不丢旧数据；
/// - FTS5 虚拟表不支持 ALTER，改为「建新表 → 搬数据 → 删旧表 → 改名」，
///   搬运时把历史行标记为 message，因此旧索引等同于被原地保留。
fn migrate_schema(conn: &Connection) -> Result<(), String> {
  let doc_cols = table_columns(conn, "memory_docs")?;
  if !doc_cols.is_empty() && !doc_cols.iter().any(|c| c == "doc_type") {
    conn
      .execute(
        "ALTER TABLE memory_docs ADD COLUMN doc_type TEXT NOT NULL DEFAULT 'message'",
        [],
      )
      .map_err(|e| e.to_string())?;
  }

  // v3：缺列才 ALTER，重复执行幂等；两列均为可空 TEXT，旧行自动为 NULL（公开）。
  for (col, ddl) in [
    ("visibility_json", "ALTER TABLE memory_docs ADD COLUMN visibility_json TEXT"),
    ("persona_id", "ALTER TABLE memory_docs ADD COLUMN persona_id TEXT"),
  ] {
    if !doc_cols.iter().any(|c| c == col) { conn.execute(ddl, []).map_err(|e| e.to_string())?; }
  }

  let fts_cols = table_columns(conn, "memory_fts")?;
  if !fts_cols.is_empty() && !fts_cols.iter().any(|c| c == "doc_type") {
    conn
      .execute_batch(
        "
        BEGIN;
        CREATE VIRTUAL TABLE memory_fts_v2 USING fts5(
          session_id UNINDEXED,
          msg_index UNINDEXED,
          doc_type UNINDEXED,
          tokens,
          tokenize = 'unicode61'
        );
        INSERT INTO memory_fts_v2 (session_id, msg_index, doc_type, tokens)
          SELECT session_id, msg_index, 'message', tokens FROM memory_fts;
        DROP TABLE memory_fts;
        ALTER TABLE memory_fts_v2 RENAME TO memory_fts;
        COMMIT;
        ",
      )
      .map_err(|e| e.to_string())?;
  }
  Ok(())
}

fn open_db(app: &tauri::AppHandle) -> Result<(Connection, PathBuf), String> {
  let path = db_path(app)?;
  let conn = Connection::open(&path).map_err(|e| e.to_string())?;
  ensure_schema(&conn)?;
  Ok((conn, path))
}

fn ensure_schema(conn: &Connection) -> Result<(), String> {
  conn
    .execute_batch(
      "
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS memory_meta (
        session_id TEXT PRIMARY KEY,
        indexed_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS memory_docs (
        session_id TEXT NOT NULL,
        msg_index INTEGER NOT NULL,
        msg_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        embedding BLOB,
        doc_type TEXT NOT NULL DEFAULT 'message',
        visibility_json TEXT,
        persona_id TEXT,
        PRIMARY KEY (session_id, msg_index)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        session_id UNINDEXED,
        msg_index UNINDEXED,
        doc_type UNINDEXED,
        tokens,
        tokenize = 'unicode61'
      );
      ",
    )
    .map_err(|e| e.to_string())?;
  migrate_schema(conn)
}

fn cjk_bigram_tokens(text: &str) -> String {
  let mut out: Vec<String> = Vec::new();
  let mut ascii_buf = String::new();
  let mut cjk_buf: Vec<char> = Vec::new();

  let flush_ascii = |buf: &mut String, out: &mut Vec<String>| {
    if buf.len() >= 2 {
      out.push(buf.to_lowercase());
    }
    buf.clear();
  };
  let flush_cjk = |buf: &mut Vec<char>, out: &mut Vec<String>| {
    for i in 0..buf.len() {
      if i + 1 < buf.len() {
        let mut bi = String::with_capacity(8);
        bi.push(buf[i]);
        bi.push(buf[i + 1]);
        out.push(bi);
      } else if buf.len() == 1 {
        out.push(buf[i].to_string());
      }
    }
    buf.clear();
  };

  for ch in text.chars() {
    if ch.is_ascii_alphanumeric() {
      if !cjk_buf.is_empty() {
        flush_cjk(&mut cjk_buf, &mut out);
      }
      ascii_buf.push(ch);
    } else if ch.is_alphabetic() {
      if !ascii_buf.is_empty() {
        flush_ascii(&mut ascii_buf, &mut out);
      }
      cjk_buf.push(ch);
    } else {
      if !ascii_buf.is_empty() {
        flush_ascii(&mut ascii_buf, &mut out);
      }
      if !cjk_buf.is_empty() {
        flush_cjk(&mut cjk_buf, &mut out);
      }
    }
  }
  if !ascii_buf.is_empty() {
    flush_ascii(&mut ascii_buf, &mut out);
  }
  if !cjk_buf.is_empty() {
    flush_cjk(&mut cjk_buf, &mut out);
  }
  out.join(" ")
}

fn encode_f32_vec(v: &[f32]) -> Vec<u8> {
  let mut bytes = Vec::with_capacity(v.len() * 4);
  for &val in v {
    bytes.extend_from_slice(&val.to_le_bytes());
  }
  bytes
}

fn decode_f32_vec(bytes: &[u8]) -> Vec<f32> {
  bytes
    .as_chunks::<4>()
    .0
    .iter()
    .map(|c| f32::from_le_bytes(*c))
    .collect()
}

fn index_session_conn(
  conn: &mut Connection,
  session_id: &str,
  messages: &[MemoryMsgInput],
) -> Result<usize, String> {
  let prev_count: usize = conn
    .query_row(
      "SELECT indexed_count FROM memory_meta WHERE session_id = ?1",
      params![session_id],
      |row| row.get::<_, i64>(0),
    )
    .optional()
    .map_err(|e| e.to_string())?
    .map(|v| v.max(0) as usize)
    .unwrap_or(0);

  let tx = conn.transaction().map_err(|e| e.to_string())?;
  let min_idx = messages.iter().map(|m| m.msg_index).min().unwrap_or(0);
  let max_idx = messages.iter().map(|m| m.msg_index).max().unwrap_or(0);
  let is_delta_append = !messages.is_empty() && min_idx >= prev_count;
  let should_reset = messages.is_empty() || (!is_delta_append && messages.len() < prev_count);
  let start_idx = if should_reset {
    tx.execute(
      "DELETE FROM memory_docs WHERE session_id = ?1 AND doc_type = ?2",
      params![session_id, DOC_TYPE_MESSAGE],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
      "DELETE FROM memory_fts WHERE session_id = ?1 AND doc_type = ?2",
      params![session_id, DOC_TYPE_MESSAGE],
    )
    .map_err(|e| e.to_string())?;
    0usize
  } else {
    prev_count
  };

  {
    let mut insert_doc = tx
      .prepare(
        "INSERT OR REPLACE INTO memory_docs (session_id, msg_index, msg_id, role, content, doc_type, visibility_json, persona_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
      )
      .map_err(|e| e.to_string())?;
    let mut insert_fts = tx
      .prepare("INSERT INTO memory_fts (session_id, msg_index, doc_type, tokens) VALUES (?1, ?2, ?3, ?4)")
      .map_err(|e| e.to_string())?;

    for msg in messages {
      if msg.msg_index < start_idx {
        continue;
      }
      let tokens = cjk_bigram_tokens(&msg.content);
      let visibility = option_strings_json(&msg.visible_to);
      insert_doc
        .execute(params![
          session_id,
          msg.msg_index as i64,
          &msg.msg_id,
          &msg.role,
          &msg.content,
          DOC_TYPE_MESSAGE,
          visibility,
          &msg.persona_id
        ])
        .map_err(|e| e.to_string())?;
      if !tokens.is_empty() {
        insert_fts
          .execute(params![
            session_id,
            msg.msg_index as i64,
            DOC_TYPE_MESSAGE,
            &tokens
          ])
          .map_err(|e| e.to_string())?;
      }
    }
  }

  let next_count = if messages.is_empty() {
    0
  } else if is_delta_append {
    max_idx + 1
  } else {
    messages.len().max(max_idx + 1)
  };
  tx.execute(
    "INSERT OR REPLACE INTO memory_meta (session_id, indexed_count) VALUES (?1, ?2)",
    params![session_id, next_count as i64],
  )
  .map_err(|e| e.to_string())?;
  tx.commit().map_err(|e| e.to_string())?;
  Ok(next_count)
}

#[tauri::command]
pub async fn memory_index_session(
  app: tauri::AppHandle,
  session_id: String,
  messages: Vec<MemoryMsgInput>,
) -> Result<usize, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let (mut conn, _) = open_db(&app)?;
    index_session_conn(&mut conn, &session_id, &messages)
  })
  .await
  .map_err(|e| e.to_string())?
}

/// 摘要索引：用负数 msg_index 占位（消息永远 >= 0），与消息共用主键但互不冲突。
fn summary_msg_index(position: usize) -> i64 {
  -(position as i64) - 1
}

fn index_summaries_conn(
  conn: &mut Connection,
  session_id: &str,
  summaries: &[MemorySummaryInput],
) -> Result<usize, String> {
  let tx = conn.transaction().map_err(|e| e.to_string())?;
  tx.execute(
    "DELETE FROM memory_docs WHERE session_id = ?1 AND doc_type = ?2",
    params![session_id, DOC_TYPE_SUMMARY],
  )
  .map_err(|e| e.to_string())?;
  tx.execute(
    "DELETE FROM memory_fts WHERE session_id = ?1 AND doc_type = ?2",
    params![session_id, DOC_TYPE_SUMMARY],
  )
  .map_err(|e| e.to_string())?;

  {
    let mut insert_doc = tx
      .prepare(
        "INSERT OR REPLACE INTO memory_docs (session_id, msg_index, msg_id, role, content, doc_type, visibility_json, persona_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
      )
      .map_err(|e| e.to_string())?;
    let mut insert_fts = tx
      .prepare("INSERT INTO memory_fts (session_id, msg_index, doc_type, tokens) VALUES (?1, ?2, ?3, ?4)")
      .map_err(|e| e.to_string())?;

    for (position, summary) in summaries.iter().enumerate() {
      let content = summary.content.trim();
      if content.is_empty() {
        continue;
      }
      let idx = summary_msg_index(position);
      let tokens = cjk_bigram_tokens(content);
      let visibility = option_strings_json(&summary.visible_to);
      insert_doc
        .execute(params![
          session_id,
          idx,
          &summary.summary_id,
          DOC_TYPE_SUMMARY,
          content,
          DOC_TYPE_SUMMARY,
          visibility,
          Option::<String>::None
        ])
        .map_err(|e| e.to_string())?;
      if !tokens.is_empty() {
        insert_fts
          .execute(params![session_id, idx, DOC_TYPE_SUMMARY, &tokens])
          .map_err(|e| e.to_string())?;
      }
    }
  }
  tx.commit().map_err(|e| e.to_string())?;
  Ok(summaries.len())
}

#[tauri::command]
pub async fn memory_index_summaries(
  app: tauri::AppHandle,
  session_id: String,
  summaries: Vec<MemorySummaryInput>,
) -> Result<usize, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let (mut conn, _) = open_db(&app)?;
    index_summaries_conn(&mut conn, &session_id, &summaries)
  })
  .await
  .map_err(|e| e.to_string())?
}

fn build_fts_query(query: &str) -> String {
  let token_str = cjk_bigram_tokens(query);
  let mut seen = HashSet::new();
  let mut terms = Vec::new();
  for t in token_str.split_whitespace() {
    if seen.insert(t.to_string()) {
      terms.push(format!("\"{}\"", t.replace('"', "")));
      if terms.len() >= 18 {
        break;
      }
    }
  }
  terms.join(" OR ")
}

/// 战争迷雾：NULL / 空数组 / 未传目标都视为公开；非空白名单须含目标。脏数据按公开放行。
fn visible_to_target(visibility_json: Option<&str>, target: Option<&str>) -> bool {
  match (visibility_json, target) {
    (Some(raw), Some(t)) => serde_json::from_str::<Vec<String>>(raw)
      .map(|l| l.is_empty() || l.iter().any(|id| id == t))
      .unwrap_or(true),
    _ => true,
  }
}

/// solo 单线隔离：仅在传入当前面具（solo 模式）时生效；未传则不过滤。
/// 带 personaId 的发言必须匹配当前面具，无 personaId 的消息（主角/用户）始终放行。
fn allowed_in_scene(msg_persona: Option<&str>, solo_active: Option<&str>) -> bool {
  match solo_active {
    None => true,
    Some(active) => msg_persona.is_none_or(|p| p == active),
  }
}

// 参数平铺是 IPC 协议与检索语义的直接映射，豁免个数 lint。
#[allow(clippy::too_many_arguments)]
fn search_fts_conn(
  conn: &Connection,
  session_id: &str,
  query: &str,
  max_msg_index: usize,
  limit: usize,
  include_summaries: bool,
  target_character_id: Option<&str>,
  persona_id: Option<&str>,
) -> Result<Vec<MemorySearchHit>, String> {
  let fts_query = build_fts_query(query);
  if fts_query.is_empty() {
    return Ok(Vec::new());
  }

  // 先按 limit * 3 粗取，再在 Rust 侧过战争迷雾 / 单线后截取 limit 条。
  let fetch_limit = limit.max(1) * 3;
  let mut stmt = conn
    .prepare(
      "
      SELECT d.msg_index, d.msg_id, d.role, d.content, d.doc_type, bm25(memory_fts) AS rank,
             d.visibility_json, d.persona_id
      FROM memory_fts
      JOIN memory_docs d
        ON d.session_id = memory_fts.session_id
       AND d.msg_index = memory_fts.msg_index
       AND d.doc_type = memory_fts.doc_type
      WHERE memory_fts MATCH ?1
        AND memory_fts.session_id = ?2
        AND (?3 = 1 OR d.doc_type = 'message')
        AND (d.doc_type = 'summary' OR d.msg_index < ?4)
      ORDER BY rank ASC
      LIMIT ?5
      ",
    )
    .map_err(|e| e.to_string())?;

  let rows = stmt
    .query_map(
      params![
        fts_query,
        session_id,
        if include_summaries { 1i64 } else { 0i64 },
        max_msg_index as i64,
        fetch_limit as i64
      ],
      |row| {
        let rank: f64 = row.get(5)?;
        Ok((
          MemorySearchHit {
            msg_index: row.get::<_, i64>(0)?,
            msg_id: row.get(1)?,
            role: row.get(2)?,
            content: row.get(3)?,
            doc_type: row.get(4)?,
            score: -rank,
          },
          row.get::<_, Option<String>>(6)?,
          row.get::<_, Option<String>>(7)?,
        ))
      },
    )
    .map_err(|e| e.to_string())?;

  let mut out = Vec::new();
  for (hit, visibility_json, msg_persona) in rows.flatten() {
    if !visible_to_target(visibility_json.as_deref(), target_character_id) {
      continue;
    }
    if !allowed_in_scene(msg_persona.as_deref(), persona_id) {
      continue;
    }
    out.push(hit);
    if out.len() >= limit.max(1) {
      break;
    }
  }
  Ok(out)
}

// Tauri 命令参数需与前端 invoke 的平铺键一一对应，豁免个数 lint。
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn memory_search_fts(
  app: tauri::AppHandle,
  session_id: String,
  query: String,
  max_msg_index: usize,
  limit: usize,
  include_summaries: Option<bool>,
  // 战争迷雾：只召回该角色可见的消息与幕志；None 表示不限
  target_character_id: Option<String>,
  // solo 单线隔离：仅传当前面具 id（非 solo 场景保持 None）
  persona_id: Option<String>,
) -> Result<Vec<MemorySearchHit>, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let (conn, _) = open_db(&app)?;
    search_fts_conn(
      &conn,
      &session_id,
      &query,
      max_msg_index,
      limit,
      include_summaries.unwrap_or(false),
      target_character_id.as_deref(),
      persona_id.as_deref(),
    )
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn memory_put_embeddings(
  app: tauri::AppHandle,
  session_id: String,
  items: Vec<MemoryEmbeddingPut>,
) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    let (mut conn, _) = open_db(&app)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    {
      let mut stmt = tx
        .prepare("UPDATE memory_docs SET embedding = ?1 WHERE session_id = ?2 AND msg_index = ?3")
        .map_err(|e| e.to_string())?;
      for item in items {
        let blob = encode_f32_vec(&item.embedding);
        stmt
          .execute(params![blob, &session_id, item.msg_index as i64])
          .map_err(|e| e.to_string())?;
      }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn memory_get_embeddings(
  app: tauri::AppHandle,
  session_id: String,
  max_msg_index: usize,
  limit: usize,
) -> Result<Vec<MemoryEmbeddingRow>, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let (conn, _) = open_db(&app)?;
    let mut stmt = conn
      .prepare(
        "
        SELECT msg_index, msg_id, role, content, embedding
        FROM memory_docs
        WHERE session_id = ?1 AND doc_type = 'message' AND msg_index >= 0 AND msg_index < ?2 AND embedding IS NOT NULL
        ORDER BY msg_index DESC
        LIMIT ?3
        ",
      )
      .map_err(|e| e.to_string())?;
    let rows = stmt
      .query_map(
        params![&session_id, max_msg_index as i64, limit.max(1) as i64],
        |row| {
          let blob: Vec<u8> = row.get(4)?;
          Ok(MemoryEmbeddingRow {
            msg_index: row.get::<_, i64>(0)? as usize,
            msg_id: row.get(1)?,
            role: row.get(2)?,
            content: row.get(3)?,
            embedding: decode_f32_vec(&blob),
          })
        },
      )
      .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows.flatten() {
      out.push(r);
    }
    Ok(out)
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn memory_stats(app: tauri::AppHandle, session_id: String) -> Result<MemoryStats, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let (conn, path) = open_db(&app)?;
    let indexed_count: usize = conn
      .query_row(
        "SELECT indexed_count FROM memory_meta WHERE session_id = ?1",
        params![&session_id],
        |row| row.get::<_, i64>(0),
      )
      .optional()
      .map_err(|e| e.to_string())?
      .map(|v| v.max(0) as usize)
      .unwrap_or(0);
    let embedded_count: usize = conn
      .query_row(
        "SELECT COUNT(*) FROM memory_docs WHERE session_id = ?1 AND doc_type = 'message' AND embedding IS NOT NULL",
        params![&session_id],
        |row| row.get::<_, i64>(0),
      )
      .map_err(|e| e.to_string())?
      .max(0) as usize;
    let summary_count: usize = conn
      .query_row(
        "SELECT COUNT(*) FROM memory_docs WHERE session_id = ?1 AND doc_type = 'summary'",
        params![&session_id],
        |row| row.get::<_, i64>(0),
      )
      .map_err(|e| e.to_string())?
      .max(0) as usize;
    let db_size_bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    Ok(MemoryStats {
      indexed_count,
      embedded_count,
      db_size_bytes,
      summary_count,
    })
  })
  .await
  .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::time::Instant;

  #[test]
  fn bench_fts5_100k_messages() {
    let dir = std::env::temp_dir().join("starlore_fts_bench");
    let _ = fs::create_dir_all(&dir);
    let db_file = dir.join("bench.db");
    let _ = fs::remove_file(&db_file);

    let mut conn = Connection::open(&db_file).unwrap();
    conn
      .execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE memory_docs (
          session_id TEXT NOT NULL,
          msg_index INTEGER NOT NULL,
          msg_id TEXT NOT NULL,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          embedding BLOB,
          PRIMARY KEY (session_id, msg_index)
        );
        CREATE VIRTUAL TABLE memory_fts USING fts5(
          session_id UNINDEXED,
          msg_index UNINDEXED,
          tokens,
          tokenize = 'unicode61'
        );
        ",
      )
      .unwrap();

    let filler = "夜风吹过长街，灯火在雨幕里摇曳，两人沿着青石板路缓缓前行，谈起旧日往事与城南旧约。".repeat(8); // ~320 chars (~960 bytes UTF-8)
    let total_msgs = 100_000usize;
    let t_idx = Instant::now();
    {
      let tx = conn.transaction().unwrap();
      {
        let mut ins_doc = tx
          .prepare("INSERT INTO memory_docs (session_id, msg_index, msg_id, role, content) VALUES (?1, ?2, ?3, ?4, ?5)")
          .unwrap();
        let mut ins_fts = tx
          .prepare("INSERT INTO memory_fts (session_id, msg_index, tokens) VALUES (?1, ?2, ?3)")
          .unwrap();

        for i in 0..total_msgs {
          let text = if i == 1234 {
            format!("她在旧木箱底层翻出一把生锈的铜钥匙，轻声说这是北门密室的信物。{}", filler)
          } else {
            filler.clone()
          };
          let tokens = cjk_bigram_tokens(&text);
          ins_doc
            .execute(params!["s1", i as i64, format!("m{i}"), "assistant", &text])
            .unwrap();
          ins_fts
            .execute(params!["s1", i as i64, &tokens])
            .unwrap();
        }
      }
      tx.commit().unwrap();
    }
    let idx_ms = t_idx.elapsed().as_millis();

    // 增量追加 1 条
    let t_inc = Instant::now();
    {
      let tx = conn.transaction().unwrap();
      let text = "新的一轮对话刚刚发生，微风拂过檐角风铃。";
      let tokens = cjk_bigram_tokens(text);
      tx.execute(
        "INSERT INTO memory_docs (session_id, msg_index, msg_id, role, content) VALUES (?1, ?2, ?3, ?4, ?5)",
        params!["s1", total_msgs as i64, "m_new", "user", text],
      )
      .unwrap();
      tx.execute(
        "INSERT INTO memory_fts (session_id, msg_index, tokens) VALUES (?1, ?2, ?3)",
        params!["s1", total_msgs as i64, &tokens],
      )
      .unwrap();
      tx.commit().unwrap();
    }
    let inc_ms = t_inc.elapsed().as_millis();

    // FTS5 检索
    let q_tokens = cjk_bigram_tokens("当初那把生锈的铜钥匙和北门密室还在吗");
    let mut terms: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for t in q_tokens.split_whitespace() {
      if seen.insert(t.to_string()) {
        terms.push(format!("\"{}\"", t));
        if terms.len() >= 18 {
          break;
        }
      }
    }
    let fts_query = terms.join(" OR ");

    let t_search = Instant::now();
    let mut stmt = conn
      .prepare(
        "
        SELECT d.msg_index, bm25(memory_fts) AS rank
        FROM memory_fts
        JOIN memory_docs d
          ON d.session_id = memory_fts.session_id
         AND d.msg_index = memory_fts.msg_index
        WHERE memory_fts MATCH ?1
          AND memory_fts.session_id = 's1'
          AND d.msg_index < 99980
        ORDER BY rank ASC
        LIMIT 3
        ",
      )
      .unwrap();
    let hits: Vec<i64> = stmt
      .query_map(params![fts_query], |r| r.get(0))
      .unwrap()
      .flatten()
      .collect();
    let search_ms = t_search.elapsed().as_millis();
    let db_mb = fs::metadata(&db_file).unwrap().len() as f64 / (1024.0 * 1024.0);

    println!(
      "RUST_FTS5_BENCH msgs={} dbMB={:.1} fullIndexMs={} inc1MsgMs={} searchMs={} topHit={:?}",
      total_msgs, db_mb, idx_ms, inc_ms, search_ms, hits
    );
    assert!(hits.contains(&1234));
    let _ = fs::remove_dir_all(&dir);
  }

  fn temp_db(name: &str) -> (PathBuf, Connection) {
    let dir = std::env::temp_dir().join(format!("starlore_mem_{}_{}", name, std::process::id()));
    let _ = fs::create_dir_all(&dir);
    let file = dir.join("memory.db");
    let _ = fs::remove_file(&file);
    let conn = Connection::open(&file).unwrap();
    (file, conn)
  }

  fn msg(index: usize, role: &str, content: &str) -> MemoryMsgInput {
    MemoryMsgInput {
      msg_index: index,
      msg_id: format!("m{index}"),
      role: role.to_string(),
      content: content.to_string(),
      visible_to: None,
      persona_id: None,
    }
  }

  fn msg_with(index: usize, content: &str, vis: Option<Vec<&str>>, persona: Option<&str>) -> MemoryMsgInput {
    let mut m = msg(index, "assistant", content);
    m.visible_to = vis.map(|v| v.into_iter().map(String::from).collect());
    m.persona_id = persona.map(str::to_string);
    m
  }

  #[test]
  fn migrates_v1_schema_keeping_existing_index() {
    let (file, conn) = temp_db("migrate");
    // 模拟 v0.3.6 的 v1 结构：docs 无 doc_type，FTS 无 doc_type
    conn
      .execute_batch(
        "
        CREATE TABLE memory_meta (
          session_id TEXT PRIMARY KEY,
          indexed_count INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE memory_docs (
          session_id TEXT NOT NULL,
          msg_index INTEGER NOT NULL,
          msg_id TEXT NOT NULL,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          embedding BLOB,
          PRIMARY KEY (session_id, msg_index)
        );
        CREATE VIRTUAL TABLE memory_fts USING fts5(
          session_id UNINDEXED,
          msg_index UNINDEXED,
          tokens,
          tokenize = 'unicode61'
        );
        ",
      )
      .unwrap();
    let legacy = "她在旧木箱底层翻出一把生锈的铜钥匙，说这是北门密室的信物。";
    conn
      .execute(
        "INSERT INTO memory_docs (session_id, msg_index, msg_id, role, content) VALUES (?1, ?2, ?3, ?4, ?5)",
        params!["s1", 0i64, "m0", "assistant", legacy],
      )
      .unwrap();
    conn
      .execute(
        "INSERT INTO memory_fts (session_id, msg_index, tokens) VALUES (?1, ?2, ?3)",
        params!["s1", 0i64, cjk_bigram_tokens(legacy)],
      )
      .unwrap();
    conn
      .execute(
        "INSERT OR REPLACE INTO memory_meta (session_id, indexed_count) VALUES ('s1', 1)",
        [],
      )
      .unwrap();

    ensure_schema(&conn).unwrap();
    // 再跑一次确认幂等
    ensure_schema(&conn).unwrap();

    assert!(table_columns(&conn, "memory_docs")
      .unwrap()
      .iter()
      .any(|c| c == "doc_type"));
    assert!(table_columns(&conn, "memory_fts")
      .unwrap()
      .iter()
      .any(|c| c == "doc_type"));

    let (count, doc_type, meta_count): (i64, String, i64) = conn
      .query_row(
        "SELECT (SELECT COUNT(*) FROM memory_docs), (SELECT doc_type FROM memory_docs LIMIT 1), (SELECT indexed_count FROM memory_meta WHERE session_id='s1')",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
      )
      .unwrap();
    assert_eq!(count, 1);
    assert_eq!(doc_type, DOC_TYPE_MESSAGE);
    assert_eq!(meta_count, 1);

    // 旧索引迁移后仍然可检索
    let hits = search_fts_conn(&conn, "s1", "生锈的铜钥匙", 9999, 5, false, None, None).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].msg_index, 0);
    assert_eq!(hits[0].doc_type, DOC_TYPE_MESSAGE);

    drop(conn);
    let _ = fs::remove_file(file);
  }

  #[test]
  fn indexes_summaries_and_recalls_them_with_bigram_fts() {
    let (file, mut conn) = temp_db("summary");
    ensure_schema(&conn).unwrap();

    let messages = vec![
      msg(0, "user", "我们沿着青石板路往城门走。"),
      msg(1, "assistant", "夜风吹过长街，灯火在雨幕里摇曳。"),
      msg(2, "user", "你还记得那把铜钥匙吗？"),
    ];
    index_session_conn(&mut conn, "s1", &messages).unwrap();

    let summaries = vec![MemorySummaryInput {
      summary_id: "sum-1".into(),
      content: "第一幕：两人在雨夜找到北门密室的铜钥匙，约定次日同去。".into(),
      created_at: 1000,
      visible_to: None,
    }];
    index_summaries_conn(&mut conn, "s1", &summaries).unwrap();

    // 召回摘要（摘要内容独有的词）
    let with_summary =
      search_fts_conn(&conn, "s1", "北门密室的铜钥匙", 9999, 10, true, None, None).unwrap();
    assert!(with_summary.iter().any(|h| h.doc_type == DOC_TYPE_SUMMARY));
    let summary_hit = with_summary
      .iter()
      .find(|h| h.doc_type == DOC_TYPE_SUMMARY)
      .unwrap();
    assert!(summary_hit.msg_index < 0);
    assert_eq!(summary_hit.msg_id, "sum-1");

    // 不勾选摘要时只返回消息
    let messages_only =
      search_fts_conn(&conn, "s1", "北门密室的铜钥匙", 9999, 10, false, None, None).unwrap();
    assert!(messages_only.iter().all(|h| h.doc_type == DOC_TYPE_MESSAGE));

    // 消息召回仍然受 max_msg_index 约束（只有 msg 2 在窗口外）
    let limited = search_fts_conn(&conn, "s1", "铜钥匙", 2, 10, false, None, None).unwrap();
    assert!(limited.iter().all(|h| h.msg_index < 2));
    assert!(limited.is_empty() || limited.len() == 1);

    // 重索引摘要后不应产生重复行
    index_summaries_conn(&mut conn, "s1", &summaries).unwrap();
    let summary_rows: i64 = conn
      .query_row(
        "SELECT COUNT(*) FROM memory_docs WHERE session_id='s1' AND doc_type='summary'",
        [],
        |r| r.get(0),
      )
      .unwrap();
    assert_eq!(summary_rows, 1);

    // 消息重索引不应清掉摘要
    index_session_conn(&mut conn, "s1", &messages[..1]).unwrap();
    let summary_rows_after: i64 = conn
      .query_row(
        "SELECT COUNT(*) FROM memory_docs WHERE session_id='s1' AND doc_type='summary'",
        [],
        |r| r.get(0),
      )
      .unwrap();
    assert_eq!(summary_rows_after, 1);

    drop(conn);
    let _ = fs::remove_file(file);
  }

  #[test]
  fn migrates_v2_to_v3_idempotent_keeping_existing_index() {
    let (file, conn) = temp_db("migrate_v3");
    ensure_schema(&conn).unwrap();
    // 退回 v2：抹掉 v3 新增的两列（doc_type 与旧索引仍在）
    conn.execute_batch("ALTER TABLE memory_docs DROP COLUMN visibility_json; ALTER TABLE memory_docs DROP COLUMN persona_id;").unwrap();
    let legacy = "雨夜里那把生锈的铜钥匙，是两人约定的信物。";
    conn.execute("INSERT INTO memory_docs VALUES (?1,?2,?3,?4,?5,NULL,?6)", params!["s1", 0i64, "m0", "assistant", legacy, DOC_TYPE_MESSAGE]).unwrap();
    conn.execute("INSERT INTO memory_fts VALUES (?1,?2,?3,?4)", params!["s1", 0i64, DOC_TYPE_MESSAGE, cjk_bigram_tokens(legacy)]).unwrap();
    ensure_schema(&conn).unwrap();
    ensure_schema(&conn).unwrap(); // 幂等：不报错、不重复加列
    let cols = table_columns(&conn, "memory_docs").unwrap();
    assert!(cols.iter().any(|c| c == "visibility_json") && cols.iter().any(|c| c == "persona_id"));
    assert_eq!(conn.query_row("SELECT COUNT(*) FROM memory_docs", [], |r| r.get::<_, i64>(0)).unwrap(), 1, "旧数据保留");
    // 旧索引仍可检索；NULL 可见性默认公开
    for target in [None, Some("c9")] {
      assert_eq!(search_fts_conn(&conn, "s1", "生锈的铜钥匙", 9999, 5, false, target, None).unwrap().len(), 1);
    }

    drop(conn);
    let _ = fs::remove_file(file);
  }

  #[test]
  fn war_fog_visibility_filters_search_hits() {
    let (file, mut conn) = temp_db("fog");
    ensure_schema(&conn).unwrap();

    let messages = vec![
      msg_with(0, "公开消息：长街灯火里的信物。", None, None),
      msg_with(1, "迷雾消息：只有 c1 知道的信物来历。", Some(vec!["c1"]), None),
      msg_with(2, "迷雾消息：只有 c2 知道的信物去向。", Some(vec!["c2"]), None),
    ];
    index_session_conn(&mut conn, "s1", &messages).unwrap();
    let idx = |target: Option<&str>| search_fts_conn(&conn, "s1", "信物", 9999, 5, false, target, None)
      .unwrap().iter().map(|h| h.msg_index).collect::<Vec<_>>();
    assert_eq!(idx(None).len(), 3, "未隔离时全部可召回");
    assert!(idx(Some("c1")).contains(&0) && idx(Some("c1")).contains(&1));
    assert!(!idx(Some("c1")).contains(&2), "c1 不应看到 c2 的迷雾消息");
    assert!(idx(Some("c2")).contains(&2) && !idx(Some("c2")).contains(&1));

    drop(conn);
    let _ = fs::remove_file(file);
  }

  #[test]
  fn solo_persona_filters_search_hits() {
    let (file, mut conn) = temp_db("solo");
    ensure_schema(&conn).unwrap();

    let messages = vec![
      msg_with(0, "主角发问：那个信物是什么？", None, None),
      msg_with(1, "阿黎回答：信物是旧木箱的铜钥匙。", None, Some("p1")),
      msg_with(2, "小满插话：信物已经被带走了。", None, Some("p2")),
    ];
    index_session_conn(&mut conn, "s1", &messages).unwrap();
    let idx = |persona: Option<&str>| search_fts_conn(&conn, "s1", "信物", 9999, 5, false, None, persona)
      .unwrap().iter().map(|h| h.msg_index).collect::<Vec<_>>();
    assert_eq!(idx(None).len(), 3, "未指定面具时全部可召回");
    assert!(idx(Some("p1")).contains(&0) && idx(Some("p1")).contains(&1));
    assert!(!idx(Some("p1")).contains(&2), "solo 单线隔离：看不到其他面具的发言");
    assert!(idx(Some("p2")).contains(&2) && !idx(Some("p2")).contains(&1));

    drop(conn);
    let _ = fs::remove_file(file);
  }
}
