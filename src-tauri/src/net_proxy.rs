//! 原生 HTTP 请求底座：让 WebView 内的前端绕过浏览器 CORS 预检，直连第三方中转站。
//!
//! - 桌面端 / Android 端通过 reqwest（纯 rustls/ring TLS，无 OpenSSL/aws-lc）在系统网络栈发请求，
//!   WebView 的 CORS 预检限制不生效；Web 端不加载本模块，前端透明回退 `window.fetch`。
//! - 仅允许 `http://` / `https://`；过滤 hop-by-hop 与来源相关请求头，避免调用方注入
//!   `host` / `origin` / `referer` / `content-length` / `connection` 等敏感头。
//! - 非流式命令默认 30s 总超时；流式命令仅限制连接建立超时（30s），避免长连接 SSE 被误杀。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use futures_util::StreamExt as _;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

/// 非流式请求默认总超时（毫秒）。
pub(crate) const DEFAULT_TIMEOUT_MS: u64 = 30_000;
/// 允许调用方覆盖的超时上限（毫秒），防止超长挂起。
pub(crate) const MAX_TIMEOUT_MS: u64 = 300_000;
/// 连接建立超时（秒），流式与非流式共用。
pub(crate) const CONNECT_TIMEOUT_SECS: u64 = 30;
/// 安全跟随的最大重定向次数。
pub(crate) const MAX_REDIRECTS: usize = 5;
/// 禁止调用方透传的请求头（hop-by-hop / 来源伪造风险）。
pub(crate) const BLOCKED_REQUEST_HEADERS: &[&str] =
  &["host", "origin", "referer", "content-length", "connection"];
/// 流式事件前缀：`native-http-chunk:<request_id>`。
pub(crate) const STREAM_EVENT_PREFIX: &str = "native-http-chunk:";
/// 允许的流式请求 id 最大长度。
pub(crate) const MAX_REQUEST_ID_LEN: usize = 128;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeHttpRequest {
  /// 目标地址，仅允许 http:// / https://。
  pub url: String,
  #[serde(default)]
  pub method: Option<String>,
  #[serde(default)]
  pub headers: Option<HashMap<String, String>>,
  #[serde(default)]
  pub body: Option<String>,
  /// 请求体编码：`utf8`（缺省，按文本发送）或 `base64`（先解码为字节再发送）。
  /// 二进制上传（生图参考图、音频）与 `multipart/form-data` 靠它无损传输。
  #[serde(default)]
  pub body_encoding: Option<String>,
  /// 非流式请求总超时（毫秒）；缺省 30s，封顶 MAX_TIMEOUT_MS。
  #[serde(default)]
  pub timeout_ms: Option<u64>,
  /// 流式请求 id（由前端生成并先订阅，避免事件丢失）；缺省时后端自动生成。
  #[serde(default)]
  pub request_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeHttpResult {
  pub status: u16,
  pub status_text: String,
  pub headers: HashMap<String, String>,
  /// 响应体：`utf8` 时是原文，`base64` 时是原始字节的 base64。
  pub body: String,
  /// 响应体编码：`utf8` | `base64`。二进制（image/audio/video/octet-stream/pdf…）
  /// 或字节非合法 UTF-8 时为 `base64`，前端据此还原 `Blob` / `ArrayBuffer`。
  pub body_encoding: String,
}

/// 流式事件负载，经 Tauri Event `native-http-chunk:<request_id>` 推送给前端。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum StreamEvent {
  Headers {
    status: u16,
    status_text: String,
    headers: HashMap<String, String>,
  },
  /// `data` 为 base64 编码的原始字节分片，保证多字节 UTF-8 字符跨片不损坏。
  Chunk { data: String },
  End,
  Error { message: String },
}

/* --------------------------- 纯函数：body 编解码 --------------------------- */

/// 视为二进制的 Content-Type 白名单（精确匹配，不含 `type/*` 前缀规则）。
pub(crate) const BINARY_CONTENT_TYPES: &[&str] = &[
  "application/octet-stream",
  "application/pdf",
  "application/zip",
  "application/gzip",
  "application/x-gzip",
  "application/x-7z-compressed",
  "application/x-rar-compressed",
  "application/x-tar",
  "application/wasm",
  "application/x-protobuf",
  "application/vnd.ms-fontobject",
  "application/font-woff",
  "application/x-font-ttf",
];

/// 请求体 / 响应体的传输编码。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BodyEncoding {
  /// 直接按 UTF-8 文本收发（JSON、SSE、HTML 等），保持 v0.5.7 之前的行为。
  Utf8,
  /// 以 base64 收发原始字节（图片、音频、PDF、multipart 等）。
  Base64,
}

impl BodyEncoding {
  /// 解析前端传入的编码标记：缺省/未知一律按 `utf8`，向后兼容旧调用方。
  pub(crate) fn parse(raw: Option<&str>) -> Self {
    match raw.map(|v| v.trim().to_ascii_lowercase()).as_deref() {
      Some("base64") => Self::Base64,
      _ => Self::Utf8,
    }
  }

  pub(crate) fn as_str(self) -> &'static str {
    match self {
      Self::Utf8 => "utf8",
      Self::Base64 => "base64",
    }
  }
}

/// 该 Content-Type 是否属于二进制类型（忽略 `; charset=...` 等参数，大小写不敏感）。
pub(crate) fn is_binary_content_type(content_type: &str) -> bool {
  let essence = content_type
    .split(';')
    .next()
    .unwrap_or("")
    .trim()
    .to_ascii_lowercase();
  if essence.is_empty() {
    return false;
  }
  if essence.starts_with("image/")
    || essence.starts_with("audio/")
    || essence.starts_with("video/")
    || essence.starts_with("font/")
  {
    return true;
  }
  BINARY_CONTENT_TYPES.contains(&essence.as_str())
}

/// 响应体编码策略：二进制类型或非合法 UTF-8 字节 → base64；否则原样文本。
pub(crate) fn encode_response_body(bytes: &[u8], content_type: &str) -> (String, BodyEncoding) {
  if !is_binary_content_type(content_type)
    && let Ok(text) = std::str::from_utf8(bytes)
  {
    return (text.to_string(), BodyEncoding::Utf8);
  }
  (
    base64::engine::general_purpose::STANDARD.encode(bytes),
    BodyEncoding::Base64,
  )
}

/// 请求体解码：`utf8` 按文本字节，`base64` 解码（容忍折行/空白），非法编码直接报错。
pub(crate) fn decode_request_body(
  body: Option<&str>,
  encoding: BodyEncoding,
) -> Result<Option<Vec<u8>>, String> {
  let Some(raw) = body else {
    return Ok(None);
  };
  match encoding {
    BodyEncoding::Utf8 => Ok(Some(raw.as_bytes().to_vec())),
    BodyEncoding::Base64 => {
      let compact: String = raw.chars().filter(|c| !c.is_ascii_whitespace()).collect();
      base64::engine::general_purpose::STANDARD
        .decode(compact.as_bytes())
        .map(Some)
        .map_err(|e| format!("invalid base64 request body: {e}"))
    }
  }
}

/* ------------------------------- 纯函数：安全边界 ------------------------------- */

/// 仅放行 http / https 协议（大小写不敏感），拒绝空 URL 与其它 scheme。
pub(crate) fn is_safe_scheme(url: &str) -> bool {
  let lower = url.trim().to_ascii_lowercase();
  lower.starts_with("http://") || lower.starts_with("https://")
}

/// 校验并归一化请求 URL。
pub(crate) fn validate_url(raw: &str) -> Result<String, String> {
  let trimmed = raw.trim();
  if !is_safe_scheme(trimmed) {
    return Err(format!(
      "unsupported url scheme or empty url (only http/https allowed): {raw}"
    ));
  }
  Ok(trimmed.to_string())
}

/// 过滤不安全请求头后构建 HeaderMap；非法头名/头值直接报错。
pub(crate) fn filter_headers(raw: &HashMap<String, String>) -> Result<HeaderMap, String> {
  let mut map = HeaderMap::with_capacity(raw.len());
  for (name, value) in raw {
    let lowered = name.trim().to_ascii_lowercase();
    if BLOCKED_REQUEST_HEADERS.contains(&lowered.as_str()) {
      continue;
    }
    let header_name = HeaderName::from_bytes(name.trim().as_bytes())
      .map_err(|e| format!("invalid header name {name:?}: {e}"))?;
    let header_value = HeaderValue::from_str(value)
      .map_err(|e| format!("invalid header value for {name:?}: {e}"))?;
    map.append(header_name, header_value);
  }
  Ok(map)
}

/// 解析请求方法，限定在安全方法集合内。
pub(crate) fn parse_method(raw: Option<&str>) -> Result<reqwest::Method, String> {
  let method = raw.unwrap_or("GET").trim().to_ascii_uppercase();
  match method.as_str() {
    "GET" => Ok(reqwest::Method::GET),
    "POST" => Ok(reqwest::Method::POST),
    "PUT" => Ok(reqwest::Method::PUT),
    "PATCH" => Ok(reqwest::Method::PATCH),
    "DELETE" => Ok(reqwest::Method::DELETE),
    "HEAD" => Ok(reqwest::Method::HEAD),
    "OPTIONS" => Ok(reqwest::Method::OPTIONS),
    other => Err(format!("unsupported http method: {other}")),
  }
}

/// 解析非流式请求超时：缺省 30s，显式值封顶 MAX_TIMEOUT_MS。
pub(crate) fn resolve_timeout_ms(requested: Option<u64>) -> u64 {
  requested
    .map(|v| v.min(MAX_TIMEOUT_MS))
    .unwrap_or(DEFAULT_TIMEOUT_MS)
}

/// 已跟随 previous 次重定向时是否继续跟随（最多 MAX_REDIRECTS 次）。
pub(crate) fn should_follow_redirect(previous: usize) -> bool {
  previous < MAX_REDIRECTS
}

/// 重定向策略：最多 5 次，且只允许停留在 http/https（阻止降级到奇异 scheme）。
pub(crate) fn is_safe_redirect_scheme(scheme: &str) -> bool {
  let lower = scheme.trim().to_ascii_lowercase();
  lower == "http" || lower == "https"
}

pub(crate) fn redirect_policy() -> reqwest::redirect::Policy {
  reqwest::redirect::Policy::custom(|attempt| {
    let scheme = attempt.url().scheme().to_string();
    if !is_safe_redirect_scheme(&scheme) {
      return attempt.error(format!("redirect to non-http(s) scheme blocked: {scheme}"));
    }
    if should_follow_redirect(attempt.previous().len()) {
      attempt.follow()
    } else {
      attempt.stop()
    }
  })
}

/// 校验前端传入的流式请求 id：非空、限长、仅 [A-Za-z0-9._-]，保证事件名安全。
pub(crate) fn sanitize_request_id(raw: &str) -> Result<String, String> {
  let ok = !raw.is_empty()
    && raw.len() <= MAX_REQUEST_ID_LEN
    && raw
      .chars()
      .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.');
  if ok {
    Ok(raw.to_string())
  } else {
    Err(format!("invalid request id: {raw:?}"))
  }
}

pub(crate) fn next_request_id() -> String {
  use std::sync::atomic::{AtomicU64, Ordering};
  static COUNTER: AtomicU64 = AtomicU64::new(0);
  let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
  let ts = SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map(|d| d.as_millis())
    .unwrap_or(0);
  format!("nhs-{ts:x}-{seq}")
}

/* --------------------------------- 运行时装配 --------------------------------- */

/// reqwest 在 `rustls-no-provider` 下要求进程级默认 CryptoProvider；
/// ring 为纯 Rust 实现，Windows x64 与 Android aarch64（NDK）交叉编译均无额外工具链依赖。
static CRYPTO_PROVIDER: OnceLock<()> = OnceLock::new();

pub(crate) fn ensure_crypto_provider() {
  CRYPTO_PROVIDER.get_or_init(|| {
    // rustls 0.23.48+ 将 ring provider 标记为 deprecated（不支持后量子算法），
    // 但 ring 仍是 Windows x64 / Android NDK aarch64 交叉编译最稳的纯 Rust provider；
    // 当前场景 TLS 1.2/1.3 + WebPKI 校验足够，显式豁免该弃用告警。
    #[allow(deprecated)]
    let provider = rustls::crypto::ring::default_provider();
    let _ = provider.install_default();
  });
}

fn header_map_to_hashmap(map: &HeaderMap) -> HashMap<String, String> {
  let mut out = HashMap::with_capacity(map.len());
  for (name, value) in map {
    // 响应头按可见 ASCII 解释即可；异常字节退化为 lossy，避免整请求失败。
    out.insert(
      name.as_str().to_string(),
      String::from_utf8_lossy(value.as_bytes()).into_owned(),
    );
  }
  out
}

fn status_text(status: reqwest::StatusCode) -> String {
  status.canonical_reason().unwrap_or("").to_string()
}

/// 内置 Mozilla 根证书池（缓存一次）：使用 `tls_certs_only` 显式走 WebPKI 校验，
/// 彻底绕开 `rustls-platform-verifier`，解决 Android APK 未初始化平台 verifier JNI 时 panic 挂死的问题。
static WEBPKI_CERTS: OnceLock<Vec<reqwest::Certificate>> = OnceLock::new();

pub(crate) fn webpki_root_certificates() -> Vec<reqwest::Certificate> {
  WEBPKI_CERTS
    .get_or_init(|| {
      webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .filter_map(|der| reqwest::Certificate::from_der(der.as_ref()).ok())
        .collect()
    })
    .clone()
}

/// 展开 reqwest 错误链（含底层 TCP/TLS/DNS 根因），避免只剩一句笼统的 "error sending request"。
pub(crate) fn format_reqwest_error(err: &reqwest::Error) -> String {
  use std::error::Error as _;
  let mut parts = vec![err.to_string()];
  let mut cur = err.source();
  while let Some(src) = cur {
    let text = src.to_string();
    if !text.is_empty() && parts.last().map(|p| p.as_str()) != Some(text.as_str()) {
      parts.push(text);
    }
    cur = src.source();
  }
  parts.join(": ")
}

/// 将解析到的地址按「IPv4 在前、IPv6 在后」稳定排序，兼顾纯 IPv6 环境与双栈 IPv6 黑洞场景。
pub(crate) fn sort_addrs_ipv4_first(addrs: &mut [std::net::SocketAddr]) {
  addrs.sort_by_key(|a| if a.is_ipv4() { 0u8 } else { 1u8 });
}

/// 双栈 IPv4 优先 DNS 解析器：保留全部 AAAA 记录不破坏纯 IPv6 网络，同时规避国内/VPN 环境下
/// 阿里云/CDN 多条黑洞 AAAA 拖垮 reqwest 连接超时的问题。
struct Ipv4FirstResolver;

impl reqwest::dns::Resolve for Ipv4FirstResolver {
  fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
    let host = name.as_str().to_string();
    Box::pin(async move {
      let mut addrs: Vec<std::net::SocketAddr> = tauri::async_runtime::spawn_blocking(move || {
        std::net::ToSocketAddrs::to_socket_addrs(&(host.as_str(), 0)).map(|iter| iter.collect())
      })
      .await
      .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?
      .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?;
      sort_addrs_ipv4_first(&mut addrs);
      Ok(Box::new(addrs.into_iter()) as reqwest::dns::Addrs)
    })
  }
}

/// 非流式客户端：总超时 + 连接超时 + 受限重定向 + 纯 WebPKI 根证书 + IPv4 优先双栈解析。
fn build_client(total_timeout: Duration) -> Result<reqwest::Client, String> {
  reqwest::Client::builder()
    .dns_resolver(std::sync::Arc::new(Ipv4FirstResolver))
    .tls_certs_only(webpki_root_certificates())
    .redirect(redirect_policy())
    .timeout(total_timeout)
    .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
    .build()
    .map_err(|e| format_reqwest_error(&e))
}

/// 流式客户端：不设置总超时（SSE 可能长时间存活），仅限制连接建立 + 纯 WebPKI 根证书 + IPv4 优先双栈解析。
fn build_stream_client() -> Result<reqwest::Client, String> {
  reqwest::Client::builder()
    .dns_resolver(std::sync::Arc::new(Ipv4FirstResolver))
    .tls_certs_only(webpki_root_certificates())
    .redirect(redirect_policy())
    .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
    .build()
    .map_err(|e| format_reqwest_error(&e))
}

/* --------------------------------- Tauri 命令 --------------------------------- */

/// 非流式请求：用于 `/models`、余额查询、非流式补全等一次性响应。
#[tauri::command]
pub(crate) async fn native_http_fetch(req: NativeHttpRequest) -> Result<NativeHttpResult, String> {
  ensure_crypto_provider();
  let url = validate_url(&req.url)?;
  let method = parse_method(req.method.as_deref())?;
  let headers = req
    .headers
    .as_ref()
    .map(filter_headers)
    .transpose()?
    .unwrap_or_default();
  let timeout = Duration::from_millis(resolve_timeout_ms(req.timeout_ms));
  let client = build_client(timeout)?;
  let body = decode_request_body(req.body.as_deref(), BodyEncoding::parse(req.body_encoding.as_deref()))?;

  let mut builder = client.request(method, &url).headers(headers);
  if let Some(bytes) = body {
    builder = builder.body(bytes);
  }
  let response = builder.send().await.map_err(|e| format_reqwest_error(&e))?;
  let status = response.status();
  let headers = header_map_to_hashmap(response.headers());
  let content_type = response
    .headers()
    .get(reqwest::header::CONTENT_TYPE)
    .and_then(|v| v.to_str().ok())
    .unwrap_or("")
    .to_string();
  let bytes = response.bytes().await.map_err(|e| e.to_string())?;
  let (body, body_encoding) = encode_response_body(&bytes, &content_type);

  Ok(NativeHttpResult {
    status: status.as_u16(),
    status_text: status_text(status),
    headers,
    body,
    body_encoding: body_encoding.as_str().to_string(),
  })
}

/// 流式任务注册表：request_id -> 取消信号发送端。
type AbortSenders = HashMap<String, tokio::sync::watch::Sender<bool>>;
static ABORT_SENDERS: LazyLock<Mutex<AbortSenders>> =
  LazyLock::new(|| Mutex::new(HashMap::new()));

/// RAII 注册守卫：任务退出（正常/出错/被取消）时清理注册表项。
struct AbortRegistration(String);

impl AbortRegistration {
  fn new(request_id: String, sender: tokio::sync::watch::Sender<bool>) -> Self {
    if let Ok(mut map) = ABORT_SENDERS.lock() {
      map.insert(request_id.clone(), sender);
    }
    Self(request_id)
  }
}

impl Drop for AbortRegistration {
  fn drop(&mut self) {
    if let Ok(mut map) = ABORT_SENDERS.lock() {
      map.remove(&self.0);
    }
  }
}

fn emit_stream_event(app: &AppHandle, request_id: &str, event: StreamEvent) -> tauri::Result<()> {
  let event_name = format!("{STREAM_EVENT_PREFIX}{request_id}");
  app.emit(&event_name, event)
}

/// 异常退出守卫：若流式任务在发完终态事件前意外 panic / 提前返回，Drop 时补发 error，
/// 确保前端绝不会永远卡在 headersReady / 流式等待态。
struct StreamFinishGuard {
  app: AppHandle,
  request_id: String,
  settled: bool,
}

impl StreamFinishGuard {
  fn mark_settled(&mut self) {
    self.settled = true;
  }
}

impl Drop for StreamFinishGuard {
  fn drop(&mut self) {
    if !self.settled {
      let _ = emit_stream_event(
        &self.app,
        &self.request_id,
        StreamEvent::Error {
          message: "native http stream terminated unexpectedly".to_string(),
        },
      );
    }
  }
}

/// 启动流式请求（SSE 聊天）：后台读取字节流并经 Tauri Event 推送分片。
#[tauri::command]
pub(crate) async fn native_http_stream_start(
  app: AppHandle,
  req: NativeHttpRequest,
) -> Result<String, String> {
  ensure_crypto_provider();
  let url = validate_url(&req.url)?;
  let method = parse_method(req.method.as_deref())?;
  let headers = req
    .headers
    .as_ref()
    .map(filter_headers)
    .transpose()?
    .unwrap_or_default();
  let request_id = match req.request_id.as_deref() {
    Some(raw) => sanitize_request_id(raw)?,
    None => next_request_id(),
  };
  let body = decode_request_body(req.body.as_deref(), BodyEncoding::parse(req.body_encoding.as_deref()))?;
  let client = build_stream_client()?;
  let (sender, mut receiver) = tokio::sync::watch::channel(false);
  let registration = AbortRegistration::new(request_id.clone(), sender);
  let task_request_id = request_id.clone();

  tauri::async_runtime::spawn(async move {
    let request_id = task_request_id;
    // 守卫随任务存活；任务结束即从注册表移除，abort 之后天然失效。
    let _guard = registration;
    let mut finish_guard = StreamFinishGuard {
      app: app.clone(),
      request_id: request_id.clone(),
      settled: false,
    };
    let mut builder = client.request(method, &url).headers(headers);
    if let Some(bytes) = body {
      builder = builder.body(bytes);
    }
    let response = tokio::select! {
      _ = receiver.wait_for(|aborted| *aborted) => {
        finish_guard.mark_settled();
        return;
      }
      sent = builder.send() => {
        match sent {
          Ok(response) => response,
          Err(err) => {
            finish_guard.mark_settled();
            let _ = emit_stream_event(
              &app,
              &request_id,
              StreamEvent::Error {
                message: format_reqwest_error(&err),
              },
            );
            return;
          }
        }
      }
    };

    let status = response.status();
    let _ = emit_stream_event(
      &app,
      &request_id,
      StreamEvent::Headers {
        status: status.as_u16(),
        status_text: status_text(status),
        headers: header_map_to_hashmap(response.headers()),
      },
    );

    let mut byte_stream = response.bytes_stream();
    loop {
      tokio::select! {
        changed = receiver.changed() => {
          // 收到 abort 信号，或发送端被清理（任务已被外部移除）：终止上游读取。
          if changed.is_err() || *receiver.borrow() {
            finish_guard.mark_settled();
            break;
          }
        }
        next = byte_stream.next() => {
          match next {
            Some(Ok(bytes)) => {
              let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
              if emit_stream_event(&app, &request_id, StreamEvent::Chunk { data: encoded }).is_err() {
                finish_guard.mark_settled();
                break;
              }
            }
            Some(Err(err)) => {
              finish_guard.mark_settled();
              let _ = emit_stream_event(
                &app,
                &request_id,
                StreamEvent::Error { message: err.to_string() },
              );
              break;
            }
            None => {
              finish_guard.mark_settled();
              let _ = emit_stream_event(&app, &request_id, StreamEvent::End);
              break;
            }
          }
        }
      }
    }
  });

  Ok(request_id)
}

/// 主动取消流式请求：触发 abort 信号并立即清理任务表；幂等。
#[tauri::command]
pub(crate) fn native_http_stream_abort(request_id: String) -> Result<(), String> {
  let sender = ABORT_SENDERS
    .lock()
    .ok()
    .and_then(|mut map| map.remove(&request_id));
  if let Some(sender) = sender {
    // 即便接收端已退出也返回 Ok（watch 允许无接收者的 send）。
    let _ = sender.send(true);
  }
  Ok(())
}

/* ---------------------------------- 单元测试 ---------------------------------- */

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn url_protocol_validation_accepts_only_http_and_https() {
    assert!(is_safe_scheme("http://example.com/v1/models"));
    assert!(is_safe_scheme("https://example.com"));
    assert!(is_safe_scheme("HTTPS://EXAMPLE.COM"));
    assert_eq!(
      validate_url("  https://example.com/a?b=c  ").as_deref(),
      Ok("https://example.com/a?b=c")
    );

    for bad in [
      "",
      "   ",
      "file:///etc/passwd",
      "data:text/html,<script>1</script>",
      "javascript:alert(1)",
      "ftp://example.com/x",
      "//example.com/no-scheme",
      "ws://example.com/socket",
    ] {
      assert_eq!(
        validate_url(bad),
        Err(format!(
          "unsupported url scheme or empty url (only http/https allowed): {bad}"
        )),
        "should reject {bad:?}"
      );
    }
  }

  #[test]
  fn header_filtering_drops_unsafe_headers_and_keeps_safe_ones() {
    let mut raw = HashMap::new();
    raw.insert("host".to_string(), "evil.example".to_string());
    raw.insert("Origin".to_string(), "https://evil.example".to_string());
    raw.insert("REFERER".to_string(), "https://evil.example/page".to_string());
    raw.insert("content-length".to_string(), "999".to_string());
    raw.insert("Connection".to_string(), "keep-alive".to_string());
    raw.insert("authorization".to_string(), "Bearer sk-test".to_string());
    raw.insert("content-type".to_string(), "application/json".to_string());

    let filtered = filter_headers(&raw).expect("valid headers should pass");
    assert_eq!(filtered.len(), 2);
    assert_eq!(
      filtered.get("authorization").and_then(|v| v.to_str().ok()),
      Some("Bearer sk-test")
    );
    assert_eq!(
      filtered.get("content-type").and_then(|v| v.to_str().ok()),
      Some("application/json")
    );
    for blocked in BLOCKED_REQUEST_HEADERS {
      assert!(filtered.get(*blocked).is_none(), "{blocked} must be filtered");
    }
  }

  #[test]
  fn header_filtering_rejects_invalid_names_and_values() {
    let mut bad_name = HashMap::new();
    bad_name.insert("bad name".to_string(), "x".to_string());
    assert!(filter_headers(&bad_name).is_err());

    let mut bad_value = HashMap::new();
    bad_value.insert("x-custom".to_string(), "line\nbreak".to_string());
    assert!(filter_headers(&bad_value).is_err());
  }

  #[test]
  fn timeout_resolution_defaults_and_clamps() {
    assert_eq!(resolve_timeout_ms(None), 30_000);
    assert_eq!(resolve_timeout_ms(Some(15_000)), 15_000);
    assert_eq!(resolve_timeout_ms(Some(u64::MAX)), MAX_TIMEOUT_MS);
    assert_eq!(DEFAULT_TIMEOUT_MS, 30_000);
    assert_eq!(MAX_TIMEOUT_MS, 300_000);
  }

  #[test]
  fn redirect_budget_allows_at_most_five_hops() {
    assert_eq!(MAX_REDIRECTS, 5);
    for previous in 0..MAX_REDIRECTS {
      assert!(should_follow_redirect(previous));
    }
    assert!(!should_follow_redirect(MAX_REDIRECTS));
    assert!(!should_follow_redirect(MAX_REDIRECTS + 1));
    // 策略本身必须可构造，供客户端装配使用。
    let _policy = redirect_policy();
  }

  #[test]
  fn method_parsing_limits_to_safe_verbs() {
    assert_eq!(parse_method(None).unwrap(), reqwest::Method::GET);
    assert_eq!(parse_method(Some("post")).unwrap(), reqwest::Method::POST);
    assert_eq!(parse_method(Some(" Put ")).unwrap(), reqwest::Method::PUT);
    for bad in ["CONNECT", "TRACE", "get me", ""] {
      assert!(parse_method(Some(bad)).is_err(), "{bad:?} must be rejected");
    }
  }

  #[test]
  fn request_id_sanitization_enforces_safe_event_names() {
    assert_eq!(sanitize_request_id("abc-123_X.Y").as_deref(), Ok("abc-123_X.Y"));
    assert!(sanitize_request_id("").is_err());
    assert!(sanitize_request_id("bad id").is_err());
    assert!(sanitize_request_id("../escape").is_err());
    let long = "a".repeat(MAX_REQUEST_ID_LEN + 1);
    assert!(sanitize_request_id(&long).is_err());
    let max_ok = "a".repeat(MAX_REQUEST_ID_LEN);
    assert_eq!(sanitize_request_id(&max_ok).as_deref(), Ok(max_ok.as_str()));
  }

  #[test]
  fn body_encoding_parsing_defaults_to_utf8() {
    assert_eq!(BodyEncoding::parse(None), BodyEncoding::Utf8);
    assert_eq!(BodyEncoding::parse(Some("")), BodyEncoding::Utf8);
    assert_eq!(BodyEncoding::parse(Some("utf8")), BodyEncoding::Utf8);
    assert_eq!(BodyEncoding::parse(Some("UTF8")), BodyEncoding::Utf8);
    assert_eq!(BodyEncoding::parse(Some("base64")), BodyEncoding::Base64);
    assert_eq!(BodyEncoding::parse(Some(" BASE64 ")), BodyEncoding::Base64);
    // 未知值不报错，退回旧行为，避免旧前端被硬拦
    assert_eq!(BodyEncoding::parse(Some("hex")), BodyEncoding::Utf8);
    assert_eq!(BodyEncoding::Utf8.as_str(), "utf8");
    assert_eq!(BodyEncoding::Base64.as_str(), "base64");
  }

  #[test]
  fn binary_content_type_detection_covers_media_and_documents() {
    for ct in [
      "image/png",
      "image/jpeg; charset=binary",
      "IMAGE/WEBP",
      "audio/mpeg",
      "audio/wav; rate=24000",
      "video/mp4",
      "font/woff2",
      "application/octet-stream",
      "Application/PDF",
      "application/zip",
      "application/wasm",
    ] {
      assert!(is_binary_content_type(ct), "{ct:?} should be treated as binary");
    }
    for ct in [
      "",
      "   ",
      "application/json",
      "application/json; charset=utf-8",
      "application/problem+json",
      "text/plain; charset=utf-8",
      "text/event-stream",
      "application/x-ndjson",
      "text/html",
    ] {
      assert!(!is_binary_content_type(ct), "{ct:?} should be treated as text");
    }
  }

  #[test]
  fn response_body_encoding_keeps_text_and_base64_encodes_binary() {
    // 常规 JSON / 中文文本：保持 utf8，向后兼容旧前端
    let (body, encoding) = encode_response_body(br#"{"data":[{"id":"gpt-x"}]}"#, "application/json");
    assert_eq!(encoding, BodyEncoding::Utf8);
    assert_eq!(body, r#"{"data":[{"id":"gpt-x"}]}"#);

    let (body, encoding) = encode_response_body("你好，剧场".as_bytes(), "text/plain; charset=utf-8");
    assert_eq!(encoding, BodyEncoding::Utf8);
    assert_eq!(body, "你好，剧场");

    // 二进制：PNG 魔数 + 非法 UTF-8 字节，必须 base64 且可无损还原
    let png: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x10];
    let (body, encoding) = encode_response_body(png, "image/png");
    assert_eq!(encoding, BodyEncoding::Base64);
    let decoded = base64::engine::general_purpose::STANDARD
      .decode(body.as_bytes())
      .expect("base64 body must decode");
    assert_eq!(decoded, png);

    // 音频响应同样走 base64
    let audio: &[u8] = &[0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0xfe, 0xfb];
    let (_, encoding) = encode_response_body(audio, "audio/mpeg");
    assert_eq!(encoding, BodyEncoding::Base64);

    // 没有 Content-Type 时按字节合法性兜底：合法 UTF-8 仍是 utf8，非法则 base64
    let (body, encoding) = encode_response_body(b"plain", "");
    assert_eq!((body.as_str(), encoding), ("plain", BodyEncoding::Utf8));
    let (_, encoding) = encode_response_body(&[0xff, 0xfe, 0x00], "");
    assert_eq!(encoding, BodyEncoding::Base64);

    // 声明成二进制但内容其实是 JSON：仍按二进制处理，避免调用方误当文本解析
    let (body, encoding) = encode_response_body(b"{\"ok\":true}", "application/octet-stream");
    assert_eq!(encoding, BodyEncoding::Base64);
    assert_eq!(
      base64::engine::general_purpose::STANDARD
        .decode(body.as_bytes())
        .expect("decode"),
      b"{\"ok\":true}"
    );
  }

  #[test]
  fn request_body_encoding_decodes_base64_and_preserves_utf8() {
    assert_eq!(decode_request_body(None, BodyEncoding::Utf8), Ok(None));
    assert_eq!(decode_request_body(None, BodyEncoding::Base64), Ok(None));

    // 默认 utf8：按文本字节原样发送（含中文多字节）
    assert_eq!(
      decode_request_body(Some("{\"a\":\"你好\"}"), BodyEncoding::Utf8),
      Ok(Some("{\"a\":\"你好\"}".as_bytes().to_vec()))
    );

    // base64：二进制字节（含 0x00 / 0xff）逐字节还原
    let raw: Vec<u8> = vec![0x00, 0x01, 0x02, 0xff, 0x80, b'\r', b'\n'];
    let encoded = base64::engine::general_purpose::STANDARD.encode(&raw);
    assert_eq!(
      decode_request_body(Some(&encoded), BodyEncoding::Base64),
      Ok(Some(raw.clone()))
    );

    // 容忍折行/空白（部分实现按 76 列折行）
    let wrapped = format!("{}\r\n", encoded);
    assert_eq!(
      decode_request_body(Some(&wrapped), BodyEncoding::Base64),
      Ok(Some(raw))
    );

    // 非法 base64 直接报错，不静默发送坏请求
    let err = decode_request_body(Some("not-base64!!"), BodyEncoding::Base64);
    assert!(err.is_err(), "invalid base64 must be rejected");
    assert!(
      err.unwrap_err().starts_with("invalid base64 request body"),
      "error should be self-describing"
    );
  }

  #[test]
  fn body_encoding_roundtrip_is_byte_exact() {
    // 前端 FormData 打包后的字节流会这样往返：base64 请求 → 上游 → base64 响应
    let multipart: Vec<u8> = b"--boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.webm\"\r\n\r\n\x00\x01\xfe\xff\r\n--boundary--\r\n".to_vec();
    let encoded = base64::engine::general_purpose::STANDARD.encode(&multipart);
    let sent = decode_request_body(Some(&encoded), BodyEncoding::Base64)
      .expect("request body decode")
      .expect("body present");
    assert_eq!(sent, multipart);

    let (body, encoding) = encode_response_body(&sent, "multipart/form-data; boundary=boundary");
    // multipart 不在二进制白名单里，但字节非合法 UTF-8 → 仍应走 base64
    assert_eq!(encoding, BodyEncoding::Base64);
    let roundtrip = base64::engine::general_purpose::STANDARD
      .decode(body.as_bytes())
      .expect("response body decode");
    assert_eq!(roundtrip, multipart);
  }

  #[test]
  fn redirect_scheme_and_webpki_client_build_work_without_platform_verifier() {
    assert!(is_safe_redirect_scheme("http"));
    assert!(is_safe_redirect_scheme("https"));
    assert!(is_safe_redirect_scheme("HTTPS"));
    assert!(!is_safe_redirect_scheme("file"));
    assert!(!is_safe_redirect_scheme("javascript"));
    assert!(!is_safe_redirect_scheme(""));

    ensure_crypto_provider();
    let certs = webpki_root_certificates();
    assert!(certs.len() > 50, "webpki root bundle should contain CA certs");
    assert!(build_client(Duration::from_secs(10)).is_ok());
    assert!(build_stream_client().is_ok());
  }

  #[test]
  fn sort_addrs_places_ipv4_before_ipv6_while_preserving_both() {
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
    let mut addrs = vec![
      SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), 443),
      SocketAddr::new(IpAddr::V4(Ipv4Addr::new(47, 117, 173, 229)), 443),
      SocketAddr::new(IpAddr::V6(Ipv6Addr::new(0x2408, 0x4002, 0, 0, 0, 0, 0, 1)), 443),
      SocketAddr::new(IpAddr::V4(Ipv4Addr::new(8, 133, 255, 105)), 443),
    ];
    sort_addrs_ipv4_first(&mut addrs);
    assert_eq!(addrs.len(), 4);
    assert!(addrs[0].is_ipv4());
    assert!(addrs[1].is_ipv4());
    assert!(addrs[2].is_ipv6());
    assert!(addrs[3].is_ipv6());
  }
}
