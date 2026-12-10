import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createLocalProxyMiddleware } from '../vite.config.ts';

function makeRequest(options: {
  method: string;
  url?: string;
  headers?: Record<string, string>;
  remoteAddress?: string;
  body?: string;
}): IncomingMessage {
  const req = Readable.from(options.body ? [Buffer.from(options.body)] : []) as IncomingMessage;
  Object.assign(req, {
    method: options.method,
    url: options.url ?? '/__llm_proxy/v1/chat/completions',
    headers: {
      host: 'localhost:5173',
      'x-target-base': 'https://api.example.com/v1',
      ...(options.headers ?? {}),
    },
  });
  Object.defineProperty(req, 'socket', {
    value: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
  });
  return req;
}

function makeResponse() {
  const result = {
    status: 0,
    headers: {} as Record<string, string>,
    body: '',
    writeHead(status: number, headers: Record<string, string>) {
      result.status = status;
      result.headers = headers;
      return this;
    },
    end(body?: string | Buffer) {
      result.body = body ? String(body) : '';
      return this;
    },
  };
  return { result, response: result as unknown as ServerResponse };
}

test('devProxy: rejects cross-origin browsers before forwarding credentials', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return new Response('unexpected');
  };
  try {
    const { result, response } = makeResponse();
    await createLocalProxyMiddleware()(
      makeRequest({ method: 'POST', headers: { origin: 'https://evil.example' }, body: '{}' }),
      response,
      () => undefined
    );
    assert.equal(result.status, 403);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('devProxy: blocks private targets and oversized bodies', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return new Response('unexpected');
  };
  try {
    const blockedTarget = makeResponse();
    await createLocalProxyMiddleware()(
      makeRequest({
        method: 'GET',
        headers: { 'x-target-base': 'http://169.254.169.254/latest' },
      }),
      blockedTarget.response,
      () => undefined
    );
    assert.equal(blockedTarget.result.status, 400);

    const oversized = makeResponse();
    await createLocalProxyMiddleware()(
      makeRequest({
        method: 'POST',
        headers: { origin: 'http://localhost:5173', 'content-length': String(33 * 1024 * 1024) },
        body: '{}',
      }),
      oversized.response,
      () => undefined
    );
    assert.equal(oversized.result.status, 413);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('devProxy: same-origin preflight succeeds and upstream redirects are not followed', async () => {
  const originalFetch = globalThis.fetch;
  let redirectMode = '';
  globalThis.fetch = async (_url, init) => {
    redirectMode = String(init?.redirect);
    return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:1234/admin' } });
  };
  try {
    const preflight = makeResponse();
    await createLocalProxyMiddleware()(
      makeRequest({ method: 'OPTIONS', headers: { origin: 'http://localhost:5173' } }),
      preflight.response,
      () => undefined
    );
    assert.equal(preflight.result.status, 204);
    assert.equal(preflight.result.headers['Access-Control-Allow-Origin'], 'http://localhost:5173');

    const actual = makeResponse();
    await createLocalProxyMiddleware()(
      makeRequest({ method: 'GET', headers: { origin: 'http://localhost:5173' } }),
      actual.response,
      () => undefined
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(redirectMode, 'manual');
    assert.equal(actual.result.status, 302);
    assert.equal(actual.result.headers['Referrer-Policy'], 'no-referrer');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
