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
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySearchHit {
  pub msg_index: usize,
  pub msg_id: String,
  pub role: String,
  pub content: String,
  pub score: f64,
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
}

fn db_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  Ok(dir.join("memory.db"))
}

fn open_db(app: &tauri::AppHandle) -> Result<(Connection, PathBuf), String> {
  let path = db_path(app)?;
  let conn = Connection::open(&path).map_err(|e| e.to_string())?;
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
        PRIMARY KEY (session_id, msg_index)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        session_id UNINDEXED,
        msg_index UNINDEXED,
        tokens,
        tokenize = 'unicode61'
      );
      ",
    )
    .map_err(|e| e.to_string())?;
  Ok((conn, path))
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
    .chunks_exact(4)
    .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
    .collect()
}

#[tauri::command]
pub async fn memory_index_session(
  app: tauri::AppHandle,
  session_id: String,
  messages: Vec<MemoryMsgInput>,
) -> Result<usize, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let (mut conn, _) = open_db(&app)?;
    let prev_count: usize = conn
      .query_row(
        "SELECT indexed_count FROM memory_meta WHERE session_id = ?1",
        params![&session_id],
        |row| row.get::<_, i64>(0),
      )
      .optional()
      .map_err(|e| e.to_string())?
      .map(|v| v.max(0) as usize)
      .unwrap_or(0);

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let start_idx = if messages.len() < prev_count {
      tx.execute("DELETE FROM memory_docs WHERE session_id = ?1", params![&session_id])
        .map_err(|e| e.to_string())?;
      tx.execute("DELETE FROM memory_fts WHERE session_id = ?1", params![&session_id])
        .map_err(|e| e.to_string())?;
      0usize
    } else {
      prev_count
    };

    {
      let mut insert_doc = tx
        .prepare(
          "INSERT OR REPLACE INTO memory_docs (session_id, msg_index, msg_id, role, content) VALUES (?1, ?2, ?3, ?4, ?5)",
        )
        .map_err(|e| e.to_string())?;
      let mut insert_fts = tx
        .prepare("INSERT INTO memory_fts (session_id, msg_index, tokens) VALUES (?1, ?2, ?3)")
        .map_err(|e| e.to_string())?;

      for msg in &messages {
        if msg.msg_index < start_idx {
          continue;
        }
        let tokens = cjk_bigram_tokens(&msg.content);
        insert_doc
          .execute(params![
            &session_id,
            msg.msg_index as i64,
            &msg.msg_id,
            &msg.role,
            &msg.content
          ])
          .map_err(|e| e.to_string())?;
        if !tokens.is_empty() {
          insert_fts
            .execute(params![&session_id, msg.msg_index as i64, &tokens])
            .map_err(|e| e.to_string())?;
        }
      }
    }

    tx.execute(
      "INSERT OR REPLACE INTO memory_meta (session_id, indexed_count) VALUES (?1, ?2)",
      params![&session_id, messages.len() as i64],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(messages.len())
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn memory_search_fts(
  app: tauri::AppHandle,
  session_id: String,
  query: String,
  max_msg_index: usize,
  limit: usize,
) -> Result<Vec<MemorySearchHit>, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let token_str = cjk_bigram_tokens(&query);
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
    if terms.is_empty() {
      return Ok(Vec::new());
    }
    let fts_query = terms.join(" OR ");

    let (conn, _) = open_db(&app)?;
    let mut stmt = conn
      .prepare(
        "
        SELECT d.msg_index, d.msg_id, d.role, d.content, bm25(memory_fts) AS rank
        FROM memory_fts
        JOIN memory_docs d
          ON d.session_id = memory_fts.session_id
         AND d.msg_index = memory_fts.msg_index
        WHERE memory_fts MATCH ?1
          AND memory_fts.session_id = ?2
          AND d.msg_index < ?3
        ORDER BY rank ASC
        LIMIT ?4
        ",
      )
      .map_err(|e| e.to_string())?;

    let rows = stmt
      .query_map(
        params![fts_query, &session_id, max_msg_index as i64, limit.max(1) as i64],
        |row| {
          let rank: f64 = row.get(4)?;
          Ok(MemorySearchHit {
            msg_index: row.get::<_, i64>(0)? as usize,
            msg_id: row.get(1)?,
            role: row.get(2)?,
            content: row.get(3)?,
            score: -rank,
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
        WHERE session_id = ?1 AND msg_index < ?2 AND embedding IS NOT NULL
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
        "SELECT COUNT(*) FROM memory_docs WHERE session_id = ?1 AND embedding IS NOT NULL",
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
}
