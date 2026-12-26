#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
星语剧场 · 多端同步中转服务（自托管版，替代 Cloudflare Worker）

- 只存密文：客户端用 ChaCha20-Poly1305 端到端加密，密钥写在同步码里，
  服务端拿到的 payload 是 base64url 密文，无法解密。
- 接口与 workers/sync-worker.js 完全一致，前端不用区分：
    POST /sync          body {"payload": "<base64url>"} -> {"id","expiresAt"}
    GET  /sync/<id>                                  -> {"payload"}
- 默认 7 天过期，落盘为单个文件，过期后由后台清理线程删除。

环境变量：
    SYNC_DATA_DIR  数据目录（默认 /var/lib/starlore-sync）
    SYNC_PORT      监听端口（默认 8099，建议只监听 127.0.0.1 由 nginx 反代）
    SYNC_HOST      监听地址（默认 127.0.0.1）
    SYNC_TTL       有效期秒数（默认 7 天）
    SYNC_MAX       单包最大字节数（默认 12MB）
    PROXY_AUTH_TOKEN  LLM 代理访问令牌（使用 /llm-proxy 时必须配置）
    SYNC_ALLOWED_ORIGIN  允许的前端 Origin（公开部署建议显式配置）

兼容 Python 3.6+（服务器上是 3.6.8，所以没用 ThreadingHTTPServer 等高版本 API）。
"""

import ipaddress
import hmac
import json
import os
import random
import re
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn

DATA_DIR = os.environ.get('SYNC_DATA_DIR', '/var/lib/starlore-sync')
HOST = os.environ.get('SYNC_HOST', '127.0.0.1')
PORT = int(os.environ.get('PORT') or os.environ.get('SYNC_PORT') or '8099')
TTL = int(os.environ.get('SYNC_TTL', str(7 * 24 * 3600)))
ROOM_TTL = int(os.environ.get('SYNC_ROOM_TTL', str(12 * 3600)))
MAX_PAYLOAD = int(os.environ.get('SYNC_MAX', str(12 * 1024 * 1024)))
PREFIX = os.environ.get('SYNC_PREFIX', '/sync-relay').rstrip('/')
PROXY_AUTH_TOKEN = os.environ.get('PROXY_AUTH_TOKEN', '').strip()

ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
ID_RE = re.compile(r'^[A-Z0-9]{4,32}$')
# 房间命名空间：以 R 开头的通道键（房间快照 / 成员上行槽位），允许 `#u/<peerId>` 后缀
ROOM_KEY_RE = re.compile(r'^R[A-Za-z0-9_#./@-]{1,80}$')

CORS = {
    'Access-Control-Allow-Origin': os.environ.get('SYNC_ALLOWED_ORIGIN', '*'),
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Target-Base, X-Proxy-Token, x-api-key, anthropic-version, x-goog-api-key',
    'Access-Control-Max-Age': '86400',
    'X-Content-Type-Options': 'nosniff',
}


def _is_public_ip(ip_str):
    try:
        ip = ipaddress.ip_address(ip_str)
        return not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast)
    except ValueError:
        return False


def is_allowed_upstream(raw_url):
    try:
        parsed = urllib.parse.urlparse(raw_url)
    except Exception:
        return False
    if parsed.scheme not in ('http', 'https'):
        return False
    # 禁止内嵌凭据（会跟进 URL / 日志）、查询参数与锚点（拼接子路径时会错位）
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        return False
    host = (parsed.hostname or '').lower()
    if not host or host in ('localhost', '0.0.0.0') or host.endswith('.local') or host.endswith('.internal'):
        return False
    try:
        ipaddress.ip_address(host)
        return _is_public_ip(host)
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, None)
        return bool(infos) and all(_is_public_ip(info[4][0]) for info in infos)
    except OSError:
        return False


def is_safe_sub_path(sub_path):
    """只接受单斜杠开头的干净子路径；解码后含 .. / 反斜杠 / 协议相对地址一律拒绝。"""
    if not sub_path.startswith('/') or sub_path.startswith('//'):
        return False
    try:
        decoded = urllib.parse.unquote(sub_path)
    except Exception:
        return False
    if decoded.startswith('//') or '\\' in decoded:
        return False
    return '..' not in decoded.split('/')


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_NO_REDIRECT_OPENER = urllib.request.build_opener(_NoRedirect)


def ensure_data_dir():
    if not os.path.isdir(DATA_DIR):
        os.makedirs(DATA_DIR)


def ttl_for_key(key):
    if key and key.startswith('R') and '#d/' not in key:
        return ROOM_TTL
    return TTL


def expire_at_path(path, key=None):
    try:
        if key is None:
            name = os.path.basename(path)
            if name.endswith('.json'):
                key = urllib.parse.unquote(name[:-len('.json')])
        return os.path.getmtime(path) + ttl_for_key(key)
    except OSError:
        return 0


def cleanup_once():
    """删掉过期文件；顺手清掉写了一半的临时文件"""
    now = time.time()
    try:
        names = os.listdir(DATA_DIR)
    except OSError:
        return
    for name in names:
        path = os.path.join(DATA_DIR, name)
        try:
            if name.endswith('.tmp'):
                if now - os.path.getmtime(path) > 600:
                    os.remove(path)
                continue
            if now > expire_at_path(path):
                os.remove(path)
        except OSError:
            pass


def cleanup_loop():
    while True:
        time.sleep(3600)
        cleanup_once()


def strip_prefix(path):
    if PREFIX and path.startswith(PREFIX):
        rest = path[len(PREFIX):]
        return rest or '/'
    return path


def storage_name(key):
    """逻辑键 -> 文件名：键里允许出现 '/'（成员槽位 R<房间>#u/<peerId>），
    直接当路径会写到不存在的子目录里（500）。百分号编码成安全文件名，
    且对旧数据向后兼容（纯字母数字键编码后不变）。"""
    return urllib.parse.quote(key, safe='')


class SyncHandler(BaseHTTPRequestHandler):
    server_version = 'StarloreSync/1.0'
    protocol_version = 'HTTP/1.1'

    # ---- 基础工具 ----------------------------------------------------
    def log_message(self, fmt, *args):
        # 只记一行摘要，避免刷爆 journald
        print('%s - %s' % (self.address_string(), fmt % args), flush=True)

    def send_json(self, body, status=200):
        raw = json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.send_header('Cache-Control', 'no-store')
        for key, value in CORS.items():
            self.send_header(key, value)
        self.end_headers()
        try:
            self.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def send_empty(self, status=204):
        self.send_response(status)
        for key, value in CORS.items():
            self.send_header(key, value)
        self.send_header('Content-Length', '0')
        self.end_headers()

    def drain_body(self):
        """校验失败要提前返回时先吞掉未读请求体，否则 HTTP/1.1 keep-alive
        连接上的剩余字节会让下一个请求解析错位（浏览器复用连接时必然踩到）。"""
        try:
            length = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            self.close_connection = True
            return
        if length > 0:
            try:
                self.rfile.read(length)
            except (OSError, ValueError):
                self.close_connection = True

    def handle_llm_proxy(self, method):
        if not PROXY_AUTH_TOKEN:
            self.send_json({'error': 'Proxy disabled: configure PROXY_AUTH_TOKEN'}, 503)
            return
        token = (self.headers.get('X-Proxy-Token') or '').strip()
        if not hmac.compare_digest(token, PROXY_AUTH_TOKEN):
            self.send_json({'error': 'Unauthorized proxy request'}, 401)
            return

        target_base = (self.headers.get('X-Target-Base') or '').strip().rstrip('/')
        if not is_allowed_upstream(target_base):
            self.send_json({'error': 'Invalid or disallowed X-Target-Base'}, 400)
            return

        raw_path = strip_prefix(self.path)
        idx = raw_path.find('/llm-proxy')
        sub_path = raw_path[idx + len('/llm-proxy'):] if idx >= 0 else '/'
        if not sub_path.startswith('/'):
            sub_path = '/' + sub_path
        if not is_safe_sub_path(sub_path):
            self.drain_body()
            self.send_json({'error': 'Invalid proxy path'}, 400)
            return
        target_url = target_base + sub_path

        body = None
        if method == 'POST':
            try:
                length = int(self.headers.get('Content-Length') or 0)
            except ValueError:
                self.send_json({'error': 'Invalid Content-Length'}, 400)
                return
            if length > MAX_PAYLOAD * 2:
                self.close_connection = True
                self.send_json({'error': 'Payload too large'}, 413)
                return
            body = self.rfile.read(length) if length > 0 else b''

        req_headers = {}
        for key in ('Authorization', 'Content-Type', 'Accept'):
            val = self.headers.get(key)
            if val:
                req_headers[key] = val

        req = urllib.request.Request(target_url, data=body, headers=req_headers, method=method)
        try:
            resp = _NO_REDIRECT_OPENER.open(req, timeout=120)
        except urllib.error.HTTPError as exc:
            resp = exc
        except Exception as exc:
            self.send_json({'error': 'Upstream request failed: %s' % exc}, 502)
            return

        try:
            status = getattr(resp, 'status', 200)
            self.send_response(status)
            content_type = resp.headers.get('Content-Type') or 'application/json'
            self.send_header('Content-Type', content_type)
            for key, value in CORS.items():
                self.send_header(key, value)
            if 'text/event-stream' in content_type.lower():
                self.send_header('Cache-Control', 'no-cache')
                self.close_connection = True
            self.end_headers()
            while True:
                chunk = resp.read(4096)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            try:
                resp.close()
            except Exception:
                pass

    # ---- 路由 --------------------------------------------------------
    def do_OPTIONS(self):
        self.send_empty(204)

    def do_GET(self):
        path = strip_prefix(self.path.split('?', 1)[0].rstrip('/')) or '/'
        if path == '/llm-proxy' or path.startswith('/llm-proxy/'):
            self.handle_llm_proxy('GET')
            return
        # 前缀列举：host 用 ?prefix=R<roomId>#u/ 发现已加入的成员槽位
        if path == '/index':
            query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            prefix = (query.get('prefix') or [''])[0].strip()
            if not prefix or len(prefix) > 96 or not ROOM_KEY_RE.match(prefix):
                self.send_json({'error': 'Invalid prefix'}, 400)
                return
            ids = []
            quoted_prefix = urllib.parse.quote(prefix, safe='')
            try:
                names = os.listdir(DATA_DIR)
            except OSError:
                names = []
            for name in names:
                if not name.endswith('.json'):
                    continue
                key = urllib.parse.unquote(name[:-len('.json')])
                if not key.startswith(prefix):
                    continue
                if time.time() <= expire_at_path(os.path.join(DATA_DIR, name)):
                    ids.append(key)
            self.send_json({'ids': ids})
            return
        if not path.startswith('/sync/'):
            self.send_json({'ok': True, 'service': 'starlore-sync-relay', 'ttl': TTL, 'roomTtl': ROOM_TTL})
            return

        sync_id = urllib.parse.unquote(path[len('/sync/'):]).strip()
        if not (ID_RE.match(sync_id) or ROOM_KEY_RE.match(sync_id)):
            self.send_json({'error': 'Invalid id'}, 400)
            return

        file_path = os.path.join(DATA_DIR, storage_name(sync_id) + '.json')
        if not os.path.isfile(file_path):
            self.send_json({'error': 'Not found or expired'}, 404)
            return
        if time.time() > expire_at_path(file_path):
            try:
                os.remove(file_path)
            except OSError:
                pass
            self.send_json({'error': 'Not found or expired'}, 404)
            return

        try:
            with open(file_path, 'r', encoding='utf-8') as handle:
                payload = handle.read()
        except OSError:
            self.send_json({'error': 'Read failed'}, 500)
            return

        self.send_json({'payload': payload})

    def do_PUT(self):
        """房间通道覆盖写：host/成员用同一键反复发布快照与上行槽位。"""
        path = strip_prefix(self.path.split('?', 1)[0].rstrip('/')) or '/'
        if not path.startswith('/sync/'):
            self.send_json({'error': 'Not found'}, 404)
            return

        sync_id = urllib.parse.unquote(path[len('/sync/'):]).strip()
        if not ROOM_KEY_RE.match(sync_id):
            self.drain_body()
            self.send_json({'error': 'Invalid room key'}, 400)
            return

        try:
            length = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            self.send_json({'error': 'Invalid Content-Length'}, 400)
            return
        if length <= 0:
            self.close_connection = True
            self.send_json({'error': 'Empty body'}, 400)
            return
        if length > MAX_PAYLOAD * 2:
            self.close_connection = True
            self.send_json({'error': 'Payload too large'}, 413)
            return

        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode('utf-8'))
        except (ValueError, UnicodeDecodeError):
            self.send_json({'error': 'Invalid JSON'}, 400)
            return

        payload = data.get('payload') if isinstance(data, dict) else None
        if not isinstance(payload, str) or not payload:
            self.send_json({'error': 'Payload missing'}, 400)
            return
        if len(payload) > MAX_PAYLOAD:
            self.send_json({'error': 'Payload too large'}, 413)
            return

        tmp_path = os.path.join(
            DATA_DIR,
            '%s.%d.%d.tmp' % (storage_name(sync_id), threading.get_ident(), random.randint(0, 999999))
        )
        file_path = os.path.join(DATA_DIR, storage_name(sync_id) + '.json')
        try:
            with open(tmp_path, 'w', encoding='utf-8') as handle:
                handle.write(payload)
            os.replace(tmp_path, file_path)
        except OSError as exc:
            self.send_json({'error': 'Store failed: %s' % exc}, 500)
            return

        ttl = ttl_for_key(sync_id)
        if random.random() < 0.02:
            threading.Thread(target=cleanup_once).start()

        self.send_json({'id': sync_id, 'expiresAt': int((time.time() + ttl) * 1000)}, 200)

    def do_POST(self):
        path = strip_prefix(self.path.split('?', 1)[0].rstrip('/')) or '/'
        if path == '/llm-proxy' or path.startswith('/llm-proxy/'):
            self.handle_llm_proxy('POST')
            return
        if path != '/sync':
            self.drain_body()
            self.send_json({'error': 'Not found'}, 404)
            return

        try:
            length = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            self.send_json({'error': 'Invalid Content-Length'}, 400)
            return
        if length <= 0:
            self.close_connection = True
            self.send_json({'error': 'Empty body'}, 400)
            return
        if length > MAX_PAYLOAD * 2:
            # 不读超大 body，直接断开，避免和 keep-alive 的剩余字节错位
            self.close_connection = True
            self.send_json({'error': 'Payload too large'}, 413)
            return

        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode('utf-8'))
        except (ValueError, UnicodeDecodeError):
            self.send_json({'error': 'Invalid JSON'}, 400)
            return

        payload = data.get('payload') if isinstance(data, dict) else None
        if not isinstance(payload, str) or not payload:
            self.send_json({'error': 'Payload missing'}, 400)
            return
        if len(payload) > MAX_PAYLOAD:
            self.send_json({'error': 'Payload too large'}, 413)
            return

        sync_id = ''.join(random.choice(ID_ALPHABET) for _ in range(8))
        tmp_path = os.path.join(
            DATA_DIR,
            '%s.%d.%d.tmp' % (storage_name(sync_id), threading.get_ident(), random.randint(0, 999999))
        )
        file_path = os.path.join(DATA_DIR, storage_name(sync_id) + '.json')
        try:
            with open(tmp_path, 'w', encoding='utf-8') as handle:
                handle.write(payload)
            os.replace(tmp_path, file_path)
        except OSError as exc:
            self.send_json({'error': 'Store failed: %s' % exc}, 500)
            return

        if random.random() < 0.05:
            threading.Thread(target=cleanup_once).start()

        self.send_json({'id': sync_id, 'expiresAt': int((time.time() + TTL) * 1000)}, 201)


class ThreadedHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    ensure_data_dir()
    cleanup_once()
    threading.Thread(target=cleanup_loop, daemon=True).start()
    server = ThreadedHTTPServer((HOST, PORT), SyncHandler)
    print('starlore sync relay listening on %s:%d (data=%s, ttl=%ds)' % (HOST, PORT, DATA_DIR, TTL), flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
