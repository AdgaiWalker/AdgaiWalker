/**
 * Goodloop 文档树算子与 Workflow Pack 安全扫描不变量属性测试（P11, P12）。
 */
import { describe, expect, it } from 'vitest';
import {
  applyGoodloopInsert,
  applyGoodloopMove,
  applyGoodloopRemove,
  applyGoodloopReplace,
  validateGoodloopTree,
  type GoodloopTree,
} from '../entry-goodloop.js';
import {
  isSafeRelativeWorkspacePath,
  scanWorkflowMarkdownBody,
} from '../workflow-pack.js';
import { createRng } from './test-helpers.js';

describe('Property-Based Invariants: Goodloop Tree & Workflow Security', () => {
  it('P11: Goodloop 树全部变更算子（insert/replace/move/remove）严格保持 validateGoodloopTree 合法性与非空分组不变量', () => {
    const rng = createRng(0x600d100);
    const makeBaseTree = (): GoodloopTree => ({
      id: 'goodloop',
      parentId: null,
      children: [
        { id: 'home', title: 'Home', kind: 'home', route: '/' },
        {
          id: 'handbook',
          title: 'Handbook',
          kind: 'section',
          children: [
            { id: 'g1', title: 'G1', kind: 'group', pages: [{ doc: 'doc-1', source: 'iwalk:slug-1' }] },
            { id: 'g2', title: 'G2', kind: 'group', pages: [{ doc: 'doc-2', source: 'iwalk:slug-2' }, { doc: 'doc-3' }] },
          ],
        },
        { id: 'tools', title: 'Tools', kind: 'section', pages: [{ doc: 'tool-1', source: 'iwalk:tool-1' }] },
      ],
    });

    const groups = ['g1', 'g2', 'tools'] as const;
    for (let trial = 0; trial < 40; trial += 1) {
      let tree = makeBaseTree();
      expect(validateGoodloopTree(tree).ok).toBe(true);

      const counterexample = applyGoodloopInsert(tree, {
        doc: 'doc-1',
        source: 'iwalk:slug-1',
        groupId: 'g2',
        position: 'last',
      });
      expect(counterexample.ok).toBe(false);
      if (!counterexample.ok) expect(counterexample.code).toBe('cannot-empty-group');

      for (let step = 0; step < 12; step += 1) {
        const op = rng.pick(['insert', 'replace', 'move', 'remove'] as const);
        const slugId = `slug-${rng.int(1, 6)}`;
        const docId = `doc-${rng.int(1, 6)}`;
        const groupId = rng.pick(groups);
        let nextTree: GoodloopTree | null = null;

        if (op === 'insert') {
          const res = applyGoodloopInsert(tree, {
            doc: docId,
            source: rng.bool(0.85) ? `iwalk:${slugId}` : 'bad-source',
            groupId,
            position: rng.pick(['first', 'last'] as const),
          });
          if (res.ok) nextTree = res.tree;
        } else if (op === 'replace') {
          const res = applyGoodloopReplace(tree, {
            doc: docId,
            source: rng.bool(0.85) ? `iwalk:${slugId}` : 'bad-source',
          });
          if (res.ok) nextTree = res.tree;
        } else if (op === 'move') {
          const res = applyGoodloopMove(tree, {
            doc: docId,
            targetGroupId: groupId,
            position: rng.pick(['first', 'last', { index: rng.int(0, 3) }] as const),
          });
          if (res.ok) nextTree = res.tree;
        } else {
          const res = applyGoodloopRemove(tree, docId);
          if (res.ok) nextTree = res.tree;
        }

        if (nextTree) {
          const check = validateGoodloopTree(nextTree);
          expect(check.ok, `step=${step} op=${op} errors=${check.errors.join('; ')}`).toBe(true);
          tree = nextTree;
        }
      }
    }
  });

  it('P12: Workflow Pack 安全扫描拦截尖括号外链图/脚本链接与隐藏点文件路径穿越（Fail-Closed）', () => {
    const rng = createRng(0x5ec001);
    const validBase = [
      '## 1. 适用边界与禁区',
      '## 2. 本地文件 I/O 契约',
      '## 3. 可执行任务指令',
      '## 4. 脱敏试跑基线与人工验收清单',
      '- [ ] 检查 1',
      '- [ ] 检查 2',
    ].join('\n');

    const badImgUrls = [
      'https://evil.test/s.png',
      'http://evil.test/s.png',
      '//evil.test/s.png',
      'data:image/png;base64,AAA',
      '&#104;ttps://evil.test/s.png',
      '&#x68;ttps://evil.test/s.png',
      'https\\://evil.test/s.png',
      'https&colon;//evil.test/s.png',
    ];
    const badLinkUrls = [
      'javascript:alert(1)',
      'JAVASCRIPT:void(0)',
      'data:text/html,hi',
      'vbscript:msgbox(1)',
      '&#106;avascript:alert(1)',
      '&#x6a;avascript:alert(1)',
      'java&#x09;script:alert(1)',
      'javascript&colon;alert(1)',
      'javascript\\:alert(1)',
    ];

    for (let i = 0; i < 120; i += 1) {
      const wrapped = rng.bool(0.6);
      const imgUrl = rng.pick(badImgUrls);
      const imgDest = wrapped ? `<${imgUrl}>` : imgUrl;
      const imgIssues = scanWorkflowMarkdownBody(`${validBase}\n![x](${imgDest})`);
      expect(imgIssues.some((x) => x.code === 'EXTERNAL_IMAGE_EXFIL'), imgDest).toBe(true);

      const linkUrl = rng.pick(badLinkUrls);
      const linkDest = wrapped ? `<${linkUrl}>` : linkUrl;
      const linkIssues = scanWorkflowMarkdownBody(`${validBase}\n[click](${linkDest})`);
      expect(linkIssues.some((x) => x.code === 'UNSAFE_LINK_PROTOCOL'), linkDest).toBe(true);
    }

    expect(
      scanWorkflowMarkdownBody(`${validBase}\n\`<script>alert(1)</script>\`\``).some((x) => x.code === 'RAW_HTML_NODE'),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n\`![x](https://evil.test/s.png)\`\``).some(
        (x) => x.code === 'EXTERNAL_IMAGE_EXFIL',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n\`\`\` \`\n<script>alert(1)</script>`).some(
        (x) => x.code === 'RAW_HTML_NODE',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n[id]: javascript:alert(1)`).some(
        (x) => x.code === 'UNSAFE_LINK_PROTOCOL',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n[id]: <&#106;avascript:alert(1)>`).some(
        (x) => x.code === 'UNSAFE_LINK_PROTOCOL',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n![shortcut-img]\n\n[shortcut-img]: https://evil.test/p.png`).some(
        (x) => x.code === 'EXTERNAL_IMAGE_EXFIL',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n<javascript:alert(1)>`).some((x) => x.code === 'UNSAFE_LINK_PROTOCOL'),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n<!DOCTYPE html>`).some((x) => x.code === 'RAW_HTML_NODE'),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n<!doctype html>`).some((x) => x.code === 'RAW_HTML_NODE'),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n<svg/onload=alert(1)>`).some((x) => x.code === 'RAW_HTML_NODE'),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n\\\`<script>alert(1)</script>\``).some((x) => x.code === 'RAW_HTML_NODE'),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n\\\`\`<script>alert(1)</script>\`\``).some(
        (x) => x.code === 'RAW_HTML_NODE',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n\`unclosed\n\n<script>alert(1)</script>\n\n\``).some(
        (x) => x.code === 'RAW_HTML_NODE',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n<img\nsrc=x onerror=alert(1)>`).some((x) => x.code === 'RAW_HTML_NODE'),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n[[[x]]](javascript:alert(1))`).some(
        (x) => x.code === 'UNSAFE_LINK_PROTOCOL',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n![[[x]]](https://evil.test/p.png)`).some(
        (x) => x.code === 'EXTERNAL_IMAGE_EXFIL',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n![a \\[ b](https://evil.test/p.png)`).some(
        (x) => x.code === 'EXTERNAL_IMAGE_EXFIL',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n\\![click](javascript:alert(1))`).some(
        (x) => x.code === 'UNSAFE_LINK_PROTOCOL',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n![click](javascript:alert(1))`).some(
        (x) => x.code === 'UNSAFE_LINK_PROTOCOL',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n[click](\njavascript:alert(1)\n)`).some(
        (x) => x.code === 'UNSAFE_LINK_PROTOCOL',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n![x](\nhttps://evil.test/p.png\n)`).some(
        (x) => x.code === 'EXTERNAL_IMAGE_EXFIL',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n[evil]:\njavascript:alert(1)`).some(
        (x) => x.code === 'UNSAFE_LINK_PROTOCOL',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n> [evil]: javascript:alert(1)`).some(
        (x) => x.code === 'UNSAFE_LINK_PROTOCOL',
      ),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n示例 \`\`<div class="demo">\`\``).some((x) => x.code === 'RAW_HTML_NODE'),
    ).toBe(false);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n\\\\\`<div class="demo">\``).some((x) => x.code === 'RAW_HTML_NODE'),
    ).toBe(false);
    expect(
      scanWorkflowMarkdownBody(`${validBase}\n\`line1\n<div class="demo">\nline2\``).some(
        (x) => x.code === 'RAW_HTML_NODE',
      ),
    ).toBe(false);

    const unsafePaths = [
      './',
      '.',
      '..',
      './.env',
      './.git/hooks/pre-commit',
      'inputs/.env',
      '.ssh/id_rsa',
      '../outside.md',
      '/etc/passwd',
      '~/secret',
      'C:\\Windows\\win.ini',
      './inputs/$HOME/a.md',
    ];
    for (const bad of unsafePaths) {
      expect(isSafeRelativeWorkspacePath(bad), bad).toBe(false);
    }
    expect(isSafeRelativeWorkspacePath('./inputs/sources/*.md')).toBe(true);
    expect(isSafeRelativeWorkspacePath('outputs/decisions/report.md')).toBe(true);
  });
});
