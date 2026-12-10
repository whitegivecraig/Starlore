import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { Character } from '../src/types/index.ts';
import { buildStarlorePack } from '../src/utils/starlorePack.ts';
import { sha256Hex, sha256HexJs } from '../src/utils/sha256.ts';

/** 模拟 http 个人站：crypto 存在但没有 subtle */
async function withoutSubtle<T>(fn: () => Promise<T>): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const getRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { getRandomValues },
  });
  try {
    return await fn();
  } finally {
    if (descriptor) {
      Object.defineProperty(globalThis, 'crypto', descriptor);
    } else {
      delete (globalThis as { crypto?: Crypto }).crypto;
    }
  }
}

function nodeSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

test('纯 JS SHA-256 与标准摘要向量一致', () => {
  assert.equal(
    sha256HexJs(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );
  assert.equal(
    sha256HexJs('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
  assert.equal(
    sha256HexJs('hello world'),
    'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9'
  );
});

test('纯 JS SHA-256 与 Node 实现一致（多分块 + 中文）', () => {
  const samples = [
    'a'.repeat(55),
    'a'.repeat(56),
    'a'.repeat(64),
    'a'.repeat(1000),
    `星语模组包：角色立绘与中文提示词 ${'🌙'.repeat(200)}`,
  ];
  for (const sample of samples) {
    assert.equal(sha256HexJs(sample), nodeSha256(sample));
  }
});

test('无 crypto.subtle 时 sha256Hex 自动回退且不再抛错', async () => {
  await withoutSubtle(async () => {
    assert.equal(
      await sha256Hex('abc'),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    assert.equal(await sha256Hex('中文摘要'), nodeSha256('中文摘要'));
  });
});

test('无 crypto.subtle 时模组包媒体去重仍然可用', async () => {
  const avatar = `data:image/png;base64,${'A'.repeat(300)}`;
  const character: Character = {
    id: 'c1',
    name: '测试角色',
    avatar,
    tagline: '标签',
    personality: '性格',
    scenario: '场景',
    speakingStyle: '风格',
    firstMessage: '开场',
    exampleDialogue: '示例',
    createdAt: 1700000000000,
  };

  const expectedHash = nodeSha256(avatar);
  const { pack, mediaRefsCount, uniqueMediaCount } = await withoutSubtle(() =>
    buildStarlorePack({ name: '测试包', characters: [character] })
  );
  assert.equal(mediaRefsCount, 1);
  assert.equal(uniqueMediaCount, 1);
  assert.deepEqual(Object.keys(pack.mediaPool), [expectedHash]);
  assert.equal(pack.characters[0]?.avatar, `media://sha256/${expectedHash}`);
});
