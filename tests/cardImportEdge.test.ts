import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';

import {
  characterBookToWorldbook,
  isPngBytes,
  looksLikePngFile,
  parsePngCard,
  parseTavernCardJson,
} from '../src/utils/cardImport.ts';
import { parseImportFile } from '../src/utils/importAssets.ts';

/**
 * 角色卡导入边界矩阵。
 *
 * 角色卡是「用户从第三方下载、卡作者用什么工具写都不一定」的输入：PNG 文本块可能被
 * 别的软件重写坏、JSON 可能只有一半字段、character_book 里的关键词数组可能是字符串甚至
 * 数字。导入失败最多是「这张卡没导进来」，绝不能是「点了导入整个应用崩掉」，所以这里
 * 全部按「脏数据必须给出可读提示」来断言。
 *
 * PNG 解析依赖 FileReader / Image（读头像用），Node 里没有，测试内用最小替身补齐。
 */

/* ── 测试替身 ─────────────────────────────────────────────── */

class FakeFileReader {
  result: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;

  readAsDataURL(blob: Blob): void {
    void blob.arrayBuffer().then((buffer) => {
      this.result = `data:image/png;base64,${Buffer.from(buffer).toString('base64')}`;
      this.onload?.();
    });
  }
}

/** 声称任何图片都是 64×48，走 shrinkAvatar 的「不用重编码」快路径 */
class FakeImage {
  width = 0;
  height = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;

  set src(_value: string) {
    this.width = 64;
    this.height = 48;
    queueMicrotask(() => this.onload?.());
  }
}

const fakeGlobals = globalThis as unknown as { FileReader?: unknown; Image?: unknown };

async function withFakeDom<T>(run: () => Promise<T>): Promise<T> {
  const realReader = fakeGlobals.FileReader;
  const realImage = fakeGlobals.Image;
  fakeGlobals.FileReader = FakeFileReader;
  fakeGlobals.Image = FakeImage;
  try {
    return await run();
  } finally {
    fakeGlobals.FileReader = realReader;
    fakeGlobals.Image = realImage;
  }
}

/* ── PNG 构造工具（CRC 由解析器忽略，填 0 即可） ─────────── */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type: string, data: Buffer, declaredLength?: number): Buffer {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(declaredLength ?? data.length, 0);
  return Buffer.concat([header, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}

function buildPng(chunks: Buffer[]): Buffer {
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', Buffer.alloc(13)),
    ...chunks,
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** tEXt：keyword\0text，按 PNG 规范是 Latin-1（SillyTavern 写的是 base64，纯 ASCII） */
function textChunk(keyword: string, text: string): Buffer {
  return pngChunk(
    'tEXt',
    Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'latin1')])
  );
}

function itxtChunk(keyword: string, text: string, compressed = false): Buffer {
  const body = Buffer.concat([
    Buffer.from(keyword, 'latin1'),
    Buffer.from([0, compressed ? 1 : 0, 0]),
    Buffer.from('zh', 'latin1'),
    Buffer.from([0]),
    Buffer.from('卡数据', 'utf8'),
    Buffer.from([0]),
    compressed ? zlib.deflateSync(Buffer.from(text, 'utf8')) : Buffer.from(text, 'utf8'),
  ]);
  return pngChunk('iTXt', body);
}

function ztxtChunk(keyword: string, text: string): Buffer {
  return pngChunk(
    'zTXt',
    Buffer.concat([
      Buffer.from(keyword, 'latin1'),
      Buffer.from([0, 0]),
      zlib.deflateSync(Buffer.from(text, 'latin1')),
    ])
  );
}

const encodePayload = (value: unknown): string =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64');

const pngCard = (chunks: Buffer[]): Buffer => buildPng(chunks);

async function parsePng(bytes: Uint8Array | Buffer) {
  return withFakeDom(() => parsePngCard(new Blob([bytes])));
}

/* ── PNG 块解析 ───────────────────────────────────────────── */

test('cardImport: PNG signature detection rejects short or foreign buffers', () => {
  assert.equal(isPngBytes(new Uint8Array(0)), false);
  assert.equal(isPngBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), false);
  // 7 字节：只差最后一个 0x0a，不能被当成 PNG
  assert.equal(isPngBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a])), false);
  assert.equal(isPngBytes(new Uint8Array(PNG_SIGNATURE)), true);
  // 后续内容不参与判断
  assert.equal(isPngBytes(Buffer.concat([PNG_SIGNATURE, Buffer.alloc(64, 7)])), true);

  const wrongSignature = Buffer.from(PNG_SIGNATURE);
  wrongSignature[1] = 0x00;
  assert.equal(isPngBytes(wrongSignature), false);
});

test('cardImport: PNG detection by filename only trusts a .png extension', () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  assert.equal(looksLikePngFile(new File([bytes], 'card.png')), true);
  assert.equal(looksLikePngFile(new File([bytes], 'CARD.PNG')), true);
  assert.equal(looksLikePngFile(new File([bytes], 'card.png.png')), true);
  assert.equal(looksLikePngFile(new File([bytes], 'card.jpg')), false);
  assert.equal(looksLikePngFile(new File([bytes], 'card.png.txt')), false);
  // 不是 File、没有 name 的 Blob 一律当非 PNG，避免把二进制当文本读
  assert.equal(looksLikePngFile(new Blob([bytes])), false);
});

test('cardImport: a legal V2 tEXt chara block maps into a complete character', async () => {
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: '  林晚  ',
      description: '雾港的守灯人。她记得每一艘船的名字。',
      personality: '冷淡',
      scenario: '深夜的灯塔',
      first_mes: '你来了。',
      mes_example: '{{char}}: 别站在灯下。',
      alternate_greetings: ['雾又起了。', '灯该换了。'],
      tags: ['港城', '悬疑'],
      creator_notes: '作者备注',
      system_prompt: '保持冷淡',
      post_history_instructions: '别忘了时间设定',
      character_book: {
        name: '雾港设定',
        entries: [{ keys: ['旧港'], content: '旧港灯塔建于 1920 年。' }],
      },
    },
  };

  const result = await parsePng(pngCard([textChunk('chara', encodePayload(card))]));
  assert.equal(result.characters.length, 1);
  assert.deepEqual(result.warnings, ['林晚：已保留 2 条备用开场白']);

  const character = result.characters[0];
  assert.equal(character.name, '林晚', '名字两侧空白要清掉');
  assert.equal(character.tagline, '雾港的守灯人', '列表副标题取描述的第一句');
  assert.equal(character.personality, '雾港的守灯人。她记得每一艘船的名字。\n\n性格：冷淡');
  assert.equal(character.scenario, '深夜的灯塔');
  assert.equal(character.firstMessage, '你来了。');
  assert.equal(character.exampleDialogue, '{{char}}: 别站在灯下。');
  assert.equal(character.systemPrompt, '保持冷淡');
  assert.equal(character.authorNote, '别忘了时间设定');
  assert.deepEqual(character.alternateGreetings, ['雾又起了。', '灯该换了。']);
  assert.deepEqual(character.tags, ['港城', '悬疑']);
  assert.equal(character.creatorNotes, '作者备注');
  assert.equal(character.worldbookId, undefined, 'id 由 store 侧建卡时回填');
  assert.ok(character.avatar.startsWith('data:image/png;base64,'), 'PNG 本身作为头像');

  assert.equal(character.attachWorldbook?.name, '雾港设定');
  assert.equal(character.attachWorldbook?.entries.length, 1);
});

test('cardImport: the ccv3 block wins when a PNG carries both chara and ccv3', async () => {
  const v2 = encodePayload({ spec: 'chara_card_v2', data: { name: '旧版卡', first_mes: 'v2' } });
  const v3 = encodePayload({ spec: 'chara_card_v3', data: { name: '新版卡', first_mes: 'v3' } });

  const result = await parsePng(pngCard([textChunk('chara', v2), textChunk('ccv3', v3)]));
  assert.equal(result.characters.length, 1);
  assert.equal(result.characters[0].name, '新版卡');
  assert.equal(result.characters[0].firstMessage, 'v3');
});

test('cardImport: corrupted base64 inside chara becomes a readable warning', async () => {
  // 完全不是 base64 的字符：atob 抛错被吞掉，随后 JSON.parse('') 失败
  const broken = await parsePng(pngCard([textChunk('chara', '@@@ not base64 @@@')]));
  assert.equal(broken.characters.length, 0);
  assert.deepEqual(broken.warnings, ['PNG 里的角色卡数据不是合法 JSON，可能已损坏']);

  // base64 合法但内容是半截 JSON（下载中断 / 写卡工具崩溃）
  const truncatedJson = Buffer.from('{"name":"半截","first_mes":"x', 'utf8').toString('base64');
  const truncated = await parsePng(pngCard([textChunk('chara', truncatedJson)]));
  assert.equal(truncated.characters.length, 0);
  assert.equal(truncated.warnings.length, 1);

  // 只有空白：decodeCardPayload 返回空串，同样落到 JSON 解析失败
  const blank = await parsePng(pngCard([textChunk('chara', '   ')]));
  assert.equal(blank.characters.length, 0);
  assert.deepEqual(blank.warnings, ['PNG 里的角色卡数据不是合法 JSON，可能已损坏']);
});

test('cardImport: a normal PNG without chara / ccv3 is rejected with a clear reason', async () => {
  const plain = await parsePng(pngCard([]));
  assert.equal(plain.characters.length, 0);
  assert.deepEqual(plain.warnings, ['这张 PNG 里没有角色卡数据（缺少 chara / ccv3 文本块）']);

  // 只有无关文本块（作者、软件名）时也不能误判
  const unrelated = await parsePng(
    pngCard([textChunk('Software', 'NovelAI'), textChunk('Comment', 'generated')])
  );
  assert.equal(unrelated.characters.length, 0);
  assert.equal(unrelated.warnings.length, 1);

  // keyword 为空（块以 \0 开头）时 indexOf(0) === 0，直接跳过而不是读到脏文本
  const emptyKeyword = await parsePng(pngCard([pngChunk('tEXt', Buffer.from('\u0000abc', 'latin1'))]));
  assert.equal(emptyKeyword.characters.length, 0);
  assert.equal(emptyKeyword.warnings.length, 1);
});

test('cardImport: lying chunk lengths break out instead of allocating gigabytes', async () => {
  // 长度字段写着 4GB：解析器必须在 subarray 之前判越界，否则一次性申请内存就 OOM
  const hugeLength = Buffer.concat([
    PNG_SIGNATURE,
    Buffer.from([0xff, 0xff, 0xff, 0xff]),
    Buffer.from('tEXt', 'latin1'),
    Buffer.from('chara\u0000abcdef', 'latin1'),
  ]);
  const huge = await parsePng(hugeLength);
  assert.equal(huge.characters.length, 0);
  assert.deepEqual(huge.warnings, ['这张 PNG 里没有角色卡数据（缺少 chara / ccv3 文本块）']);

  // 长度 0x7FFFFFFF 同样只是越界，不是「读到文件尾为止」
  const bigLength = Buffer.concat([
    PNG_SIGNATURE,
    Buffer.from([0x7f, 0xff, 0xff, 0xff]),
    Buffer.from('tEXt', 'latin1'),
    Buffer.alloc(16),
  ]);
  assert.equal((await parsePng(bigLength)).characters.length, 0);

  // 长度比剩余字节多一点：不能把后面的 CRC / IEND 当成数据切进去
  const overrun = Buffer.concat([
    PNG_SIGNATURE,
    Buffer.from([0x00, 0x00, 0x00, 0x64]),
    Buffer.from('tEXt', 'latin1'),
    Buffer.from('chara\u0000short', 'latin1'),
  ]);
  const overrunResult = await parsePng(overrun);
  assert.equal(overrunResult.characters.length, 0);
  assert.equal(overrunResult.warnings.length, 1);

  // 连 chunk 头都没读完（只有签名 + 4 字节长度）
  const cutHeader = Buffer.concat([PNG_SIGNATURE, Buffer.from([0x00, 0x00, 0x00, 0x10])]);
  assert.equal((await parsePng(cutHeader)).characters.length, 0);

  // 签名正确但内容是乱码字节
  assert.equal((await parsePng(Buffer.concat([PNG_SIGNATURE, Buffer.alloc(32, 0xab)]))).characters.length, 0);
});

test('cardImport: non-PNG bytes and empty blobs are rejected without throwing', async () => {
  const garbage = await parsePng(Buffer.from('这不是一张 PNG，只是一段文本'));
  assert.equal(garbage.characters.length, 0);
  assert.deepEqual(garbage.warnings, ['这张 PNG 里没有角色卡数据（缺少 chara / ccv3 文本块）']);

  const empty = await parsePng(new Uint8Array(0));
  assert.equal(empty.characters.length, 0);
  assert.equal(empty.warnings.length, 1);
});

test('cardImport: iTXt blocks work both uncompressed and deflate-compressed', async () => {
  const payload = encodePayload({ name: 'iTXt 卡', first_mes: 'hi' });

  const raw = await parsePng(pngCard([itxtChunk('chara', payload, false)]));
  assert.equal(raw.characters[0]?.name, 'iTXt 卡');

  const compressed = await parsePng(pngCard([itxtChunk('chara', payload, true)]));
  assert.equal(compressed.characters[0]?.name, 'iTXt 卡');
});

test('cardImport: zTXt blocks work, and a missing DecompressionStream degrades quietly', async () => {
  const payload = encodePayload({ name: 'zTXt 卡', first_mes: 'hi' });

  const compressed = await parsePng(pngCard([ztxtChunk('chara', payload)]));
  assert.equal(compressed.characters[0]?.name, 'zTXt 卡');

  // 老 WebView / 关闭压缩支持的运行时：拿不到文本就当作没有卡数据，不能崩
  const realDecompression = (globalThis as unknown as { DecompressionStream?: unknown })
    .DecompressionStream;
  (globalThis as unknown as { DecompressionStream?: unknown }).DecompressionStream = undefined;
  try {
    const degraded = await parsePng(pngCard([ztxtChunk('chara', payload)]));
    assert.equal(degraded.characters.length, 0);
    assert.deepEqual(degraded.warnings, ['这张 PNG 里没有角色卡数据（缺少 chara / ccv3 文本块）']);
  } finally {
    (globalThis as unknown as { DecompressionStream?: unknown }).DecompressionStream =
      realDecompression;
  }
});

test('cardImport: base64 payload tolerates line breaks and the url-safe alphabet', async () => {
  const payload = encodePayload({
    name: '换行卡',
    first_mes: '你来了。',
    description: '把 base64 折行、或写成 url-safe 字符集的工具不少见。',
  });
  // 20 字符一折行 + 把 +/ 换成 -_（部分工具的输出风格）
  const folded = payload.replace(/\+/g, '-').replace(/\//g, '_').replace(/(.{20})/g, '$1\n');

  const result = await parsePng(pngCard([textChunk('chara', folded)]));
  assert.equal(result.characters.length, 1);
  assert.equal(result.characters[0].name, '换行卡');
});

test('cardImport: plaintext JSON in tEXt is decoded as Latin-1, so Chinese names garble', async () => {
  // 少数写卡工具把「明文 JSON」直接按 UTF-8 塞进 tEXt；PNG 规范里 tEXt 是 Latin-1，
  // 于是中文名会变成乱码。JSON 结构本身是 ASCII，所以仍能导入，只是名字不可读。
  const json = JSON.stringify({ name: '明文卡', first_mes: '你好' });
  const utf8TextChunk = pngChunk(
    'tEXt',
    Buffer.concat([Buffer.from('chara', 'latin1'), Buffer.from([0]), Buffer.from(json, 'utf8')])
  );

  const result = await parsePng(pngCard([utf8TextChunk]));
  assert.equal(result.characters.length, 1, '结构没坏，只是编码错了');
  // 注意 TextDecoder 的 'latin1' 实际按 windows-1252 解码，与 Buffer.toString('latin1') 不同
  const asLatin1 = (text: string) => new TextDecoder('latin1').decode(Buffer.from(text, 'utf8'));
  assert.equal(result.characters[0].name, asLatin1('明文卡'));
  assert.equal(result.characters[0].name, 'æ˜Žæ–‡å\u008D¡');
  assert.equal(result.characters[0].firstMessage, asLatin1('你好'));
});

test('cardImport: an oversized embedded image keeps the raw data url instead of throwing', async () => {
  // 头像 > 260KB 会走到 canvas 重编码分支；Node 里没有 document，必须靠 catch 回落原图
  const payload = encodePayload({ name: '大图卡', first_mes: 'x' });
  const padded = Buffer.concat([pngCard([textChunk('chara', payload)]), Buffer.alloc(400_000, 0)]);

  const result = await parsePng(padded);
  assert.equal(result.characters.length, 1);
  assert.ok(result.characters[0].avatar.startsWith('data:image/png;base64,'));
  assert.ok(result.characters[0].avatar.length > 260_000);
});

/* ── V1 / V2 / V3 JSON 格式 ──────────────────────────────── */

test('cardImport: V1 flat cards are recognised and mapped field by field', () => {
  const result = parseTavernCardJson({
    name: 'V1 角色',
    description: '雾港的守灯人。她记得每一艘船的名字。',
    personality: '冷淡',
    first_mes: '你来了。',
    mes_example: '{{char}}: 别站在灯下。',
    scenario: '深夜的灯塔',
  });

  assert.ok(result);
  assert.equal(result.characters.length, 1);
  assert.deepEqual(result.warnings, []);
  const character = result.characters[0];
  assert.equal(character.name, 'V1 角色');
  assert.equal(character.tagline, '雾港的守灯人');
  assert.equal(character.firstMessage, '你来了。');
  assert.equal(character.exampleDialogue, '{{char}}: 别站在灯下。');
  assert.equal(character.scenario, '深夜的灯塔');
  assert.equal(character.avatar, '🌟', '没有图片时用默认头像占位');
});

test('cardImport: V2 / V3 wrappers and a bare data object are all recognised', () => {
  const v2 = parseTavernCardJson({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: { name: 'V2 卡', first_mes: 'hi' },
  });
  assert.equal(v2?.characters[0]?.name, 'V2 卡');

  const v3 = parseTavernCardJson({
    spec: 'chara_card_v3',
    data: { name: 'V3 卡', first_mes: 'hi' },
  });
  assert.equal(v3?.characters[0]?.name, 'V3 卡');

  // 有些导出工具把 spec 弄丢了，只剩 { data: {...} }，只要 data 里像卡就认
  const bare = parseTavernCardJson({ data: { name: '裸 data', first_mes: 'hi' } });
  assert.equal(bare?.characters[0]?.name, '裸 data');

  // spec 标了 V2 但 data 是数组（写卡工具 bug）：退化为平铺对象，不崩
  const arrayData = parseTavernCardJson({ spec: 'chara_card_v2', name: '数组数据', data: [] });
  assert.equal(arrayData?.characters[0]?.name, '数组数据');

  // 只有 character_book + name 的卡也要能导进来（书跟着角色建）
  const bookOnly = parseTavernCardJson({
    name: '只有设定集',
    character_book: { entries: [{ keys: ['旧港'], content: '旧港灯塔建于 1920 年。' }] },
  });
  assert.equal(bookOnly?.characters[0]?.attachWorldbook?.entries.length, 1);
});

test('cardImport: non-tavern JSON returns null so the caller keeps the app format', () => {
  // 本应用自己的角色卡有 personality / firstMessage，字段名与酒馆不同，不能被吃掉
  assert.equal(parseTavernCardJson({ name: '本应用角色', personality: '温和', firstMessage: '你好' }), null);
  // 只有名字既可能是本应用的地名卡，也可能是残缺酒馆卡：交回调用方判断
  assert.equal(parseTavernCardJson({ name: '只有名字' }), null);
  // spec 标了版本但没有任何可识别字段
  assert.equal(parseTavernCardJson({ spec: 'chara_card_v2' }), null);

  for (const raw of ['垃圾文本', '{不是 JSON', '', 42, true, null, undefined, [], [1, 2, 3]]) {
    assert.equal(parseTavernCardJson(raw), null);
  }
});

test('cardImport: blank or non-string names are skipped with a warning', () => {
  for (const name of ['', '   ', '\n\t', 42, null, undefined]) {
    const result = parseTavernCardJson({ spec: 'chara_card_v2', data: { name, first_mes: 'hi' } });
    assert.ok(result, '仍然是可识别的酒馆卡格式');
    assert.equal(result.characters.length, 0);
    assert.deepEqual(result.warnings, ['角色卡没有名字，已跳过']);
  }
});

test('cardImport: missing optional fields degrade to empty values, not undefined', () => {
  const result = parseTavernCardJson({ spec: 'chara_card_v2', data: { name: '极简卡', first_mes: '' } });
  const character = result?.characters[0];
  assert.ok(character);
  assert.equal(character.tagline, '');
  assert.equal(character.personality, '');
  assert.equal(character.scenario, '');
  assert.equal(character.firstMessage, '');
  assert.equal(character.exampleDialogue, '');
  assert.equal(character.systemPrompt, undefined, '空提示不该写成空串，避免覆盖全局');
  assert.equal(character.authorNote, undefined);
  // 空数组不该留下空字段（导出时会多出无意义的键）
  assert.equal('alternateGreetings' in character, false);
  assert.equal('tags' in character, false);
  assert.equal('creatorNotes' in character, false);
  assert.equal('tavernExtensions' in character, false);
  assert.equal('emotionAvatars' in character, false);
  assert.equal('attachWorldbook' in character, false);
});

test('cardImport: alternate greetings are cleaned and fall back to the first message', () => {
  const result = parseTavernCardJson({
    spec: 'chara_card_v2',
    data: {
      name: '多开场白',
      first_mes: '',
      // 混入空串、纯空白、数字、null：只保留非空字符串
      alternate_greetings: ['', '   ', 42, null, '第一条', '第二条'],
    },
  });

  assert.ok(result);
  const character = result.characters[0];
  assert.deepEqual(character.alternateGreetings, ['第一条', '第二条']);
  assert.equal(character.firstMessage, '第一条', '没有 first_mes 时用第一条备用开场白顶上');
  assert.deepEqual(result.warnings, ['多开场白：已保留 2 条备用开场白']);

  // 已知粗糙处：备用开场白只过滤空白、不裁剪首尾空格，firstMessage 会带着原样空白
  const padded = parseTavernCardJson({
    spec: 'chara_card_v2',
    data: { name: '带空白', alternate_greetings: ['  你来了。  '] },
  });
  assert.equal(padded?.characters[0]?.firstMessage, '  你来了。  ');
});

test('cardImport: tags, creator notes and prompts are trimmed and dropped when blank', () => {
  const result = parseTavernCardJson({
    spec: 'chara_card_v2',
    data: {
      name: '清洗字段',
      first_mes: 'hi',
      tags: ['  港城  ', '', '   ', 7, '悬疑'],
      creator_notes: '  作者备注  ',
      system_prompt: '  保持冷淡  ',
      post_history_instructions: '   ',
    },
  });

  const character = result?.characters[0];
  assert.deepEqual(character?.tags, ['港城', '悬疑']);
  assert.equal(character?.creatorNotes, '作者备注');
  assert.equal(character?.systemPrompt, '保持冷淡');
  assert.equal(character?.authorNote, undefined, '纯空白的作者注释不写入');
});

test('cardImport: group_only_greetings are merged into the preserved extensions', () => {
  const merged = parseTavernCardJson({
    spec: 'chara_card_v3',
    data: {
      name: '群聊卡',
      first_mes: 'hi',
      group_only_greetings: ['一起进来吧。', '  '],
      extensions: { depth_prompt: { depth: 3, prompt: '别忘了时间设定' } },
    },
  });
  const extensions = merged?.characters[0]?.tavernExtensions;
  assert.deepEqual(extensions?.group_only_greetings, ['一起进来吧。']);
  assert.deepEqual(extensions?.depth_prompt, { depth: 3, prompt: '别忘了时间设定' });

  // 没有任何扩展、也没有群聊开场白时不该凭空造一个空对象
  const empty = parseTavernCardJson({ spec: 'chara_card_v2', data: { name: '无扩展', first_mes: 'hi' } });
  assert.equal('tavernExtensions' in (empty?.characters[0] ?? {}), false);
});

test('cardImport: regex_scripts become disabled text rules with the slashes stripped', () => {
  const result = parseTavernCardJson({
    spec: 'chara_card_v3',
    data: {
      name: '正则卡',
      first_mes: 'hi',
      extensions: {
        regex_scripts: [
          { scriptName: '', findRegex: String.raw`/\*{3,}/g`, replaceString: '……' },
          { scriptName: '去括号', findRegex: '（注：[^）]*）', replaceString: '' },
          { scriptName: '坏的', findRegex: '', replaceString: 'x' },
          null,
          'oops',
          { findRegex: 42 },
        ],
        depth_prompt: { depth: 2 },
      },
    },
  });

  const rules = result?.characters[0]?.importedTextRules;
  assert.ok(rules);
  assert.equal(rules.length, 2, '缺少 findRegex 的脚本要被跳过');

  assert.equal(rules[0].name, '正则卡 正则', '没有脚本名时用角色名兜底');
  assert.equal(rules[0].find, String.raw`\*{3,}`);
  assert.equal(rules[0].replace, '……');
  assert.equal(rules[0].flags, 'g');

  // 不带 /.../ 的裸模式会被当成字面量处理成 find，但 isRegex 仍是 true（实现固定值）
  assert.equal(rules[1].name, '去括号');
  assert.equal(rules[1].find, '（注：[^）]*）');
  assert.equal(rules[1].isRegex, true);

  // 卡里带来的规则一律默认关闭：静默生效等于把正文改写权交给卡作者
  assert.equal(rules[0].enabled, false);
  assert.equal(rules[1].enabled, false);
  // 原始扩展仍完整保留，导出时能原样写回
  const rawScripts = result?.characters[0]?.tavernExtensions?.regex_scripts;
  assert.ok(Array.isArray(rawScripts));
  assert.equal(rawScripts.length, 6);
});

test('cardImport: V3 assets keep inline sprites and drop remote urls', () => {
  const result = parseTavernCardJson({
    spec: 'chara_card_v3',
    data: {
      name: '立绘卡',
      first_mes: 'hi',
      assets: [
        { type: 'emotion', name: 'happy', uri: 'data:image/png;base64,AAA' },
        { type: 'emotion', name: 'joy', uri: 'data:image/png;base64,BBB' },
        { type: 'emotion', name: '生气', uri: 'data:image/png;base64,CCC' },
        { type: 'emotion', name: 'mood', uri: 'https://evil.example/a.png' },
        { type: 'emotion', name: 'sad', uri: 'http://evil.example/b.png' },
        { type: 'emotion', name: 'shy', uri: '   ' },
        { type: 'emotion', name: 'neutral' },
        null,
        'oops',
      ],
    },
  });

  assert.ok(result);
  const character = result.characters[0];
  // 同名情绪只认第一张；中文标签也要能映射
  assert.deepEqual(character.emotionAvatars, {
    happy: 'data:image/png;base64,AAA',
    angry: 'data:image/png;base64,CCC',
  });
  assert.deepEqual(result.warnings, [
    '立绘卡：已忽略 2 个外链立绘（外链会在打开卡片时向第三方暴露 IP，需要的话请手动填本地图片）',
  ]);
});

test('cardImport: assets with only remote sprites leave no empty avatar map', () => {
  const result = parseTavernCardJson({
    spec: 'chara_card_v3',
    data: {
      name: '全外链',
      first_mes: 'hi',
      assets: [{ type: 'emotion', name: 'happy', uri: 'https://evil.example/a.png' }],
    },
  });

  const character = result?.characters[0];
  assert.equal('emotionAvatars' in (character ?? {}), false);
  assert.ok(result?.warnings[0]?.includes('已忽略 1 个外链立绘'));
});

/* ── character_book → 世界书 ─────────────────────────────── */

test('cardImport: character_book entries are cleaned and mapped onto worldbook fields', () => {
  const book = characterBookToWorldbook(
    {
      name: '  雾港设定  ',
      description: '旧港与灯塔',
      entries: [
        {
          keys: [' 旧港 ', '', 7, '/灯塔|灯柱/i'],
          content: '旧港灯塔建于 1920 年。',
          name: '   ',
          comment: '  灯塔注释  ',
          enabled: false,
          constant: false,
          probability: 250,
          insertion_order: 10,
          scan_depth: 3,
          secondary_keys: [' 雾 ', ''],
          selectiveLogic: 3,
          position: 'at_depth',
          depth: 2,
          role: 2,
          extensions: { sticky: 2, cooldown: 3, delay: 1, probability: 40 },
        },
        { keys: [], content: '没有关键词的常驻条目。', constant: true },
        { keys: ['雾'], content: '普通条目。', enabled: 0, probability: 250 },
        { keys: ['空的'], content: '   ' },
        { keys: ['没有正文'] },
        null,
        'oops',
      ],
    },
    '林晚'
  );

  assert.ok(book);
  assert.equal(book.name, '雾港设定');
  assert.equal(book.description, '旧港与灯塔');
  assert.equal(book.entries.length, 3, '没有正文的条目直接丢弃');

  const [first, second, third] = book.entries;
  assert.equal(first.id, 'wbe-import-0');
  assert.equal(first.title, '灯塔注释', 'name 为空时用 comment 当标题');
  assert.deepEqual(first.keywords, ['旧港', '灯塔|灯柱'], '数字与空串要过滤，正则壳要去掉');
  assert.equal(first.useRegex, true, '/.../flags 写法的关键词按正则处理');
  assert.equal(first.enabled, false, '卡作者显式关闭的条目保持关闭');
  assert.equal(first.alwaysActive, false);
  assert.equal(first.order, 10);
  assert.equal(first.scanDepth, 3);
  assert.equal(first.probability, 40, 'extensions.probability 优先于条目上的值');
  assert.deepEqual(first.secondaryKeywords, ['雾']);
  assert.equal(first.logicMode, 'and_all');
  assert.equal(first.position, 'at_depth');
  assert.equal(first.depth, 2);
  assert.equal(first.role, 'assistant');
  assert.equal(first.sticky, 2);
  assert.equal(first.cooldown, 3);
  assert.equal(first.delay, 1);

  // constant: true → 常驻；没有关键词也不会被强制改回 false
  assert.equal(second.alwaysActive, true);
  assert.deepEqual(second.keywords, []);
  assert.equal(second.title, '条目 2', '无名字无注释无关键词时按序号兜底');

  // enabled 只有布尔 false 才算关闭：0 / 'false' 这类脏值不能把整条设定静默关掉
  assert.equal(third.enabled, true);
  assert.equal(third.probability, 100, '越界概率被夹到 0~100');
  assert.equal(third.order, 100);
});

test('cardImport: character_book accepts SillyTavern object-map entries', () => {
  const book = characterBookToWorldbook(
    {
      entries: {
        '0': { keys: ['旧港'], content: '旧港灯塔建于 1920 年。', comment: '灯塔' },
        '7': { keys: ['规则'], content: '起雾后不要回应陌生人的敲门声。', constant: true },
        '9': 'oops',
      },
    },
    '雾港'
  );

  assert.ok(book);
  assert.equal(book.name, '雾港 的世界书', '没有书名时用角色名拼一个');
  assert.equal(book.entries.length, 2);
  assert.deepEqual(book.entries.map((e) => e.title), ['灯塔', '规则']);
  assert.deepEqual(book.entries[1].keywords, ['规则']);
  assert.equal(book.entries[1].alwaysActive, true);
});

test('cardImport: only keys / keywords are read, the singular key alias is not', () => {
  // 独立 Lorebook 文件常用单数 `key`；本映射只认 `keys` / `keywords`，
  // 于是这类条目会退化成「无关键词 + 序号标题」。这里记录现状，避免误以为已兼容。
  const book = characterBookToWorldbook(
    { entries: [{ key: ['雾'], content: '起雾后不要开门。' }] },
    '雾港'
  );

  assert.ok(book);
  assert.deepEqual(book.entries[0].keywords, []);
  assert.equal(book.entries[0].title, '条目 1');
  assert.equal(book.entries[0].alwaysActive, false, '没有关键词也没标常驻，就不该自动常驻');
});

test('cardImport: probability and injection position edge values are clamped', () => {
  const book = characterBookToWorldbook(
    {
      entries: [
        { keys: ['a'], content: 'A', probability: 250 },
        { keys: ['b'], content: 'B', probability: -5 },
        { keys: ['c'], content: 'C', position: 4, depth: -3 },
        { keys: ['d'], content: 'D', position: 'at_depth', depth: 9, role: 1 },
        { keys: ['e'], content: 'E', position: 1 },
      ],
    },
    '夹取'
  );

  assert.ok(book);
  const [a, b, c, d, e] = book.entries;
  assert.equal(a.probability, 100);
  assert.equal(b.probability, 0);
  // 数字 4 与字符串 'at_depth' 等价；负深度夹到 0，角色缺省 system
  assert.equal(c.position, 'at_depth');
  assert.equal(c.depth, 0);
  assert.equal(c.role, 'system');
  assert.equal(d.position, 'at_depth');
  assert.equal(d.depth, 9);
  assert.equal(d.role, 'user');
  // 其他位置值：不写 position / depth，落回系统提示
  assert.equal('position' in e, false);
  assert.equal('depth' in e, false);
  assert.equal('role' in e, false);
});

test('cardImport: selectiveLogic numbers map to keyword logic modes', () => {
  const build = (selectiveLogic: number) =>
    characterBookToWorldbook(
      {
        entries: [
          { keys: ['主'], content: '正文', secondary_keys: ['次'], selectiveLogic },
        ],
      },
      '逻辑'
    )?.entries[0].logicMode;

  assert.equal(build(0), 'and_any');
  assert.equal(build(1), 'not_all');
  assert.equal(build(2), 'not_any');
  assert.equal(build(3), 'and_all');
  assert.equal(build(9), 'and_any', '未知取值回落到默认');
});

test('cardImport: invalid character_book shapes never create an empty worldbook', () => {
  for (const book of [
    null,
    undefined,
    'oops',
    42,
    [],
    {},
    { entries: null },
    { entries: 'oops' },
    { entries: 42 },
    { entries: [] },
    { entries: [null, 'oops', { content: '' }, { keys: ['x'] }] },
    { entries: { 0: null, 1: 'oops' } },
  ]) {
    assert.equal(characterBookToWorldbook(book, '卡'), undefined);
  }
});

test('cardImport: book entry titles fall back from name to comment to keyword to index', () => {
  const book = characterBookToWorldbook(
    {
      entries: [
        { keys: ['a'], content: '有名字', name: '  正式标题  ' },
        { keys: ['b'], content: '有注释', comment: '注释标题' },
        { keys: ['c'.repeat(40)], content: '只有长关键词' },
        { content: '什么都没有', keys: [] },
      ],
    },
    '标题'
  );

  assert.ok(book);
  assert.deepEqual(
    book.entries.map((e) => e.title),
    ['正式标题', '注释标题', 'c'.repeat(24), '条目 4']
  );
});

test('cardImport: a card with an embedded book attaches it without inventing an id', () => {
  const result = parseTavernCardJson({
    spec: 'chara_card_v2',
    data: {
      name: '带书角色',
      first_mes: 'hi',
      character_book: {
        name: '',
        entries: [{ keys: ['旧港'], content: '旧港灯塔建于 1920 年。', enabled: false }],
      },
    },
  });

  const character = result?.characters[0];
  assert.equal(character?.attachWorldbook?.id, 'wb-pending', '真实 id 由 store 建书时分配');
  assert.equal(character?.attachWorldbook?.name, '带书角色 的世界书');
  assert.equal(character?.attachWorldbook?.entries[0].enabled, false);
  assert.equal(character?.worldbookId, undefined);
});

/* ── 文本入口的脏数据 ─────────────────────────────────────── */

test('cardImport: non-JSON garbage text surfaces a readable error, not a SyntaxError', async () => {
  const garbage = await parseImportFile(new File(['{ 这不是 JSON，是用户手动粘坏的文件'], 'broken.json'));
  assert.equal(garbage.characters.length, 0);
  assert.equal(garbage.warnings.length, 1);
  assert.match(garbage.warnings[0], /^JSON 解析失败：/);

  // 半截 JSON（下载中断）
  const half = await parseImportFile(new File(['{"spec":"chara_card_v2","data":{"name":"半截"'], 'half.json'));
  assert.equal(half.characters.length, 0);
  assert.match(half.warnings[0], /^JSON 解析失败：/);

  // 二进制字节被当成文本读进来：以 { 开头，仍然只是「JSON 解析失败」的警告
  const binary = await parseImportFile(new File([new Uint8Array([0x7b, 0xff, 0xfe, 0x00])], 'bin.json'));
  assert.equal(binary.characters.length, 0);
  assert.match(binary.warnings[0], /^JSON 解析失败：/);
});

test('cardImport: empty files are reported as empty instead of throwing', async () => {
  for (const name of ['empty.json', 'empty.png', 'empty.txt']) {
    const result = await parseImportFile(new File([], name));
    assert.equal(result.characters.length, 0);
    assert.equal(result.worldbooks.length, 0);
    assert.equal(result.stories.length, 0);
    assert.deepEqual(result.warnings, ['文件是空的']);
  }

  // 只有 BOM / 空白的文件同样按空处理
  const blank = await parseImportFile(new File(['\uFEFF  \r\n\t '], 'blank.json'));
  assert.deepEqual(blank.warnings, ['文件是空的']);
});