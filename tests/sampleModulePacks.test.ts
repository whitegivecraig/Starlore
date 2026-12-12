import assert from 'node:assert/strict';
import test from 'node:test';
import { SAMPLE_MODULE_PACKS } from '../src/data/sampleModulePacks.ts';
import { lintModPack } from '../src/utils/packLinter.ts';
import { parseStarlorePack, summarizeStarlorePack } from '../src/utils/starlorePack.ts';
import type { StarlorePack } from '../src/utils/starlorePack.ts';

/** 内置示例包必须能走标准 .starlorepack 解析，且带齐三类进阶写法 */
test('内置示例模组包: 两个包都可解析，且带 V3 情绪差分与只读状态栏扩展', () => {
  assert.equal(SAMPLE_MODULE_PACKS.length, 2);

  for (const item of SAMPLE_MODULE_PACKS) {
    const parsed = parseStarlorePack(item.pack);
    assert.ok(parsed, `${item.name} 应能被 parseStarlorePack 解析`);
    const { pack } = parsed!;
    assert.ok(pack.characters.length > 0, `${item.name} 至少一个角色`);
    assert.ok(pack.worldbooks.length > 0, `${item.name} 至少一本世界书`);

    // V3 情绪差分：每个角色都带多张内联 SVG 差分，且不依赖外部资源
    for (const character of pack.characters) {
      const sprites = Object.values(character.emotionAvatars ?? {});
      assert.ok(sprites.length >= 2, `${character.name} 应带至少 2 张情绪差分`);
      assert.ok(
        sprites.every((url) => typeof url === 'string' && url.startsWith('data:image/svg+xml')),
        `${character.name} 的差分必须是内联 SVG，离线也能显示`
      );
    }

    // 状态栏扩展：只读权限，避免示例包一装上就写存档
    assert.ok(pack.extensions.length > 0, `${item.name} 应带状态栏扩展`);
    for (const ext of pack.extensions) {
      assert.equal(ext.mount, 'side-panel');
      assert.ok(ext.permissions.includes('vars:read'));
      assert.equal(ext.permissions.includes('vars:write'), false);
      assert.ok(ext.html.includes('Starlore.'));
    }

    // 媒体池为空：示例包不携带二进制资源，导入导出走纯文本
    const summary = summarizeStarlorePack(parsed!);
    assert.equal(summary.mediaRefs, 0);
    assert.equal(summary.characters, pack.characters.length);
    assert.ok(item.hardwarePresets.length > 0, '示例包应声明推荐预设');
  }
});

test('内置示例模组包: 条件词条与世界账本条件齐备，静态体检没有 error', () => {
  for (const item of SAMPLE_MODULE_PACKS) {
    const pack = item.pack as StarlorePack;
    const entries = pack.worldbooks.flatMap((wb) => wb.entries);

    // 三类进阶写法：逻辑门条件词条 / 世界账本条件词条 / 至少一条常驻
    assert.ok(
      entries.some((e) => e.logicMode && (e.secondaryKeywords?.length ?? 0) > 0),
      `${item.name} 应演示逻辑门条件词条`
    );
    assert.ok(
      entries.some((e) => (e.worldConditions?.length ?? 0) > 0),
      `${item.name} 应演示世界账本条件词条`
    );
    assert.ok(entries.some((e) => e.alwaysActive), `${item.name} 应至少有一条常驻条目`);

    const issues = lintModPack({
      character: pack.characters[0],
      worldbook: pack.worldbooks[0],
      regexRules: pack.textRules,
    });
    const errors = issues.filter((i) => i.severity === 'error');
    assert.deepEqual(errors, [], `${item.name} 不应有体检错误`);
    assert.equal(
      issues.some((i) => i.message.includes('{{getvar::')),
      false,
      `${item.name} 的变量引用都应有对应初始化`
    );
  }
});

test('内置示例模组包: 正则可编译，字面量规则不误判', () => {
  for (const item of SAMPLE_MODULE_PACKS) {
    const pack = item.pack as StarlorePack;
    for (const rule of pack.textRules) {
      assert.equal(rule.enabled, true, `${rule.name} 应默认启用`);
      if (rule.isRegex) {
        assert.doesNotThrow(() => new RegExp(rule.find, rule.flags.replace(/[gy]/g, '')));
      }
    }
  }
});
