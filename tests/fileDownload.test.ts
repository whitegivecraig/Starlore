import assert from 'node:assert/strict';
import test from 'node:test';
import {
  downloadBlob,
  downloadJsonFile,
  downloadTextFile,
  sanitizeDownloadFilename,
} from '../src/utils/fileDownload.ts';

interface FakeAnchor {
  tagName: string;
  href: string;
  download: string;
  rel: string;
  style: Record<string, string>;
  clicks: number;
  removed: boolean;
  click(): void;
  remove(): void;
}

interface MockDom {
  body: FakeAnchor[];
  anchors: FakeAnchor[];
  revoked: string[];
  createdBlobs: Blob[];
  restore(): void;
}

/** 用最小 DOM mock 顶替 document / URL 的静态方法，验证 <a> 的挂载、点击与摘除 */
function installMockDom(): MockDom {
  const body: FakeAnchor[] = [];
  const anchors: FakeAnchor[] = [];
  const revoked: string[] = [];
  const createdBlobs: Blob[] = [];
  let urlSeq = 0;

  const doc = {
    body: {
      appendChild(node: FakeAnchor) {
        body.push(node);
        return node;
      },
      removeChild(node: FakeAnchor) {
        const index = body.indexOf(node);
        if (index >= 0) body.splice(index, 1);
        return node;
      },
    },
    createElement(tag: string) {
      const anchor: FakeAnchor = {
        tagName: tag,
        href: '',
        download: '',
        rel: '',
        style: {},
        clicks: 0,
        removed: false,
        click() {
          anchor.clicks += 1;
        },
        remove() {
          anchor.removed = true;
          const index = body.indexOf(anchor);
          if (index >= 0) body.splice(index, 1);
        },
      };
      anchors.push(anchor);
      return anchor;
    },
  };

  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const hadDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  URL.createObjectURL = (blob: Blob) => {
    createdBlobs.push(blob);
    urlSeq += 1;
    return `blob:mock/${urlSeq}`;
  };
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };

  return {
    body,
    anchors,
    revoked,
    createdBlobs,
    restore() {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      if (hadDocument) Object.defineProperty(globalThis, 'document', hadDocument);
      else Reflect.deleteProperty(globalThis, 'document');
    },
  };
}

/** 捕获 setTimeout 调用，不真正等待定时器 */
function captureTimers(): { scheduled: Array<{ fn: () => void; ms: number }>; restore(): void } {
  const original = globalThis.setTimeout;
  const scheduled: Array<{ fn: () => void; ms: number }> = [];
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    scheduled.push({ fn, ms: ms ?? 0 });
    return 0 as unknown as ReturnType<typeof setTimeout>;
  }) as typeof globalThis.setTimeout;
  return {
    scheduled,
    restore() {
      globalThis.setTimeout = original;
    },
  };
}

const flush = (ms = 40) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test('文件名清洗：过滤跨平台非法字符与控制字符', () => {
  assert.equal(sanitizeDownloadFilename('a/b:c*d?e"f<g>h|i\\j'), 'a_b_c_d_e_f_g_h_i_j');
  assert.equal(sanitizeDownloadFilename('re\u0000port\u001f.md'), 're_port_.md');
  assert.equal(sanitizeDownloadFilename('  留白  '), '留白');
  assert.equal(sanitizeDownloadFilename('通配符*.md'), '通配符_.md');
});

test('文件名清洗：去掉结尾点号并把空名回退到默认值', () => {
  assert.equal(sanitizeDownloadFilename('backup...'), 'backup');
  assert.equal(sanitizeDownloadFilename(''), 'download');
  assert.equal(sanitizeDownloadFilename('   '), 'download');
  assert.equal(sanitizeDownloadFilename('', 'chat'), 'chat');
  assert.equal(sanitizeDownloadFilename('///', 'chat'), 'chat');
  assert.equal(sanitizeDownloadFilename('   ', '  '), 'download');
});

test('文件名清洗：超长文件名被截断到 120 字符以内', () => {
  const cleaned = sanitizeDownloadFilename(`${'x'.repeat(500)}.json`);
  assert.equal(cleaned.length, 120);
});

test('downloadBlob：挂载并摘除 <a> 节点，点击一次后节点不残留在 body', () => {
  const dom = installMockDom();
  const timers = captureTimers();
  try {
    downloadBlob(new Blob(['hello'], { type: 'text/plain' }), 'a/b:c.txt', { revokeDelayMs: 5 });
    assert.equal(dom.anchors.length, 1);
    const anchor = dom.anchors[0];
    assert.equal(anchor.tagName, 'a');
    assert.equal(anchor.href, 'blob:mock/1');
    assert.equal(anchor.download, 'a_b_c.txt');
    assert.equal(anchor.clicks, 1);
    assert.equal(anchor.removed, true);
    assert.deepEqual(dom.body, []);
    assert.deepEqual(dom.revoked, []);
  } finally {
    timers.restore();
    dom.restore();
  }
});

test('downloadBlob：点击后不同步 revoke，延迟定时器触发时才释放', async () => {
  const dom = installMockDom();
  try {
    downloadBlob(new Blob(['x']), 'late.txt', { revokeDelayMs: 5 });
    assert.deepEqual(dom.revoked, [], 'click 当场不允许同步回收 Blob URL');
    await flush();
    assert.deepEqual(dom.revoked, ['blob:mock/1'], '延迟到期后应精确回收同一个 URL');
  } finally {
    dom.restore();
  }
});

test('downloadBlob：默认延迟 10 秒，且回收只执行一次', () => {
  const dom = installMockDom();
  const timers = captureTimers();
  try {
    downloadBlob(new Blob(['x']), 'default.txt');
    assert.equal(timers.scheduled.length, 1);
    assert.equal(timers.scheduled[0].ms, 10_000);
    assert.deepEqual(dom.revoked, []);
    timers.scheduled[0].fn();
    assert.deepEqual(dom.revoked, ['blob:mock/1']);
  } finally {
    timers.restore();
    dom.restore();
  }
});

test('downloadBlob：无 document / createObjectURL 不可用时静默跳过而不抛错', () => {
  const hadDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Reflect.deleteProperty(globalThis, 'document');
  try {
    assert.doesNotThrow(() => downloadBlob(new Blob(['x']), 'no-dom.txt'));
  } finally {
    if (hadDocument) Object.defineProperty(globalThis, 'document', hadDocument);
  }
});

test('downloadBlob：createObjectURL 抛错也不阻断调用方（急救导出路径）', () => {
  const dom = installMockDom();
  const originalCreate = URL.createObjectURL;
  URL.createObjectURL = () => {
    throw new Error('boom');
  };
  try {
    assert.doesNotThrow(() => downloadBlob(new Blob(['x']), 'boom.txt'));
    assert.deepEqual(dom.revoked, []);
  } finally {
    URL.createObjectURL = originalCreate;
    dom.restore();
  }
});

test('downloadTextFile：按指定 mime 构造 Blob 并走统一下载', async () => {
  const dom = installMockDom();
  try {
    downloadTextFile('# 标题', 'chat/a.md', 'text/markdown;charset=utf-8');
    assert.equal(dom.anchors[0].download, 'chat_a.md');
    assert.equal(dom.createdBlobs.length, 1);
    assert.equal(dom.createdBlobs[0].type, 'text/markdown;charset=utf-8');
    assert.equal(await dom.createdBlobs[0].text(), '# 标题');
    assert.deepEqual(dom.revoked, []);
  } finally {
    dom.restore();
  }
});

test('downloadJsonFile：美化缩进后导出，非法值降级为空对象', async () => {
  const dom = installMockDom();
  try {
    downloadJsonFile({ a: 1 }, 'backup.json');
    assert.equal(dom.anchors[0].download, 'backup.json');
    assert.equal(dom.createdBlobs[0].type, 'application/json;charset=utf-8');
    assert.equal(await dom.createdBlobs[0].text(), JSON.stringify({ a: 1 }, null, 2));

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    assert.doesNotThrow(() => downloadJsonFile(circular, 'circular.json'));
    assert.equal(await dom.createdBlobs[1].text(), '{}');
  } finally {
    dom.restore();
  }
});