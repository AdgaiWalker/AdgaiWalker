import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { parseIntakeStreamEvent } from './api-contract.js';
import {
  collectCitationsFromUiBlock,
  createIntelligentUiStreamCompiler,
  evaluateUiCondition,
  flattenDecorativeUiBlockToMarkdown,
  interpolateUiText,
  isDecorativeProseUiBlock,
  sanitizeIntelligentUiBlock,
  SITE_OWNER_PROFILE,
} from './entry-assistant.js';

const CITABLE = new Map<string, string>([
  ['dora-gear', '我的生产力装备：选装备三步法与实测清单'],
  ['used-macbook-guide', '二手 MacBook 选购指南'],
]);

describe('SITE_OWNER_PROFILE', () => {
  it('records Dora pronoun as 他 / 男 and keeps private dsh-mail without link', () => {
    assert.equal(SITE_OWNER_PROFILE.pronoun, '他');
    assert.equal(SITE_OWNER_PROFILE.gender, '男');
    const dshMail = SITE_OWNER_PROFILE.projects.find((p) => p.id === 'dsh-mail');
    assert.ok(dshMail);
    assert.equal(dshMail.isPrivate, true);
    assert.equal(dshMail.link, undefined);
    assert.equal(dshMail.slug, undefined);
    const doravoice = SITE_OWNER_PROFILE.projects.find((p) => p.id === 'doravoice');
    assert.ok(doravoice);
    assert.equal(doravoice.link, 'https://github.com/AdgaiWalker/Doravoice');
    assert.ok(SITE_OWNER_PROFILE.online.some((c) => c.handle.includes('18938448161')));
  });
});

describe('sanitizeIntelligentUiBlock', () => {
  it('validates citable slugs, overrides spoofed titles, and blocks unsafe URLs/HTML', () => {
    const block = sanitizeIntelligentUiBlock(
      {
        id: 'compare-1',
        initialState: { budget: '3000', done: false },
        root: {
          type: 'stack',
          children: [
            { type: 'cite', slug: 'dora-gear', title: '伪造标题' },
            { type: 'cite', slug: 'secret-draft', title: '未公开' },
            { type: 'text', text: '<script>alert(1)</script>' },
            { type: 'button', label: 'XSS', action: { kind: 'openUrl', url: 'javascript:alert(1)' } },
            { type: 'button', label: 'OK', action: { kind: 'openPost', slug: 'used-macbook-guide', title: '假标题' } },
          ],
        },
      },
      { citableTitles: CITABLE },
    );

    assert.ok(block);
    assert.equal(block.root.type, 'stack');
    if (block.root.type !== 'stack') return;
    assert.equal(block.root.children.length, 2);
    assert.deepEqual(block.root.children[0], {
      type: 'cite',
      slug: 'dora-gear',
      title: '我的生产力装备：选装备三步法与实测清单',
    });
    assert.deepEqual(block.root.children[1], {
      type: 'button',
      label: 'OK',
      action: {
        kind: 'openPost',
        slug: 'used-macbook-guide',
        title: '二手 MacBook 选购指南',
      },
    });
    assert.deepEqual(collectCitationsFromUiBlock(block), [
      { slug: 'dora-gear', title: '我的生产力装备：选装备三步法与实测清单' },
      { slug: 'used-macbook-guide', title: '二手 MacBook 选购指南' },
    ]);
  });

  it('enforces maxDepth, maxNodes, and 400-char copy clamp limits', () => {
    let deep: Record<string, unknown> = { type: 'text', text: 'leaf' };
    for (let i = 0; i < 10; i += 1) {
      deep = { type: 'stack', children: [deep] };
    }
    assert.equal(sanitizeIntelligentUiBlock({ root: deep }, { citableTitles: CITABLE, maxDepth: 4 }), null);

    const many = Array.from({ length: 100 }, (_, i) => ({ type: 'text', text: `row-${i}` }));
    const bounded = sanitizeIntelligentUiBlock(
      { root: { type: 'stack', children: many } },
      { citableTitles: CITABLE, maxNodes: 10 },
    );
    assert.ok(bounded);
    assert.equal(bounded.root.type, 'stack');
    if (bounded.root.type === 'stack') {
      assert.equal(bounded.root.children.length, 9);
    }

    const longCopy = sanitizeIntelligentUiBlock(
      { root: { type: 'copy', label: 'snippet', text: 'x'.repeat(900) } },
      { citableTitles: CITABLE },
    );
    assert.ok(longCopy);
    assert.equal(longCopy.root.type, 'copy');
    if (longCopy.root.type === 'copy') {
      assert.equal(longCopy.root.text.length, 400);
    }
  });
});

describe('UI state helpers', () => {
  it('evaluates conditions and interpolates state values', () => {
    const state = { budget: '3k', portable: true, tags: ['mac', 'screen'] };
    assert.equal(evaluateUiCondition({ key: 'budget', eq: '3k' }, state), true);
    assert.equal(evaluateUiCondition({ key: 'budget', neq: '3k' }, state), false);
    assert.equal(evaluateUiCondition({ key: 'portable', truthy: true }, state), true);
    assert.equal(evaluateUiCondition({ key: 'tags', in: ['screen'] }, state), true);
    assert.equal(interpolateUiText('预算 {{budget}}，已选 {{tags}}', state), '预算 3k，已选 mac、screen');
  });
});

describe('createIntelligentUiStreamCompiler', () => {
  it('splits chunked walker-ui and walker-meta fences without leaking fence syntax', () => {
    const deltas: string[] = [];
    const blocks: string[] = [];
    const compiler = createIntelligentUiStreamCompiler({
      citableTitles: CITABLE,
      onDelta: (d) => deltas.push(d),
      onUiBlock: (b) => blocks.push(b.id),
    });

    const full = [
      '先给你结论：\n',
      '```walker-ui\n',
      '{"id":"kit-1","root":{"type":"card","title":"实测对比","children":[{"type":"stat","label":"京东便携屏","value":"¥280"},{"type":"cite","slug":"dora-gear"}]}}\n',
      '```\n',
      '补充一句。\n',
      '```walker-meta\n',
      '{"bucketId":"productivity","quickReplies":["18W 能点亮吗？","要配充电宝吗？"],"citations":["used-macbook-guide"]}\n',
      '```\n',
    ].join('');

    for (let i = 0; i < full.length; i += 7) {
      compiler.push(full.slice(i, i + 7));
    }
    const result = compiler.finish();

    assert.equal(deltas.join('').includes('walker-ui'), false);
    assert.equal(deltas.join('').includes('walker-meta'), false);
    assert.equal(result.markdownText, '先给你结论：\n\n补充一句。');
    assert.deepEqual(blocks, ['kit-1']);
    assert.equal(result.segments.length, 3);
    assert.equal(result.segments[0]?.type, 'markdown');
    assert.equal(result.segments[1]?.type, 'ui');
    assert.equal(result.segments[2]?.type, 'markdown');
    assert.equal(result.meta.bucketId, 'productivity');
    assert.deepEqual(result.meta.quickReplies, ['18W 能点亮吗？', '要配充电宝吗？']);
    assert.deepEqual(result.citations, [
      { slug: 'dora-gear', title: '我的生产力装备：选装备三步法与实测清单' },
      { slug: 'used-macbook-guide', title: '二手 MacBook 选购指南' },
    ]);
  });

  it('auto-closes truncated walker-ui JSON on finish and drops unrecoverable garbage', () => {
    const compiler = createIntelligentUiStreamCompiler({ citableTitles: CITABLE });
    compiler.push('开头\n```walker-ui\n{"id":"auto","root":{"type":"badge","text":"18W 够用"');
    const result = compiler.finish();
    assert.equal(result.markdownText, '开头');
    assert.equal(result.uiBlocks.length, 1);
    assert.equal(result.uiBlocks[0]?.id, 'auto');

    const badCompiler = createIntelligentUiStreamCompiler({ citableTitles: CITABLE });
    badCompiler.push('正文\n```walker-ui\n{{{broken\n```\n尾巴');
    const badResult = badCompiler.finish();
    assert.equal(badResult.uiBlocks.length, 0);
    assert.equal(badResult.markdownText, '正文\n\n尾巴');
  });

  it('downgrades decorative prose card stacks to clean Markdown while keeping citations', () => {
    const blocks: string[] = [];
    const compiler = createIntelligentUiStreamCompiler({
      citableTitles: CITABLE,
      onUiBlock: (b) => blocks.push(b.id),
    });
    const full = [
      '你可以从这几个方向寻找灵感：\n',
      '```walker-ui\n',
      JSON.stringify({
        id: 'idea-cards',
        root: {
          type: 'stack',
          children: [
            {
              type: 'card',
              title: '身边触手可及的小事',
              children: [{ type: 'text', text: '做一个以前不敢想、但自己一直想要的小工具。' }],
            },
            {
              type: 'card',
              title: '交互与卡牌隐喻',
              children: [
                { type: 'text', text: '把枯燥的功能模块化，像玩卡牌一样加载技能。' },
                { type: 'cite', slug: 'dora-gear', note: '装备实测' },
              ],
            },
            {
              type: 'card',
              title: '验证一个想法',
              children: [
                { type: 'text', text: '现在验证想法的成本很低，先跑通最小闭环。' },
                { type: 'cite', slug: 'used-macbook-guide' },
              ],
            },
          ],
        },
      }),
      '\n```\n',
    ].join('');
    compiler.push(full);
    const result = compiler.finish();

    assert.deepEqual(blocks, []);
    assert.equal(result.uiBlocks.length, 0);
    assert.equal(result.markdownText.includes('身边触手可及的小事'), true);
    assert.equal(result.markdownText.includes('交互与卡牌隐喻'), true);
    assert.equal(result.markdownText.includes('验证一个想法'), true);
    assert.equal(result.markdownText.includes('dora-gear'), false);
    assert.equal(result.markdownText.includes('used-macbook-guide'), false);
    assert.deepEqual(result.citations, [
      { slug: 'dora-gear', title: '我的生产力装备：选装备三步法与实测清单' },
      { slug: 'used-macbook-guide', title: '二手 MacBook 选购指南' },
    ]);
  });

  it('classifies single long-prose card as decorative while keeping interactive and comparison blocks', () => {
    const longSingleCard = sanitizeIntelligentUiBlock(
      {
        id: 'single-prose',
        root: {
          type: 'card',
          title: '普通说明',
          children: [{ type: 'text', text: '这是一段很长的普通说明文字，去掉卡片边框之后信息完全等价，没有任何筛选、对比或交互动作需要展示。' }],
        },
      },
      { citableTitles: CITABLE },
    )!;
    assert.equal(isDecorativeProseUiBlock(longSingleCard), true);
    assert.equal(flattenDecorativeUiBlockToMarkdown(longSingleCard).includes('**普通说明**：'), true);

    const interactive = sanitizeIntelligentUiBlock(
      {
        id: 'interactive-choice',
        initialState: { budget: '3k' },
        root: {
          type: 'stack',
          children: [
            {
              type: 'choice',
              stateKey: 'budget',
              options: [
                { value: '3k', label: '3000 元' },
                { value: 'low', label: '极省' },
              ],
            },
            {
              type: 'card',
              when: { key: 'budget', eq: '3k' },
              children: [{ type: 'text', text: '推荐组合' }],
            },
          ],
        },
      },
      { citableTitles: CITABLE },
    )!;
    assert.equal(isDecorativeProseUiBlock(interactive), false);

    const comparison = sanitizeIntelligentUiBlock(
      {
        id: 'compare-grid',
        root: {
          type: 'grid',
          cols: 2,
          children: [
            { type: 'stat', label: 'MacBook', value: '¥2800' },
            { type: 'stat', label: '便携屏', value: '¥280' },
          ],
        },
      },
      { citableTitles: CITABLE },
    )!;
    assert.equal(isDecorativeProseUiBlock(comparison), false);

    const citeOnly = sanitizeIntelligentUiBlock(
      {
        id: 'save-1',
        root: { type: 'card', title: '引用', children: [{ type: 'cite', slug: 'dora-gear' }] },
      },
      { citableTitles: CITABLE },
    )!;
    assert.equal(isDecorativeProseUiBlock(citeOnly), false);
  });

  it('strips blocked code fences while keeping walker-ui blocks intact', () => {
    const compiler = createIntelligentUiStreamCompiler({ citableTitles: CITABLE });
    const full = [
      '思路如下：\n',
      '```python\nimport os\nprint("hello")\n```\n',
      '```walker-ui\n{"id":"u1","root":{"type":"badge","text":"ok"}}\n```\n',
      '结束。',
    ].join('');
    for (let i = 0; i < full.length; i += 5) {
      compiler.push(full.slice(i, i + 5));
    }
    const result = compiler.finish();
    assert.equal(result.uiBlocks.length, 1);
    assert.equal(result.markdownText.includes('import os'), false);
    assert.equal(result.markdownText.includes('不输出大段源码'), true);
  });

  it('normalizes inline LaTeX arrows across chunk boundaries and inside UI text', () => {
    const compiler = createIntelligentUiStreamCompiler({ citableTitles: CITABLE });
    const full = '性能达标 $\\rightarrow$ 同性能最低价 $\\Rightarrow$ 售后当红利\n```walker-ui\n{"id":"a1","root":{"type":"text","text":"A $\\\\to$ B $\\\\leftrightarrow$ C"}}\n```';
    for (let i = 0; i < full.length; i += 3) {
      compiler.push(full.slice(i, i + 3));
    }
    const result = compiler.finish();
    assert.equal(result.markdownText, '性能达标 → 同性能最低价 ⇒ 售后当红利');
    assert.equal(result.uiBlocks.length, 1);
    assert.deepEqual(result.uiBlocks[0]?.root, { type: 'text', text: 'A → B ↔ C' });
  });
});

describe('parseIntakeStreamEvent', () => {
  it('parses status and ui SSE events alongside delta/done/error', () => {
    assert.deepEqual(parseIntakeStreamEvent({ type: 'status', text: '正在检索站内笔记…' }), {
      type: 'status',
      text: '正在检索站内笔记…',
    });
    const uiEvent = parseIntakeStreamEvent({
      type: 'ui',
      id: 'iui-1',
      block: { id: 'iui-1', version: 1, root: { type: 'divider' } },
    });
    assert.equal(uiEvent?.type, 'ui');
    assert.equal(parseIntakeStreamEvent({ type: 'ui', id: 'bad', block: {} }), null);
  });
});
