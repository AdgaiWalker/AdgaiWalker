import { describe, expect, it } from 'vitest';
import {
  applyGoodloopInsert,
  applyGoodloopMove,
  applyGoodloopRemove,
  applyGoodloopReplace,
  buildGoodloopDocUrl,
  findGoodloopPageByIwalkSlug,
  formatGoodloopIwalkSource,
  listGoodloopContainers,
  parseGoodloopSource,
  validateGoodloopTree,
  type GoodloopTree,
} from './goodloop-sync.js';

function sampleTree(): GoodloopTree {
  return {
    id: 'goodloop',
    parentId: null,
    children: [
      { id: 'home', title: 'DIYBOT 工作手册', kind: 'home', route: '/' },
      {
        id: 'prompt-handbook',
        title: 'Prompt 手册',
        kind: 'section',
        children: [
          { id: 'guide', title: '手册说明', kind: 'group', pages: [{ doc: 'handbook' }] },
          {
            id: 'beginner',
            title: '入门',
            kind: 'group',
            pages: [{ doc: 'first-task' }, { doc: 'install' }],
          },
          { id: 'apprentice', title: '学徒', kind: 'group', pages: [{ doc: 'apprentice' }] },
          {
            id: 'expert',
            title: '高手',
            kind: 'group',
            pages: [{ doc: 'advanced' }, { doc: 'review-bot' }],
          },
        ],
      },
      { id: 'information', title: '信息', kind: 'section', pages: [{ doc: 'information' }] },
      { id: 'tools', title: '工具', kind: 'section', pages: [{ doc: 'tools' }] },
      { id: 'log', title: '日志', kind: 'section', pages: [{ doc: 'log' }] },
      { id: 'about', title: '关于', kind: 'page', route: '/about' },
      {
        id: 'github',
        title: 'GitHub',
        kind: 'external',
        href: 'https://github.com/AdgaiWalker/deepseek-bot-guide',
      },
    ],
  };
}

describe('goodloop-sync shared tree helpers', () => {
  it('validates canonical goodloop-tree.json and lists all mutable containers', () => {
    const tree = sampleTree();
    const res = validateGoodloopTree(tree);
    expect(res.ok).toBe(true);
    expect(res.docs).toEqual([
      'handbook',
      'first-task',
      'install',
      'apprentice',
      'advanced',
      'review-bot',
      'information',
      'tools',
      'log',
    ]);
    expect(listGoodloopContainers(tree).map((c) => c.id)).toEqual([
      'guide',
      'beginner',
      'apprentice',
      'expert',
      'information',
      'tools',
      'log',
    ]);
  });

  it('inserts at first/after/last and shifts existing pages cleanly', () => {
    const first = applyGoodloopInsert(sampleTree(), {
      doc: 'my-first',
      source: formatGoodloopIwalkSource('my-first'),
      groupId: 'beginner',
      position: 'first',
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const beginner = listGoodloopContainers(first.tree).find((c) => c.id === 'beginner')!;
    expect(beginner.pages.map((p) => p.doc)).toEqual(['my-first', 'first-task', 'install']);
    expect(findGoodloopPageByIwalkSlug(first.tree, 'my-first')?.index).toBe(0);

    const after = applyGoodloopInsert(first.tree, {
      doc: 'my-mid',
      source: formatGoodloopIwalkSource('my-mid'),
      groupId: 'beginner',
      position: { after: 'first-task' },
    });
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    const beginnerAfter = listGoodloopContainers(after.tree).find((c) => c.id === 'beginner')!;
    expect(beginnerAfter.pages.map((p) => p.doc)).toEqual([
      'my-first',
      'first-task',
      'my-mid',
      'install',
    ]);

    const badHome = applyGoodloopInsert(sampleTree(), {
      doc: 'x',
      source: 'iwalk:x',
      groupId: 'home',
      position: 'first',
    });
    expect(badHome.ok).toBe(false);
  });

  it('replaces existing doc keeping URL/doc id and supports move & remove', () => {
    const replaced = applyGoodloopReplace(sampleTree(), {
      doc: 'first-task',
      source: 'iwalk:new-first-task',
    });
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    const found = findGoodloopPageByIwalkSlug(replaced.tree, 'new-first-task');
    expect(found?.page).toEqual({ doc: 'first-task', source: 'iwalk:new-first-task' });
    expect(parseGoodloopSource(found?.page.source)).toEqual({ kind: 'iwalk', slug: 'new-first-task' });
    expect(buildGoodloopDocUrl('https://goodloop.si/', 'first-task')).toBe(
      'https://goodloop.si/start/first-task',
    );

    const moved = applyGoodloopMove(replaced.tree, {
      doc: 'first-task',
      targetGroupId: 'tools',
      position: 'last',
    });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(listGoodloopContainers(moved.tree).find((c) => c.id === 'beginner')!.pages.map((p) => p.doc)).toEqual(['install']);
    expect(listGoodloopContainers(moved.tree).find((c) => c.id === 'tools')!.pages.map((p) => p.doc)).toEqual(['tools', 'first-task']);

    const removed = applyGoodloopRemove(moved.tree, 'first-task');
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(removed.removed).toEqual({ doc: 'first-task', source: 'iwalk:new-first-task' });
    expect(listGoodloopContainers(removed.tree).flatMap((c) => c.pages).some((p) => p.doc === 'first-task')).toBe(false);
  });

  it('enforces Goodloop navigation invariants (page route collisions, reserved sidebar IDs, non-empty groups, source format)', () => {
    const base = sampleTree();
    expect(applyGoodloopInsert(base, {
      doc: 'x',
      source: 'iwalk:x',
      groupId: 'about',
      position: 'first',
    }).ok).toBe(false);

    const routeCollision = structuredClone(base);
    routeCollision.children.push({ id: 'dup-route', title: 'Dup', kind: 'page', route: '/start/first-task' });
    expect(validateGoodloopTree(routeCollision).ok).toBe(false);

    const reservedSidebar = structuredClone(base);
    reservedSidebar.children.push({ id: 'guide', title: 'Reserved', kind: 'section', pages: [{ doc: 'r1' }] });
    expect(validateGoodloopTree(reservedSidebar).ok).toBe(false);

    const secondHandbook = structuredClone(base);
    secondHandbook.children.push({
      id: 'handbook-2',
      title: 'HB2',
      kind: 'section',
      children: [{ id: 'g2', title: 'G2', kind: 'group', pages: [{ doc: 'extra-doc' }] }],
    });
    expect(validateGoodloopTree(secondHandbook).ok).toBe(false);

    const badSource = structuredClone(base);
    const info = badSource.children.find((n) => n.id === 'information');
    if (info?.kind === 'section' && info.pages) {
      info.pages[0] = { doc: 'information', source: 'not-a-valid-source' };
    }
    expect(validateGoodloopTree(badSource).ok).toBe(false);

    // Cannot empty a single-page group/section via remove or cross-group move
    const removeOnly = applyGoodloopRemove(base, 'handbook');
    expect(removeOnly.ok).toBe(false);
    if (!removeOnly.ok) expect(removeOnly.code).toBe('cannot-empty-group');

    const moveOnly = applyGoodloopMove(base, {
      doc: 'handbook',
      targetGroupId: 'tools',
      position: 'last',
    });
    expect(moveOnly.ok).toBe(false);
    if (!moveOnly.ok) expect(moveOnly.code).toBe('cannot-empty-group');

    // sourcePublic: false is preserved for unpublished sources and omitted for public ones
    const privateIns = applyGoodloopInsert(base, {
      doc: 'priv-draft',
      source: 'iwalk:priv-draft',
      sourcePublic: false,
      groupId: 'tools',
      position: 'last',
    });
    expect(privateIns.ok).toBe(true);
    if (privateIns.ok) {
      expect(privateIns.page).toEqual({ doc: 'priv-draft', source: 'iwalk:priv-draft', sourcePublic: false });
      expect(validateGoodloopTree(privateIns.tree).ok).toBe(true);
    }

    const badSourcePublic = structuredClone(base);
    const logNode = badSourcePublic.children.find((n) => n.id === 'log');
    if (logNode?.kind === 'section' && logNode.pages) {
      (logNode.pages[0] as Record<string, unknown>).sourcePublic = 'no';
    }
    expect(validateGoodloopTree(badSourcePublic).ok).toBe(false);
  });
});
