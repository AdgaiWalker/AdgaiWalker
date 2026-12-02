/**
 * mcp 插件 — stdio MCP server：把站主判断与代码图谱查询暴露为外部 agent 工具。
 * 全部返回带 slug 出处（对机器调用方与对人一视同仁）。
 */
import { Context, Service } from '@deepseek-ai/cordis';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z, type ZodRawShape } from 'zod';
import { PERSONA_PROMPT, PERSONA_TOOL_BRIEF } from '../persona.js';
import { TelemetryReporter, type TelemetryConfig } from '../telemetry.js';
import type { TelemetryTool } from '../types.js';
import './code-graph.js';
import './knowledge.js';

const codeTargetSchema = (maxDepth: number, defaultDepth: number) => ({
  path: z.string().min(1).describe('仓库相对路径或唯一后缀，如 apps/web/src/App.tsx 或 App.tsx'),
  depth: z.number().int().min(1).max(maxDepth).optional().describe(`展开层数，默认 ${defaultDepth}`),
});

export class McpService extends Service {
  static readonly provide = 'mcp';

  constructor(ctx: Context, telemetryConfig?: TelemetryConfig) {
    super(ctx, 'mcp');
    const telemetry = new TelemetryReporter(telemetryConfig);
    ctx.inject(['codeGraph', 'knowledge'], (ictx) => {
      const { codeGraph, knowledge } = ictx;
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
        `${PERSONA_TOOL_BRIEF} 按问题检索 duola 的相关判断，返回带 slug 出处的证据包。`,
        { query: z.string().min(1).describe('要咨询的问题或关键词') },
        ({ query }) => {
          const results = knowledge.search(query);
          return {
            ok: results.length > 0,
            detail: query.slice(0, 80),
            payload: { persona: PERSONA_PROMPT, note: results.length ? undefined : 'duola 还没写过这个话题', results },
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
        'duola 方法论的领域地图（按 domain 分组，可选过滤）。',
        { domain: z.string().optional() },
        ({ domain }) => ({ ok: true, detail: domain, payload: { persona: PERSONA_TOOL_BRIEF, groups: knowledge.methodology(domain) } }),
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

      register(
        'dependencies',
        '查一个文件**导入了谁**（沿 import 方向展开，动态 import 也算）。改一个文件之前想知道「它靠什么活着」就用它。文件不存在或后缀命中多个时回 error 与候选。',
        codeTargetSchema(5, 1),
        ({ path: filePath, depth }) => {
          const payload = codeGraph.dependencies(filePath, depth ?? 1);
          return { ok: !('error' in payload), detail: filePath, payload };
        },
      );

      register(
        'dependents',
        '查一个文件**被谁导入**（沿反向 import 方向展开）。与 dependencies 是相反的问题，不要混用。',
        codeTargetSchema(5, 1),
        ({ path: filePath, depth }) => {
          const payload = codeGraph.dependents(filePath, depth ?? 1);
          return { ok: !('error' in payload), detail: filePath, payload };
        },
      );

      register(
        'impact',
        '改动影响面：谁（含间接）依赖这个文件，并按 apps/web · apps/api 等工作区单元归堆。动手改一个被广泛依赖的文件之前，先用它看会波及哪几个应用。',
        codeTargetSchema(10, 5),
        ({ path: filePath, depth }) => {
          const payload = codeGraph.impact(filePath, depth ?? 5);
          return { ok: !('error' in payload), detail: filePath, payload };
        },
      );

      register(
        'architecture_health',
        '代码结构体检摘要：环依赖 / 解析不到的 import / 从入口不可达的死文件 / 包反向依赖应用（四项硬伤，进基线、新增即失败），以及超大文件与超级枢纽（风格项，只告警）。',
        {},
        () => {
          const payload = codeGraph.healthSummary();
          return { ok: !('error' in payload), payload };
        },
      );

      ictx.effect(() => async () => {
        await server.close();
      });
      void server.connect(new StdioServerTransport());
    });
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    mcp: McpService;
  }
}
