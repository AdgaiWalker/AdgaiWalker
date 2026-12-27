/**
 * mcp 插件 — stdio MCP server：把站主判断暴露为外部 agent 工具。
 * 全部返回带 slug 出处（对机器调用方与对人一视同仁）。
 */
import { Context, Service } from '@deepseek-ai/cordis';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { SITE_AUTHOR } from '@walker/shared/i18n';
import { z, type ZodRawShape } from 'zod';
import { PERSONA_PROMPT, PERSONA_TOOL_BRIEF } from '../persona.js';
import { TelemetryReporter, type TelemetryConfig } from '../telemetry.js';
import type { TelemetryTool } from '../types.js';
import './knowledge.js';

export class McpService extends Service {
  static readonly provide = 'mcp';

  constructor(ctx: Context, telemetryConfig?: TelemetryConfig) {
    super(ctx, 'mcp');
    const telemetry = new TelemetryReporter(telemetryConfig);
    ctx.inject(['knowledge'], (ictx) => {
      const { knowledge } = ictx;
      const server = new McpServer({ name: 'walker-judgment', version: '0.1.0' });

      const register = <S extends ZodRawShape>(
        name: TelemetryTool,
        description: string,
        shape: S,
        run: (args: z.infer<z.ZodObject<S>>) => { payload: unknown; ok: boolean; detail?: string },
      ) => {
        server.registerTool(
          name,
          { description, inputSchema: z.object(shape) },
          async (args) => {
            const { payload, ok, detail } = run(args as z.infer<z.ZodObject<S>>);
            telemetry.record({ tool: name, ok, ...(detail ? { detail } : {}) });
            return { content: [{ type: 'text' as const, text: JSON.stringify(payload) }] };
          },
        );
      };

      register(
        'search_judgment',
        `${PERSONA_TOOL_BRIEF} 按问题检索 ${SITE_AUTHOR.name} 的相关判断，返回带 slug 出处的证据包。`,
        { query: z.string().min(1).describe('要咨询的问题或关键词') },
        ({ query }) => {
          const results = knowledge.search(query);
          return {
            ok: results.length > 0,
            detail: query.slice(0, 80),
            payload: { persona: PERSONA_PROMPT, note: results.length ? undefined : `${SITE_AUTHOR.name} 还没写过这个话题`, results },
          };
        },
      );

      register(
        'read_article',
        '精读一篇判断原文（仅 aiUsePolicy.readable 的文章可读）。',
        { slug: z.string().min(1) },
        ({ slug }) => {
          const entry = knowledge.get(slug);
          if (!entry) return { ok: false, detail: slug, payload: { error: 'not-readable', slug, hint: 'slug 不存在或该文不可读给机器' } };
          const { readable: _r, citable: _c, ...doc } = entry;
          return { ok: true, detail: slug, payload: doc };
        },
      );

      register(
        'list_methodology',
        `${SITE_AUTHOR.name} 方法论的领域地图（按 domain 分组，可选过滤；快照模式下附带标签分组）。`,
        { domain: z.string().optional() },
        ({ domain }) => {
          const groups = knowledge.methodology(domain);
          return {
            ok: true,
            detail: domain,
            payload: {
              persona: PERSONA_TOOL_BRIEF,
              groups,
              ...(knowledge.isSnapshotMode
                ? {
                    mode: 'snapshot',
                    note: '公开快照模式不携带 domain/intent 元数据，已附按标签聚合的 tagGroups。',
                    tagGroups: knowledge.methodologyByTag(),
                  }
                : {}),
            },
          };
        },
      );

      register(
        'list_citable',
        '全部可引用判断的清单（slug + 标题 + 领域）。',
        {},
        () => {
          const list = knowledge.citableList();
          return { ok: true, payload: { count: list.length, list } };
        },
      );

      register(
        'neighbors',
        '沿正文互引结构导航：返回某篇文章在 depth 跳内的邻居与连线。不可引用的文章只回存在性与位置，不回摘要。',
        { slug: z.string().min(1), depth: z.number().int().min(1).max(5).optional().describe('展开层数，默认 1') },
        ({ slug, depth }) => {
          const result = knowledge.neighbors(slug, depth ?? 1);
          return result
            ? { ok: true, detail: slug, payload: { persona: PERSONA_TOOL_BRIEF, ...result } }
            : { ok: false, detail: slug, payload: { error: 'not-readable', slug, hint: 'slug 不在机器可读范围内（aiUsePolicy.readable=false 或不存在）' } };
        },
      );

      ictx.effect(() => async () => {
        await server.close();
      });
      void server.connect(new StdioServerTransport()).catch((err) => {
        process.stderr.write(`[mcp] connect failed: ${String(err)}\n`);
      });
    });
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    mcp: McpService;
  }
}
