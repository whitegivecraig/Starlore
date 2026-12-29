import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRoomTransport,
  roomChannelErrorDetail,
  type RoomTransport,
} from '../src/utils/roomTransport.ts';
import { RelayHost } from '../src/utils/relayHost.ts';

const HTML_PAGE = '<!doctype html><html><head><title>星语剧场</title></head><body></body></html>';

/** 把任意响应体包成 Response，模拟中转（或指错地址后的 SPA 回退页） */
function fakeResponse(body: string, init: { status?: number; contentType?: string } = {}): Response {
  return new Response(body, {
    status: init.status ?? 200,
    headers: { 'Content-Type': init.contentType ?? 'text/html; charset=utf-8' },
  });
}

const jsonOk = (body: unknown) =>
  fakeResponse(JSON.stringify(body), { contentType: 'application/json; charset=utf-8' });

const KEY_STR = (() => {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i++) bytes[i] = 255 - i;
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
})();

test('房间传输：正常 JSON 响应下 put/get/listKeys 语义不变', async () => {
  const store = new Map<string, string>();
  const transport = createRoomTransport({
    baseUrl: 'https://relay.example.com',
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (init?.method === 'PUT') {
        const key = decodeURIComponent(url.split('/sync/')[1] || '');
        store.set(key, (JSON.parse(String(init.body)) as { payload: string }).payload);
        return jsonOk({ id: key, expiresAt: Date.now() + 1000 });
      }
      if (url.includes('/index?prefix=')) {
        const prefix = decodeURIComponent(url.split('/index?prefix=')[1]);
        return jsonOk({ ids: [...store.keys()].filter((k) => k.startsWith(prefix)) });
      }
      const key = decodeURIComponent(url.split('/sync/')[1] || '');
      const payload = store.get(key);
      if (payload === undefined) {
        return fakeResponse('Not found or expired', { status: 404, contentType: 'text/plain' });
      }
      return jsonOk({ payload });
    },
  });

  await transport.put('RROOM001', 'ciphertext-a');
  assert.equal(await transport.get('RROOM001'), 'ciphertext-a');
  await transport.put('RROOM001#u/p-guest', 'ciphertext-b');
  assert.deepEqual(await transport.listKeys('RROOM001#u/'), ['RROOM001#u/p-guest']);
  assert.equal(await transport.get('RNOEXIST'), null);
});

test('get：中转返回 HTML（200 + 网页）时报可操作的中文错误，而非 SyntaxError', async () => {
  const transport = createRoomTransport({
    baseUrl: 'https://wrong.example.com',
    fetchImpl: async () => fakeResponse(HTML_PAGE),
  });
  await assert.rejects(
    () => transport.get('RROOM001'),
    (err: Error) => {
      assert.match(err.message, /房间通道读取失败：中转地址返回了网页/);
      assert.doesNotMatch(err.message, /Unexpected token/i);
      assert.match(err.message, /设置 → 外观与系统 → 同步与关于 → 多端同步 → 同步中转服务/);
      return true;
    }
  );
});

test('listKeys：中转返回 HTML 时报可操作的中文错误', async () => {
  const transport = createRoomTransport({
    baseUrl: 'https://wrong.example.com',
    fetchImpl: async () => fakeResponse(HTML_PAGE),
  });
  await assert.rejects(
    () => transport.listKeys('RROOM001#u/'),
    (err: Error) => {
      assert.match(err.message, /房间成员列举失败：中转地址返回了网页/);
      assert.doesNotMatch(err.message, /Unexpected token/i);
      return true;
    }
  );
});

test('put：中转返回 HTML（200）也视为写入失败，避免假写成功', async () => {
  const transport = createRoomTransport({
    baseUrl: 'https://wrong.example.com',
    fetchImpl: async () => fakeResponse(HTML_PAGE),
  });
  await assert.rejects(
    () => transport.put('RROOM001', 'ciphertext'),
    (err: Error) => {
      assert.match(err.message, /房间通道写入失败：中转地址返回了网页/);
      return true;
    }
  );
});

test('get：声明是 JSON 但内容损坏时报「不是有效 JSON」', async () => {
  const transport = createRoomTransport({
    baseUrl: 'https://relay.example.com',
    fetchImpl: async () =>
      fakeResponse('{"payload": "truncated', { contentType: 'application/json' }),
  });
  await assert.rejects(
    () => transport.get('RBROKEN01'),
    (err: Error) => {
      assert.match(err.message, /不是有效 JSON/);
      return true;
    }
  );
});

test('put：HTTP 405 / 501 报出可读原因（不支持写入 PUT）', async () => {
  const transport = createRoomTransport({
    baseUrl: 'https://static.example.com',
    fetchImpl: async () =>
      fakeResponse('<html>405 Not Allowed</html>', { status: 405, contentType: 'text/html' }),
  });
  await assert.rejects(
    () => transport.put('RROOM001', 'ciphertext'),
    (err: Error) => {
      assert.match(err.message, /房间通道写入失败（HTTP 405）/);
      assert.match(err.message, /不支持写入（PUT）/);
      return true;
    }
  );
});

test('roomChannelErrorDetail：按状态码给出常见原因', () => {
  assert.match(roomChannelErrorDetail('房间通道写入', 501), /不支持写入（PUT）/);
  assert.match(roomChannelErrorDetail('房间通道读取', 404), /路径不存在/);
  assert.match(roomChannelErrorDetail('房间成员列举', 503), /上游异常/);
  assert.equal(roomChannelErrorDetail('房间通道读取', 500), '房间通道读取失败（HTTP 500）');
});

test('RelayHost：首次广播失败时 start() 抛出且不进入运行态（不假开播）', async () => {
  const badTransport: RoomTransport = {
    put: () => Promise.reject(new Error('房间通道写入失败：中转地址返回了网页')),
    get: () => Promise.resolve(null),
    listKeys: () => Promise.resolve([]),
  };
  const host = new RelayHost({
    roomId: 'RHOST001',
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport: badTransport,
  });
  await assert.rejects(() => host.start(), /中转地址返回了网页/);
  assert.equal(host.isClosed, false);
});
