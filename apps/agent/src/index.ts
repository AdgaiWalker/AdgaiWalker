/**
 * 判断代理 v1 组合入口 — Cordis 面（TODO-AGENT A0）。
 * 用法：pnpm --filter @walker/agent start（stdio MCP server）
 */
import path from 'node:path';
import process from 'node:process';
import { Context } from '@deepseek-ai/cordis';
import { CodeGraphService } from './plugins/code-graph.js';
import { KnowledgeService } from './plugins/knowledge.js';
import { McpService } from './plugins/mcp.js';

const contentPath = process.env.WALKER_CONTENT_JSON;
const snapshotDir =
  process.env.WALKER_PUBLIC_SNAPSHOT_DIR ?? path.resolve(process.cwd(), '../api/data/public-snapshots');
const codeGraphPath =
  process.env.WALKER_CODE_GRAPH_JSON ?? path.resolve(process.cwd(), '../web/src/generated/codegraph.json');
const codeGraphHealthPath =
  process.env.WALKER_CODE_GRAPH_HEALTH_JSON ?? path.resolve(process.cwd(), '../web/src/generated/codegraph-health.json');

const ctx = new Context();
await ctx.plugin(KnowledgeService, contentPath ? { contentPath } : { snapshotDir });
await ctx.plugin(CodeGraphService, { codeGraphPath, healthPath: codeGraphHealthPath });
await ctx.plugin(McpService);
