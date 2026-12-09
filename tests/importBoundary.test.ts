import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_IMPORT_CHARS,
  parseImportFile,
  parseImportText,
  parseWorldbookFromDocument,
  readImportFile,
} from '../src/utils/importAssets.ts';
import { isPngBytes, parsePngCard } from '../src/utils/cardImport.ts';

test('importAssets: rejects empty, whitespace-only, and BOM-only inputs gracefully', () => {
  for (const input of ['', '   \n\t  ', '\uFEFF  \r\n']) {
    const res = parseImportText(input, 'empty.txt');
    assert.equal(res.stories.length, 0);
    assert.equal(res.characters.length, 0);
    assert.equal(res.worldbooks.length, 0);
    assert.ok(res.warnings.length >= 1);

    const wbRes = parseWorldbookFromDocument(input, 'empty.md');
    assert.equal(wbRes.worldbooks.length, 0);
    assert.ok(wbRes.warnings.length >= 1);
  }
});

test('importAssets: rejects documents exceeding 10MB limit without OOM', async () => {
  const oversized = 'A'.repeat(MAX_IMPORT_CHARS + 1);
  const res = parseImportText(oversized, 'huge.txt');
  assert.equal(res.stories.length, 0);
  assert.ok(res.warnings.some((w) => w.includes('10 MB')));

  const wbRes = parseWorldbookFromDocument(oversized, 'huge.md');
  assert.equal(wbRes.worldbooks.length, 0);
  assert.ok(wbRes.warnings.some((w) => w.includes('10 MB')));

  const fakeBigFile = new File([new Uint8Array(16)], 'huge.json', { type: 'application/json' });
  Object.defineProperty(fakeBigFile, 'size', { value: MAX_IMPORT_CHARS + 1024 });
  await assert.rejects(() => readImportFile(fakeBigFile, MAX_IMPORT_CHARS), /10 MB/);
  await assert.rejects(() => parseImportFile(fakeBigFile), /10 MB/);
});

test('importAssets: splits large multi-paragraph novel into bounded directive chunks', () => {
  const paragraph = '夜色如水，港口雾气弥漫，远处的灯塔每隔七秒闪烁一次微弱的琥珀色光芒。'.repeat(12);
  const doc = Array.from({ length: 40 }, (_, i) => `第${i + 1}段：${paragraph}`).join('\n\n');
  assert.ok(doc.length > 15_000);

  const res = parseImportText(doc, '雾港长篇.txt');
  assert.equal(res.stories.length, 1);
  const story = res.stories[0];
  assert.equal(story.title, '雾港长篇');
  assert.ok(story.messages.length > 3, `expected >3 chunks, got ${story.messages.length}`);
  for (const msg of story.messages) {
    assert.equal(msg.kind, 'directive');
    assert.ok(msg.content.length <= 3600, `chunk too large: ${msg.content.length}`);
  }
  assert.ok(res.warnings.some((w) => w.includes('自动拆分')));
});

test('importAssets: hard-splits ultra-long single line without newlines cleanly', () => {
  const singleLine = '这是一段完全没有换行的超长连续文本，用来测试单行边界切分是否稳定。'.repeat(700);
  assert.ok(singleLine.length > 20_000);

  const res = parseImportText(singleLine, 'single-line.txt');
  assert.equal(res.stories.length, 1);
  const msgs = res.stories[0].messages;
  assert.ok(msgs.length >= 5);
  for (const msg of msgs) {
    assert.ok(msg.content.length <= 3600);
  }
});

test('importAssets: caps extreme documents at 500 story chunks with truncation warning', () => {
  const para = '星语剧场边界测试段落内容，确保超大型文本导入不会阻塞主线程或耗尽存储配额。'.repeat(95);
  const hugeDoc = Array.from({ length: 550 }, (_, i) => `段落${i}：${para}`).join('\n\n');
  assert.ok(hugeDoc.length > 1_900_000 && hugeDoc.length < MAX_IMPORT_CHARS);

  const res = parseImportText(hugeDoc, 'super-long.txt');
  assert.equal(res.stories.length, 1);
  assert.equal(res.stories[0].messages.length, 500);
  assert.ok(res.warnings.some((w) => w.includes('500')));
});

test('importAssets: handles UTF-8 BOM and CRLF in JSON and Markdown imports', () => {
  const jsonWithBom = `\uFEFF{\r\n  "name": "BOM角色",\r\n  "personality": "冷静",\r\n  "firstMessage": "你好"\r\n}`;
  const charRes = parseImportText(jsonWithBom, 'bom.json');
  assert.equal(charRes.characters.length, 1);
  assert.equal(charRes.characters[0].name, 'BOM角色');

  const mdWithBom = `\uFEFF# 雾夜约定\r\n- 角色：林晚\r\n\r\n**林晚**\r\n你来了。\r\n\r\n**旅人**\r\n我来了。\r\n`;
  const mdRes = parseImportText(mdWithBom, 'story.md');
  assert.equal(mdRes.stories.length, 1);
  assert.equal(mdRes.stories[0].title, '雾夜约定');
  assert.equal(mdRes.stories[0].messages.length, 2);
});

test('importAssets: imports SillyTavern standalone Lorebook JSON with object-map entries', () => {
  const stLorebook = JSON.stringify({
    entries: {
      '0': {
        uid: 0,
        key: ['旧港', '灯塔'],
        comment: '旧港灯塔',
        content: '旧港灯塔建于1920年，每晚十点准时熄灯。',
        constant: false,
        order: 100,
      },
      '1': {
        uid: 1,
        key: ['规则'],
        comment: '雾夜规则',
        content: '起雾后不要回应陌生人的敲门声。',
        constant: true,
        order: 10,
      },
    },
  });

  const res = parseImportText(stLorebook, '雾港设定集.json');
  assert.equal(res.worldbooks.length, 1);
  assert.equal(res.worldbooks[0].name, '雾港设定集');
  assert.equal(res.worldbooks[0].entries.length, 2);
  assert.equal(res.worldbooks[0].entries[1].alwaysActive, true);
});

test('importAssets: parseWorldbookFromDocument splits Markdown headings and caps at 300 entries', () => {
  const sections = Array.from(
    { length: 320 },
    (_, i) => `## 地点 ${i + 1}：银星区第${i + 1}号街\n这里是第 ${i + 1} 号街的详细设定说明。`
  ).join('\n\n');

  const res = parseWorldbookFromDocument(sections, '银星世界设定.md');
  assert.equal(res.worldbooks.length, 1);
  assert.equal(res.worldbooks[0].name, '银星世界设定');
  assert.equal(res.worldbooks[0].entries.length, 300);
  assert.ok(res.warnings.some((w) => w.includes('300')));
});

test('importAssets: skips malformed records in array/backup JSON without crashing', () => {
  const mixed = JSON.stringify([
    null,
    42,
    { title: '无消息剧情', messages: [] },
    { name: '   ' },
    { name: '有效角色', personality: '温和' },
  ]);
  const res = parseImportText(mixed, 'mixed.json');
  assert.equal(res.characters.length, 1);
  assert.equal(res.characters[0].name, '有效角色');
  assert.ok(res.warnings.length >= 3);
});

test('cardImport: handles invalid, short, or corrupted PNG buffers gracefully', async () => {
  assert.equal(isPngBytes(new Uint8Array([0x89, 0x50])), false);
  const notPng = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])]);
  const r1 = await parsePngCard(notPng);
  assert.equal(r1.characters.length, 0);
  assert.ok(r1.warnings.length >= 1);

  // Valid PNG signature + truncated/corrupted chunk length
  const badPng = new Blob([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x7f, 0xff, 0xff, 0xff, 0x74, 0x45, 0x58, 0x74]),
  ]);
  const r2 = await parsePngCard(badPng);
  assert.equal(r2.characters.length, 0);
  assert.ok(r2.warnings.length >= 1);
});
