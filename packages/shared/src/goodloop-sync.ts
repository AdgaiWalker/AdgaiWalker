/**
 * Goodloop（goodloop.si）后台发布共享契约、树结构校验与纯不可变树变更工具（零 IO）。
 * 供 apps/api 与 apps/admin 共同复用，结构与 deepseek-bot-guide/content/goodloop-tree.json 严格一致。
 */
import { isOneOf } from './guards.js';
import { parseStreamSource } from './stream-river.js';
import type { TextDiffSummary } from './text-diff.js';

export const GOODLOOP_DEFAULT_SITE_URL = 'https://goodloop.si';
export const GOODLOOP_IWALK_SOURCE_PREFIX = 'iwalk:';

export const GOODLOOP_PUBLISH_STATES = [
  'IDLE',
  'COMMITTING',
  'VERIFYING',
  'LIVE',
  'VERIFY_TIMEOUT',
  'REMOVED',
  'FAILED',
] as const;

export type GoodloopPublishState = (typeof GOODLOOP_PUBLISH_STATES)[number];
export const isGoodloopPublishState = isOneOf(GOODLOOP_PUBLISH_STATES);

export const GOODLOOP_IN_PROGRESS_STATES = ['COMMITTING', 'VERIFYING'] as const;
export type GoodloopInProgressState = (typeof GOODLOOP_IN_PROGRESS_STATES)[number];
export const isGoodloopInProgressState = isOneOf(GOODLOOP_IN_PROGRESS_STATES);

export const GOODLOOP_ACTION_KINDS = ['publish', 'move', 'remove'] as const;
export type GoodloopActionKind = (typeof GOODLOOP_ACTION_KINDS)[number];
export const isGoodloopActionKind = isOneOf(GOODLOOP_ACTION_KINDS);

export interface GoodloopPageRef {
  doc: string;
  source?: string;
  sourcePublic?: boolean;
}

export interface GoodloopHomeNode {
  id: string;
  title: string;
  kind: 'home';
  route: string;
}

export interface GoodloopPageNode {
  id: string;
  title: string;
  kind: 'page';
  route: string;
}

export interface GoodloopGroupNode {
  id: string;
  title: string;
  kind: 'group';
  pages: GoodloopPageRef[];
}

export interface GoodloopSectionNode {
  id: string;
  title: string;
  kind: 'section';
  children?: GoodloopGroupNode[];
  pages?: GoodloopPageRef[];
}

export interface GoodloopExternalNode {
  id: string;
  title: string;
  kind: 'external';
  href: string;
}

export type GoodloopChildNode =
  | GoodloopHomeNode
  | GoodloopPageNode
  | GoodloopSectionNode
  | GoodloopGroupNode
  | GoodloopExternalNode;

export interface GoodloopTree {
  id: string;
  parentId: string | null;
  children: GoodloopChildNode[];
}

export type GoodloopSourceInfo =
  | { kind: 'iwalk'; slug: string }
  | { kind: 'native' };

export interface GoodloopContainerSummary {
  id: string;
  title: string;
  pathTitles: string[];
  kind: 'section' | 'group';
  pages: GoodloopPageRef[];
}

export interface GoodloopTreePageSummary {
  doc: string;
  title: string;
  groupId: string;
  groupTitle: string;
  groupPath: string[];
  index: number;
  sourceKind: 'iwalk' | 'native';
  sourceSlug: string | null;
  url: string;
  hasMdxComponents: boolean;
}

export interface GoodloopSlugLocation {
  slug: string;
  doc: string;
  title: string;
  groupId: string;
  groupTitle: string;
  groupPath: string[];
  index: number;
  url: string;
}

export interface GoodloopPublishRecord {
  doc: string;
  slug: string | null;
  action: GoodloopActionKind;
  state: GoodloopPublishState;
  idempotencyKey: string;
  commit: string | null;
  expectedTitle: string | null;
  expectedSnippet: string | null;
  removedFile?: boolean;
  url: string;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  updatedAt: string;
}

export interface GoodloopTreeResponse {
  enabled: boolean;
  goodloopOrigin: string;
  tree: GoodloopTree | null;
  containers: GoodloopContainerSummary[];
  pageTitles: Record<string, string>;
  pages: GoodloopTreePageSummary[];
  locationsBySlug: Record<string, GoodloopSlugLocation>;
  recordsByDoc: Record<string, GoodloopPublishRecord>;
  recordsBySlug: Record<string, GoodloopPublishRecord>;
  error?: string | null;
}

export interface GoodloopStatusMapResponse {
  enabled: boolean;
  goodloopOrigin: string;
  recordsByDoc: Record<string, GoodloopPublishRecord>;
  recordsBySlug: Record<string, GoodloopPublishRecord>;
  locationsBySlug: Record<string, GoodloopSlugLocation>;
}

export interface GoodloopStatusItemResponse {
  enabled: boolean;
  goodloopOrigin: string;
  slug: string;
  location: GoodloopSlugLocation | null;
  record: GoodloopPublishRecord | null;
}

export type GoodloopInsertPosition = 'first' | 'last' | { after: string };
export type GoodloopMovePosition = GoodloopInsertPosition | { index: number };

export type GoodloopPublishTarget =
  | { mode: 'insert'; groupId: string; position: GoodloopInsertPosition }
  | { mode: 'replace'; doc: string };

export interface GoodloopPublishPreviewRequest {
  slug: string;
  target?: GoodloopPublishTarget;
}

export interface GoodloopUnresolvedWikiLink {
  raw: string;
  targetSlug: string;
  label: string;
}

export interface GoodloopResolvedWikiLink {
  raw: string;
  targetSlug: string;
  label: string;
  destination: 'goodloop' | 'iwalk';
  href: string;
}

export interface GoodloopReferencedAnchor {
  anchor: string;
  referencedBy: string[];
  presentInNew: boolean;
}

export interface GoodloopPublishPreviewResponse {
  slug: string;
  title: string;
  doc: string;
  url: string;
  mode: 'insert' | 'replace' | 'update';
  targetGroupId: string;
  targetGroupTitle: string;
  markdown: string;
  existingMarkdown: string | null;
  diff: TextDiffSummary;
  referencedAnchors: GoodloopReferencedAnchor[];
  unresolvedWikiLinks: GoodloopUnresolvedWikiLink[];
  resolvedWikiLinks: GoodloopResolvedWikiLink[];
  replacedHasComponents: boolean;
  existingLocation: GoodloopSlugLocation | null;
  warnings: string[];
}

export interface GoodloopPublishRequest {
  slug: string;
  target?: GoodloopPublishTarget;
  confirm: true;
  idempotencyKey?: string;
}

export interface GoodloopMoveRequest {
  doc: string;
  targetGroupId: string;
  position: GoodloopMovePosition;
  confirm: true;
  idempotencyKey?: string;
}

export interface GoodloopRemoveRequest {
  doc: string;
  confirm: true;
  idempotencyKey?: string;
}

export interface GoodloopMutationResponse {
  record: GoodloopPublishRecord;
  deduplicated?: boolean;
  tree: GoodloopTree | null;
  warnings?: string[];
}

const VALID_TREE_KINDS = new Set(['home', 'page', 'section', 'group', 'external']);
const GOODLOOP_DOC_ID_RE = /^[a-z0-9][\w-]*(?:\/[\w-]+)*$/i;
const GOODLOOP_PAGE_ROUTE_RE = /^\/[\w-]+(?:\/[\w-]+)*$/;

export function isValidGoodloopDocId(doc: string): boolean {
  return GOODLOOP_DOC_ID_RE.test(doc) && !doc.includes('..');
}

export function formatGoodloopIwalkSource(slug: string): string {
  return `${GOODLOOP_IWALK_SOURCE_PREFIX}${slug.trim()}`;
}

export function parseGoodloopSource(source?: string | null): GoodloopSourceInfo {
  if (typeof source === 'string' && source.startsWith(GOODLOOP_IWALK_SOURCE_PREFIX)) {
    const slug = source.slice(GOODLOOP_IWALK_SOURCE_PREFIX.length).trim();
    if (slug) return { kind: 'iwalk', slug };
  }
  return { kind: 'native' };
}

export function buildGoodloopDocUrl(goodloopOrigin: string, doc: string): string {
  const base = goodloopOrigin.replace(/\/+$/, '');
  const cleanDoc = doc.replace(/^\/+/, '');
  return `${base}/start/${cleanDoc.split('/').map(encodeURIComponent).join('/')}`;
}

export function validateGoodloopTree(
  input: unknown,
): { ok: boolean; docs: string[]; errors: string[] } {
  const errors: string[] = [];
  const docs: string[] = [];
  const seenNodeIds = new Set<string>();
  const seenDocs = new Set<string>();
  const seenRoutes = new Set<string>();
  let handbookSections = 0;

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, docs, errors: ['根节点必须是 JSON 对象'] };
  }

  const root = input as Record<string, unknown>;
  if (typeof root.id !== 'string' || !root.id.trim()) {
    errors.push('根节点缺少非空字符串 id');
  } else {
    seenNodeIds.add(root.id);
  }
  if (root.parentId !== null) {
    errors.push('根节点 parentId 必须为 null');
  }
  if (!Array.isArray(root.children) || root.children.length === 0) {
    errors.push('根节点 children 必须是非空数组');
    return { ok: false, docs, errors };
  }

  const validatePages = (pages: unknown, nodeId: string): void => {
    if (!Array.isArray(pages) || pages.length === 0) {
      errors.push(`节点 ${nodeId} 的 pages 必须是非空数组`);
      return;
    }
    for (const [index, entry] of pages.entries()) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        errors.push(`节点 ${nodeId} 的 pages[${index}] 必须是对象`);
        continue;
      }
      const page = entry as Record<string, unknown>;
      if (typeof page.doc !== 'string' || !isValidGoodloopDocId(page.doc)) {
        errors.push(`节点 ${nodeId} 的 pages[${index}].doc 非法：${String(page.doc)}`);
        continue;
      }
      if (page.source !== undefined && !parseStreamSource(typeof page.source === 'string' ? page.source : null)) {
        errors.push(`节点 ${nodeId} 的 pages[${index}].source 必须是合法的 <streamId>:<slug> 坐标`);
      }
      if (page.sourcePublic !== undefined && typeof page.sourcePublic !== 'boolean') {
        errors.push(`节点 ${nodeId} 的 pages[${index}].sourcePublic 必须是布尔值`);
      }
      if (seenDocs.has(page.doc)) {
        errors.push(`存在重复 doc：${page.doc}`);
      } else {
        seenDocs.add(page.doc);
        docs.push(page.doc);
      }
      const docRoute = `/start/${page.doc}`;
      if (seenRoutes.has(docRoute)) {
        errors.push(`存在重复 route：${docRoute}`);
      } else {
        seenRoutes.add(docRoute);
      }
    }
  };

  const validateNode = (rawNode: unknown, pathLabel: string, allowGroupOnly: boolean): void => {
    if (!rawNode || typeof rawNode !== 'object' || Array.isArray(rawNode)) {
      errors.push(`${pathLabel} 必须是对象`);
      return;
    }
    const node = rawNode as Record<string, unknown>;
    const id = typeof node.id === 'string' && node.id.trim() ? node.id : '';
    if (!id) {
      errors.push(`${pathLabel} 缺少非空 id`);
    } else if (seenNodeIds.has(id)) {
      errors.push(`存在重复节点 id：${id}`);
    } else {
      seenNodeIds.add(id);
    }

    if (typeof node.title !== 'string' || !node.title.trim()) {
      errors.push(`${pathLabel}(${id || 'unknown'}) 缺少非空 title`);
    }

    const kind = typeof node.kind === 'string' ? node.kind : '';
    if (!VALID_TREE_KINDS.has(kind)) {
      errors.push(`${pathLabel}(${id || 'unknown'}) 的 kind 非法：${String(node.kind)}`);
      return;
    }
    if (allowGroupOnly && kind !== 'group') {
      errors.push(`${pathLabel}(${id || 'unknown'}) 在 section.children 中必须为 group`);
      return;
    }

    if (kind === 'home') {
      if (typeof node.route !== 'string' || !node.route.startsWith('/')) {
        errors.push(`home 节点 ${id} 缺少以 / 开头的 route`);
      } else if (seenRoutes.has(node.route)) {
        errors.push(`存在重复 route：${node.route}`);
      } else {
        seenRoutes.add(node.route);
      }
    } else if (kind === 'page') {
      if (typeof node.route !== 'string' || !GOODLOOP_PAGE_ROUTE_RE.test(node.route)) {
        errors.push(`page 节点 ${id} 缺少合法 route`);
      } else if (seenRoutes.has(node.route)) {
        errors.push(`存在重复 route：${node.route}`);
      } else {
        seenRoutes.add(node.route);
      }
    } else if (kind === 'external') {
      if (typeof node.href !== 'string' || !/^https?:\/\//.test(node.href)) {
        errors.push(`external 节点 ${id} 缺少合法 http(s) href`);
      }
    } else if (kind === 'group') {
      validatePages(node.pages, id || pathLabel);
    } else if (kind === 'section') {
      const hasChildren = Array.isArray(node.children);
      const hasPages = Array.isArray(node.pages);
      if (hasChildren === hasPages) {
        errors.push(`section 节点 ${id} 必须且只能包含 children 或 pages 之一`);
      } else if (hasChildren) {
        handbookSections += 1;
        if (handbookSections > 1) errors.push('存在多个主手册 section');
        if ((node.children as unknown[]).length === 0) {
          errors.push(`section 节点 ${id} 的 children 不能为空`);
        }
        for (const [idx, child] of (node.children as unknown[]).entries()) {
          validateNode(child, `${pathLabel}.children[${idx}]`, true);
        }
      } else if (hasPages) {
        if (id === 'guide' || id === 'prototype' || id in Object.prototype) {
          errors.push(`section 侧栏 ID 保留：${id}`);
        }
        validatePages(node.pages, id || pathLabel);
      }
    }
  };

  for (const [idx, child] of root.children.entries()) {
    validateNode(child, `children[${idx}]`, false);
  }

  return { ok: errors.length === 0, docs, errors };
}

export function cloneGoodloopTree(tree: GoodloopTree): GoodloopTree {
  return {
    id: tree.id,
    parentId: tree.parentId,
    children: tree.children.map((node): GoodloopChildNode => {
      if (node.kind === 'home') return { ...node };
      if (node.kind === 'page') return { ...node };
      if (node.kind === 'external') return { ...node };
      if (node.kind === 'group') {
        return { ...node, pages: node.pages.map((p) => ({ ...p })) };
      }
      if (Array.isArray(node.children)) {
        return {
          ...node,
          children: node.children.map((g) => ({ ...g, pages: g.pages.map((p) => ({ ...p })) })),
        };
      }
      return { ...node, pages: (node.pages ?? []).map((p) => ({ ...p })) };
    }),
  };
}

export function listGoodloopContainers(tree: GoodloopTree): GoodloopContainerSummary[] {
  const out: GoodloopContainerSummary[] = [];
  for (const node of tree.children) {
    if (node.kind === 'group') {
      out.push({
        id: node.id,
        title: node.title,
        pathTitles: [node.title],
        kind: 'group',
        pages: node.pages.map((p) => ({ ...p })),
      });
    } else if (node.kind === 'section') {
      if (Array.isArray(node.children)) {
        for (const group of node.children) {
          out.push({
            id: group.id,
            title: group.title,
            pathTitles: [node.title, group.title],
            kind: 'group',
            pages: group.pages.map((p) => ({ ...p })),
          });
        }
      } else if (Array.isArray(node.pages)) {
        out.push({
          id: node.id,
          title: node.title,
          pathTitles: [node.title],
          kind: 'section',
          pages: node.pages.map((p) => ({ ...p })),
        });
      }
    }
  }
  return out;
}

function findMutablePagesByGroupId(
  tree: GoodloopTree,
  groupId: string,
): { pages: GoodloopPageRef[]; title: string; pathTitles: string[] } | null {
  for (const node of tree.children) {
    if (node.kind === 'group' && node.id === groupId) {
      return { pages: node.pages, title: node.title, pathTitles: [node.title] };
    }
    if (node.kind === 'section') {
      if (Array.isArray(node.children)) {
        for (const group of node.children) {
          if (group.id === groupId) {
            return { pages: group.pages, title: group.title, pathTitles: [node.title, group.title] };
          }
        }
      } else if (Array.isArray(node.pages) && node.id === groupId) {
        return { pages: node.pages, title: node.title, pathTitles: [node.title] };
      }
    }
  }
  return null;
}

export interface GoodloopPageMatch {
  page: GoodloopPageRef;
  groupId: string;
  groupTitle: string;
  groupPath: string[];
  index: number;
}

export function findGoodloopPageByDoc(tree: GoodloopTree, doc: string): GoodloopPageMatch | null {
  for (const container of listGoodloopContainers(tree)) {
    const index = container.pages.findIndex((p) => p.doc === doc);
    if (index !== -1) {
      return {
        page: container.pages[index]!,
        groupId: container.id,
        groupTitle: container.title,
        groupPath: container.pathTitles,
        index,
      };
    }
  }
  return null;
}

export function findGoodloopPageByIwalkSlug(
  tree: GoodloopTree,
  slug: string,
): GoodloopPageMatch | null {
  const expectedSource = formatGoodloopIwalkSource(slug);
  for (const container of listGoodloopContainers(tree)) {
    const index = container.pages.findIndex((p) => p.source === expectedSource);
    if (index !== -1) {
      return {
        page: container.pages[index]!,
        groupId: container.id,
        groupTitle: container.title,
        groupPath: container.pathTitles,
        index,
      };
    }
  }
  return null;
}

function resolveInsertionIndex(
  pages: readonly GoodloopPageRef[],
  position: GoodloopMovePosition,
): { ok: true; index: number } | { ok: false; code: string; message: string } {
  if (position === 'first') return { ok: true, index: 0 };
  if (position === 'last') return { ok: true, index: pages.length };
  if (typeof position === 'object' && position !== null) {
    if ('after' in position && typeof position.after === 'string') {
      const idx = pages.findIndex((p) => p.doc === position.after);
      if (idx === -1) {
        return { ok: false, code: 'after-doc-not-found', message: `目标分组中找不到参考页面 ${position.after}` };
      }
      return { ok: true, index: idx + 1 };
    }
    if ('index' in position && typeof position.index === 'number' && Number.isInteger(position.index)) {
      if (position.index < 0 || position.index > pages.length) {
        return { ok: false, code: 'invalid-position', message: `目标位置越界：${position.index}` };
      }
      return { ok: true, index: position.index };
    }
  }
  return { ok: false, code: 'invalid-position', message: '目标插入位置格式无效' };
}

export type GoodloopTreeMutationResult =
  | { ok: true; tree: GoodloopTree; groupId: string; groupTitle: string; index: number; page: GoodloopPageRef }
  | { ok: false; code: string; message: string };

export function applyGoodloopInsert(
  tree: GoodloopTree,
  input: { doc: string; source: string; sourcePublic?: boolean; groupId: string; position: GoodloopInsertPosition },
): GoodloopTreeMutationResult {
  if (!isValidGoodloopDocId(input.doc)) {
    return { ok: false, code: 'invalid-doc', message: `非法文档标识：${input.doc}` };
  }
  if (!parseStreamSource(input.source)) {
    return { ok: false, code: 'invalid-source', message: `非法来源坐标：${input.source}` };
  }
  const next = cloneGoodloopTree(tree);
  const target = findMutablePagesByGroupId(next, input.groupId);
  if (!target) {
    return { ok: false, code: 'invalid-target-group', message: `不可写入或不存在的目标格子：${input.groupId}` };
  }

  const parsedSource = parseGoodloopSource(input.source);
  const existingBySource =
    parsedSource.kind === 'iwalk' ? findGoodloopPageByIwalkSlug(next, parsedSource.slug) : null;
  const existingByDoc = findGoodloopPageByDoc(next, input.doc);

  if (existingByDoc && existingByDoc.page.source !== input.source) {
    return {
      ok: false,
      code: 'doc-already-exists',
      message: `页面 ${input.doc} 已存在，请改用「替换已有一页」模式`,
    };
  }

  if (existingBySource) {
    // 同一篇文章再次指定 insert：先校验不移空原分组，再从旧位置摘除并插入新位置
    const oldContainer = findMutablePagesByGroupId(next, existingBySource.groupId);
    if (oldContainer) {
      if (existingBySource.groupId !== input.groupId && oldContainer.pages.length <= 1) {
        return {
          ok: false,
          code: 'cannot-empty-group',
          message: `分组「${existingBySource.groupTitle}」至少需要保留 1 篇文章，无法移空`,
        };
      }
      oldContainer.pages.splice(existingBySource.index, 1);
    }
  }

  const pos = resolveInsertionIndex(target.pages, input.position);
  if (!pos.ok) return pos;

  const page: GoodloopPageRef = {
    doc: existingBySource?.page.doc ?? input.doc,
    source: input.source,
    ...(input.sourcePublic === false ? { sourcePublic: false } : {}),
  };
  target.pages.splice(pos.index, 0, page);
  return {
    ok: true,
    tree: next,
    groupId: input.groupId,
    groupTitle: target.title,
    index: pos.index,
    page,
  };
}

export function applyGoodloopReplace(
  tree: GoodloopTree,
  input: { doc: string; source: string; sourcePublic?: boolean },
): GoodloopTreeMutationResult {
  if (!parseStreamSource(input.source)) {
    return { ok: false, code: 'invalid-source', message: `非法来源坐标：${input.source}` };
  }
  const next = cloneGoodloopTree(tree);
  const match = findGoodloopPageByDoc(next, input.doc);
  if (!match) {
    return { ok: false, code: 'target-doc-not-found', message: `找不到可替换的页面：${input.doc}` };
  }

  const parsed = parseGoodloopSource(input.source);
  if (parsed.kind === 'iwalk') {
    const existingElsewhere = findGoodloopPageByIwalkSlug(next, parsed.slug);
    if (existingElsewhere && existingElsewhere.page.doc !== input.doc) {
      return {
        ok: false,
        code: 'slug-already-published-elsewhere',
        message: `文章 ${parsed.slug} 已发布为 Goodloop 页面 ${existingElsewhere.page.doc}，请先移出或直接更新原页面`,
      };
    }
  }

  const container = findMutablePagesByGroupId(next, match.groupId);
  if (!container) {
    return { ok: false, code: 'invalid-target-group', message: `目标格子不可写入：${match.groupId}` };
  }
  const page: GoodloopPageRef = {
    doc: input.doc,
    source: input.source,
    ...(input.sourcePublic === false ? { sourcePublic: false } : {}),
  };
  container.pages[match.index] = page;
  return {
    ok: true,
    tree: next,
    groupId: match.groupId,
    groupTitle: match.groupTitle,
    index: match.index,
    page,
  };
}

export function applyGoodloopMove(
  tree: GoodloopTree,
  input: { doc: string; targetGroupId: string; position: GoodloopMovePosition },
): GoodloopTreeMutationResult {
  const next = cloneGoodloopTree(tree);
  const existing = findGoodloopPageByDoc(next, input.doc);
  if (!existing) {
    return { ok: false, code: 'target-doc-not-found', message: `找不到待移动的页面：${input.doc}` };
  }
  const target = findMutablePagesByGroupId(next, input.targetGroupId);
  if (!target) {
    return { ok: false, code: 'invalid-target-group', message: `不可写入或不存在的目标格子：${input.targetGroupId}` };
  }

  if (
    typeof input.position === 'object' &&
    input.position !== null &&
    'after' in input.position &&
    input.position.after === input.doc
  ) {
    return { ok: false, code: 'invalid-position', message: '不能将页面移动到自身之后' };
  }

  const sourceContainer = findMutablePagesByGroupId(next, existing.groupId)!;
  if (existing.groupId !== input.targetGroupId && sourceContainer.pages.length <= 1) {
    return {
      ok: false,
      code: 'cannot-empty-group',
      message: `分组「${existing.groupTitle}」至少需要保留 1 篇文章，无法移空`,
    };
  }
  const [moved] = sourceContainer.pages.splice(existing.index, 1);
  if (!moved) {
    return { ok: false, code: 'target-doc-not-found', message: `找不到待移动的页面：${input.doc}` };
  }

  const pos = resolveInsertionIndex(target.pages, input.position);
  if (!pos.ok) return pos;

  target.pages.splice(pos.index, 0, moved);
  return {
    ok: true,
    tree: next,
    groupId: input.targetGroupId,
    groupTitle: target.title,
    index: pos.index,
    page: moved,
  };
}

export function applyGoodloopRemove(
  tree: GoodloopTree,
  doc: string,
):
  | { ok: true; tree: GoodloopTree; removed: GoodloopPageRef; groupId: string; groupTitle: string }
  | { ok: false; code: string; message: string } {
  const next = cloneGoodloopTree(tree);
  const existing = findGoodloopPageByDoc(next, doc);
  if (!existing) {
    return { ok: false, code: 'target-doc-not-found', message: `找不到待移出的页面：${doc}` };
  }
  const sourceContainer = findMutablePagesByGroupId(next, existing.groupId)!;
  if (sourceContainer.pages.length <= 1) {
    return {
      ok: false,
      code: 'cannot-empty-group',
      message: `分组「${existing.groupTitle}」至少需要保留 1 篇文章，无法移空`,
    };
  }
  const [removed] = sourceContainer.pages.splice(existing.index, 1);
  return {
    ok: true,
    tree: next,
    removed: removed!,
    groupId: existing.groupId,
    groupTitle: existing.groupTitle,
  };
}
