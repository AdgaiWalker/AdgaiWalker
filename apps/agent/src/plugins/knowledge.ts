/**
 * knowledge 插件 — 公开上下文只读与 API 同源的已核验公开快照（fail-closed）；
 * 私有开发读取须显式给 contentPath（content.json），两者不混用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { Context, Service } from '@deepseek-ai/cordis';
import {
  buildKnowledgeGraph,
  findGraphNode,
  graphNeighbors,
  noteNodeId,
  type GraphNode,
  type KnowledgeGraph,
} from '@walker/shared/graph';
import { isPublicSlugDenied } from '@walker/shared/ops';
import type { KnowledgeEntry, MethodologyGroup, SearchHit } from '../types.js';
import { readDenyState, readPrivateDevEntries, readPublicSnapshotEntries } from './knowledge-loader.js';

export interface KnowledgeConfig {
  contentPath?: string;
  snapshotDir?: string;
  watch?: boolean;
  watchDebounceMs?: number;
}

export interface KnowledgeVersion {
  collectionHash: string | null;
  revision: number;
  count: number;
}

export interface KnowledgeUpdatedEvent {
  collectionHash: string | null;
  count: number;
  revision: number;
}

export interface KnowledgeReloadFailedEvent {
  reason: string;
}

export type NeighborNode = {
  id: string;
  kind: GraphNode['kind'];
  slug: string;
  title: string;
  citable: boolean;
  summary?: string;
};

export type NeighborsResult = {
  center: NeighborNode;
  depth: number;
  nodes: NeighborNode[];
  edges: Array<{ source: string; target: string; kind: string }>;
};

const DEFAULT_WATCH_DEBOUNCE_MS = 60;
const SEARCH_SCORE = { title: 3, tag: 2, summary: 1 } as const;

interface PreparedEntry {
  entry: KnowledgeEntry;
  titleLower: string;
  summaryLower: string;
  tagsLower: string[];
}

function prepareEntries(entries: readonly KnowledgeEntry[]): PreparedEntry[] {
  return entries.map((entry) => ({
    entry,
    titleLower: entry.title.toLowerCase(),
    summaryLower: entry.summary.toLowerCase(),
    tagsLower: entry.tags.map((tag) => tag.toLowerCase()),
  }));
}

export class KnowledgeService extends Service {
  static readonly provide = 'knowledge';

  private entries: KnowledgeEntry[] = [];
  private preparedEntries: PreparedEntry[] = [];
  private bySlug = new Map<string, KnowledgeEntry>();
  private graph!: KnowledgeGraph;
  private readonly snapshotDir: string | null = null;
  private readonly contentPath: string | null = null;
  private readonly watchEnabled: boolean;
  private readonly watchDebounceMs: number;
  private collectionHash: string | null = null;
  private fingerprint = '';
  private revision = 0;

  constructor(ctx: Context, config: KnowledgeConfig) {
    super(ctx, 'knowledge');
    if (config.contentPath) {
      this.contentPath = path.resolve(config.contentPath);
    } else if (config.snapshotDir) {
      this.snapshotDir = path.resolve(config.snapshotDir);
    } else {
      throw new Error('knowledge: 缺少内容来源（contentPath 或 snapshotDir）');
    }
    this.watchEnabled = config.watch ?? true;
    this.watchDebounceMs = Math.max(0, config.watchDebounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS);

    this.applyLoadedState(this.loadState());
  }

  private applyLoadedState(loaded: ReturnType<KnowledgeService['loadState']>): void {
    this.entries = loaded.entries;
    this.preparedEntries = prepareEntries(loaded.entries);
    this.bySlug = new Map(loaded.entries.map((entry) => [entry.slug, entry]));
    this.graph = loaded.graph;
    this.collectionHash = loaded.collectionHash;
    this.fingerprint = loaded.fingerprint;
    this.revision += 1;
  }

  get isSnapshotMode(): boolean {
    return this.snapshotDir !== null;
  }

  /** Cordis 插件激活钩子：用 ctx.effect 托管文件监听，Fiber 卸载时句柄与定时器自动归零。 */
  [Service.init](): void {
    if (!this.watchEnabled) return;
    const watchDir = this.snapshotDir ?? path.dirname(this.contentPath!);
    const targetName = this.snapshotDir ? 'active.json' : path.basename(this.contentPath!);
    const watchBase = path.basename(watchDir);

    this.ctx.effect(() => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let closed = false;
      const scheduleReload = () => {
        if (closed) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          if (!closed) this.reload();
        }, this.watchDebounceMs);
        timer.unref?.();
      };
      const watcher = fs.watch(watchDir, (_eventType, filename) => {
        if (closed) return;
        const name = filename ? filename.toString() : '';
        if (name && name !== targetName && name !== watchBase) return;
        scheduleReload();
      });
      watcher.on('error', (err) => {
        if (!closed) this.ctx.emit('knowledge/reload-failed', { reason: err.message });
      });
      // 闭合 constructor 读取与 fs.watch(FSEvents) 绑定之间的启动窗口竞态；无变更时指纹 O(1) 跳过
      scheduleReload();
      return () => {
        closed = true;
        if (timer) clearTimeout(timer);
        watcher.close();
      };
    }, 'knowledge:watch');
  }

  get version(): KnowledgeVersion {
    return { collectionHash: this.collectionHash, revision: this.revision, count: this.entries.length };
  }

  /** 按需或响应磁盘变更重新加载索引；校验失败保留旧基线。 */
  reload(): boolean {
    try {
      const next = this.loadState();
      if (next.fingerprint === this.fingerprint) return false;
      this.applyLoadedState(next);
      this.ctx.emit('knowledge/updated', { collectionHash: this.collectionHash, count: this.entries.length, revision: this.revision });
      return true;
    } catch (e) {
      this.ctx.emit('knowledge/reload-failed', { reason: e instanceof Error ? e.message : String(e) });
      return false;
    }
  }

  neighbors(slug: string, depth = 1): NeighborsResult | null {
    const denyState = readDenyState(this.snapshotDir);
    if (isPublicSlugDenied(denyState, slug)) return null;
    const center = findGraphNode(this.graph, noteNodeId(slug));
    if (!center) return null;
    const hood = graphNeighbors(this.graph, center.id, depth);

    const toNode = (node: GraphNode): NeighborNode => {
      const entry = node.kind === 'note' ? this.bySlug.get(node.slug) : undefined;
      const citable = entry?.citable === true && !isPublicSlugDenied(denyState, node.kind === 'note' ? node.slug : '');
      const title = node.kind === 'note' ? node.title
        : node.kind === 'tag' ? `#${node.tag}`
        : node.kind === 'ghost' ? node.slug
        : node.path.split('/').pop() ?? node.path;
      return {
        id: node.id, kind: node.kind,
        slug: node.kind === 'note' || node.kind === 'ghost' ? node.slug : '',
        title, citable,
        ...(citable && entry?.summary ? { summary: entry.summary } : {}),
      };
    };

    return {
      center: toNode(center),
      depth: hood.depth,
      nodes: hood.nodes.map(toNode),
      edges: hood.edges.map(({ source, target, kind }) => ({ source, target, kind })),
    };
  }

  search(query: string, limit = 10): SearchHit[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const denyState = readDenyState(this.snapshotDir);
    const hits: Array<{ entry: KnowledgeEntry; score: number; why: string }> = [];
    for (const item of this.preparedEntries) {
      const { entry, titleLower, summaryLower, tagsLower } = item;
      if (!entry.citable || isPublicSlugDenied(denyState, entry.slug)) continue;
      let score = 0;
      const reasons: string[] = [];
      if (titleLower.includes(q)) { score += SEARCH_SCORE.title; reasons.push('标题命中'); }
      if (tagsLower.some((lt) => lt.includes(q) || q.includes(lt))) { score += SEARCH_SCORE.tag; reasons.push('标签命中'); }
      if (summaryLower.includes(q)) { score += SEARCH_SCORE.summary; reasons.push('摘要命中'); }
      if (score > 0) hits.push({ entry, score, why: reasons.join('、') });
    }
    return hits
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ entry, why }) => ({ slug: entry.slug, title: entry.title, summary: entry.summary, tags: entry.tags, why }));
  }

  get(slug: string): KnowledgeEntry | null {
    if (isPublicSlugDenied(readDenyState(this.snapshotDir), slug)) return null;
    const hit = this.bySlug.get(slug);
    return hit && hit.readable ? hit : null;
  }

  methodology(domain?: string): MethodologyGroup[] {
    const groups = new Map<string, MethodologyGroup>();
    for (const e of this.citablePool().filter((entry) => !domain || entry.domain === domain)) {
      const key = e.domain ?? '未分类';
      const g = groups.get(key) ?? { domain: key, count: 0, intents: [], titles: [] };
      g.count += 1;
      if (e.intent && !g.intents.includes(e.intent)) g.intents.push(e.intent);
      if (g.titles.length < 8) g.titles.push(e.title);
      groups.set(key, g);
    }
    return [...groups.values()].sort((a, b) => b.count - a.count);
  }

  methodologyByTag(): Array<{ tag: string; count: number; titles: string[] }> {
    const groups = new Map<string, { tag: string; count: number; titles: string[] }>();
    for (const e of this.citablePool()) {
      for (const tag of e.tags.length > 0 ? e.tags : ['未打标签']) {
        const g = groups.get(tag) ?? { tag, count: 0, titles: [] };
        g.count += 1;
        if (g.titles.length < 8) g.titles.push(e.title);
        groups.set(tag, g);
      }
    }
    return [...groups.values()].sort((a, b) => b.count - a.count);
  }

  citableList(): Array<{ slug: string; title: string; domain?: string }> {
    return this.citablePool().map(({ slug, title, domain }) => ({ slug, title, domain }));
  }

  private citablePool(): KnowledgeEntry[] {
    const denyState = readDenyState(this.snapshotDir);
    return this.entries.filter((e) => e.citable && !isPublicSlugDenied(denyState, e.slug));
  }

  private loadState() {
    const loaded = this.contentPath ? readPrivateDevEntries(this.contentPath) : readPublicSnapshotEntries(this.snapshotDir!);
    if (loaded.entries.length === 0) throw new Error('knowledge: 可读条目为 0，拒绝空索引启动');
    const graph = buildKnowledgeGraph({
      items: loaded.entries.map((entry) => ({
        slug: entry.slug, title: entry.title, date: '', type: entry.form ?? '',
        domain: entry.domain ?? '', tags: entry.tags, summary: entry.summary, body: entry.body,
      })),
      now: new Date().toISOString(),
    });
    return { ...loaded, graph };
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    knowledge: KnowledgeService;
  }
  interface Events {
    'knowledge/updated'(event: KnowledgeUpdatedEvent): void;
    'knowledge/reload-failed'(event: KnowledgeReloadFailedEvent): void;
  }
}
