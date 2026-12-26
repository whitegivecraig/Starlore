import assert from 'node:assert/strict';
import test from 'node:test';
import type { StorageLike } from '../src/utils/uiPrefs.ts';
import {
  DRAFT_TTL_MS,
  MAX_DRAFT_CHARS,
  clearDraft,
  createDraftSaver,
  draftKey,
  loadDraft,
  saveDraft,
} from '../src/utils/draftStore.ts';
import {
  REPETITION_MIN_CHARS,
  detectRepetition,
  normalizeForRepetition,
} from '../src/utils/repetitionHint.ts';
import {
  MAX_PINNED_SESSIONS,
  isSessionPinned,
  listPinnedSessions,
  prunePinnedSessions,
  sortPinnedFirst,
  togglePinnedSession,
} from '../src/utils/sessionPrefs.ts';

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ── draftStore ─────────────────────────────────────────── */

test('draftStore: 保存 / 读取 / 清除往返，按会话分键互不干扰', () => {
  const storage = makeMemoryStorage();
  saveDraft('s1', '今晚去码头看看', { storage, now: 1000 });
  saveDraft('s2', '另一条存档的草稿', { storage, now: 1000 });

  assert.equal(loadDraft('s1', { storage, now: 1000 }), '今晚去码头看看');
  assert.equal(loadDraft('s2', { storage, now: 1000 }), '另一条存档的草稿');
  assert.equal(loadDraft('missing', { storage, now: 1000 }), '');

  clearDraft('s1', storage);
  assert.equal(loadDraft('s1', { storage, now: 1000 }), '');
  assert.equal(loadDraft('s2', { storage, now: 1000 }), '另一条存档的草稿');
  assert.ok(storage.getItem(draftKey('s1')) === null);
});

test('draftStore: 纯空白不落盘（顺手清掉旧草稿），超长截断', () => {
  const storage = makeMemoryStorage();
  saveDraft('s1', '先写点什么', { storage, now: 1000 });
  saveDraft('s1', '   \n\t ', { storage, now: 2000 });
  assert.equal(loadDraft('s1', { storage, now: 2000 }), '');

  saveDraft('s1', '字'.repeat(MAX_DRAFT_CHARS + 500), { storage, now: 3000 });
  assert.equal(loadDraft('s1', { storage, now: 3000 }).length, MAX_DRAFT_CHARS);
});

test('draftStore: 过期草稿读取时被丢弃，脏 JSON 按纯文本兜底', () => {
  const storage = makeMemoryStorage();
  saveDraft('s1', '旧草稿', { storage, now: 0 });
  assert.equal(loadDraft('s1', { storage, now: DRAFT_TTL_MS + 1 }), '');
  assert.equal(storage.getItem(draftKey('s1')), null, '过期的键要顺手删掉');

  // 旧格式（直接存了纯文本）
  storage.setItem(draftKey('legacy'), '老版本留下的纯文本草稿');
  assert.equal(loadDraft('legacy', { storage }), '老版本留下的纯文本草稿');

  // 半截 JSON：按纯文本读回，不抛错、不崩溃
  storage.setItem(draftKey('broken'), '{"text":"半截');
  assert.equal(loadDraft('broken', { storage }), '{"text":"半截');
});

test('draftStore: 节流保存器合并连续输入，flush 立即落盘，cancel 丢弃待写', async () => {
  const calls: Array<[string, string]> = [];
  const saver = createDraftSaver({ delayMs: 15, write: (id, text) => calls.push([id, text]) });

  saver.schedule('s1', 'a');
  saver.schedule('s1', 'ab');
  saver.schedule('s1', 'abc');
  assert.equal(calls.length, 0, '还没到点不应该写');
  await sleep(40);
  assert.deepEqual(calls, [['s1', 'abc']]);

  saver.schedule('s1', 'abcd');
  saver.flush();
  assert.deepEqual(calls[1], ['s1', 'abcd'], 'flush 应立刻落盘');

  saver.schedule('s1', '丢掉的');
  saver.cancel();
  await sleep(30);
  assert.equal(calls.length, 2, 'cancel 后不应再写');
});

/* ── repetitionHint ─────────────────────────────────────── */

test('repetitionHint: 短回复与正常长回复都不提醒', () => {
  assert.equal(detectRepetition('短句，不判').level, 'none');
  const normal =
    '海风从码头尽头卷过来，带着铁锈和咸味。她把手插进外套口袋，慢慢朝灯下走去，脚下的木板被踩得吱呀作响。' +
    '远处的钟楼敲了十一下，广场上空无一人，只有卖热饮的小车还亮着微弱的灯。' +
    '她把围巾往上拉了拉，听见身后有脚步声跟了上来，回头时却只看见一只瘦猫从货箱后面探头。' +
    '「你也睡不着吗，」她笑了笑，从纸袋里掰下半个面包放在台阶上。';
  assert.ok(normalizeForRepetition(normal).length > REPETITION_MIN_CHARS);
  assert.equal(detectRepetition(normal).level, 'none');
});

test('repetitionHint: 与上一条几乎相同判为 strong，部分重复判 mild', () => {
  const prev =
    '他抬起头望着雨幕，低声说：这条街的尽头有一座不对外开放的钟楼，据说每到午夜就会自己响起来，镇上的人都不敢靠近那里。' +
    '你把伞往前递了一点，雨水顺着伞骨滑落，在路灯下闪出一串碎光，像有人把星星揉碎了撒进阴沟。';
  const same = detectRepetition(prev, prev);
  assert.equal(same.level, 'strong');
  assert.ok(same.overlapRatio >= 0.5);

  // 超过一半的文字在复述：「strong」。前面的原句长度有限，后面接一段足够长的新内容才是 mild。
  const extra =
    '——但这一次，故事要往完全不同的方向走。你想了想，决定先不回答，绕过他朝巷子深处走去，' +
    '路过一面贴满旧告示的墙，墙角蹲着一只淋湿的橘猫，正抬头盯着你看个没完。' +
    '巷子里飘来烤酥皮的味道，拐角那家面包房还亮着灯，老板娘正在收摊，抬头问你买不买最后一炉。' +
    '你摸了摸口袋里的硬币，又看了看墙上那张已经模糊不清的通告，忽然觉得今晚可以先不回家，' +
    '于是就往面包房的方向走了过去。';
  const mild = detectRepetition(prev + extra, prev);
  assert.equal(mild.level, 'mild');
});

test('repetitionHint: 一条回复内部自己复读同一段也能抓到（给 sample）', () => {
  const chunk =
    '她把信折好塞进信封，抬头对你说：「明天一早我就去码头，你在钟楼下面等我就行，千万别迟到了。」';
  const selfRepeat = chunk + chunk + chunk;
  const res = detectRepetition(selfRepeat);
  assert.equal(res.level, 'strong');
  assert.ok(res.sample.length > 0);
});

/* ── sessionPrefs ───────────────────────────────────────── */

test('sessionPrefs: 置顶 / 取消 / 上限 / 失效 id 过滤', () => {
  const storage = makeMemoryStorage();
  assert.deepEqual(listPinnedSessions(storage), []);
  assert.equal(togglePinnedSession('s1', storage), true);
  assert.equal(togglePinnedSession('s2', storage), true);
  assert.equal(isSessionPinned('s1', storage), true);
  assert.deepEqual(listPinnedSessions(storage), ['s2', 's1']);
  assert.equal(togglePinnedSession('s1', storage), false);
  assert.deepEqual(listPinnedSessions(storage), ['s2']);

  // 脏值（非数组 / 重复 / 空串）被过滤
  storage.setItem('starlore.pinnedSessions', JSON.stringify(['a', 'a', '', 3]));
  assert.deepEqual(listPinnedSessions(storage), ['a']);
  storage.setItem('starlore.pinnedSessions', '{bad json');
  assert.deepEqual(listPinnedSessions(storage), []);

  // 上限截断
  const many = Array.from({ length: MAX_PINNED_SESSIONS + 20 }, (_, i) => `id-${i}`);
  storage.setItem('starlore.pinnedSessions', JSON.stringify(many));
  assert.equal(listPinnedSessions(storage).length, MAX_PINNED_SESSIONS);

  // 已删除存档的 id 被剔除并写回
  const s = makeMemoryStorage();
  togglePinnedSession('alive', s);
  togglePinnedSession('dead', s);
  assert.deepEqual(prunePinnedSessions(['alive'], s), ['alive']);
  assert.deepEqual(listPinnedSessions(s), ['alive']);
});

test('sessionPrefs: 置顶项排在同组最前，其余顺序保持稳定', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  const pinned = new Set(['c']);
  assert.deepEqual(
    sortPinnedFirst(items, pinned).map((x) => x.id),
    ['c', 'a', 'b', 'd']
  );
  assert.deepEqual(
    sortPinnedFirst(items, new Set()).map((x) => x.id),
    ['a', 'b', 'c', 'd']
  );
});