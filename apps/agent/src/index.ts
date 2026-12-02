/**
 * 判断代理 v1 组合入口 — Cordis 面（TODO-AGENT A0）。
 * 用法：pnpm --filter @walker/agent start（stdio MCP server）
 */
import path from 'node:path';
import process from 'node:process';
import { Context } from '@deepseek-ai/cordis';
import { KnowledgeService } from './plugins/knowledge.js';
import { McpService } from './plugins/mcp.js';

const contentPath = process.env.WALKER_CONTENT_JSON;
const snapshotDir =
  process.env.WALKER_PUBLIC_SNAPSHOT_DIR ?? path.resolve(process.cwd(), '../api/data/public-snapshots');

const ctx = new Context();
await ctx.plugin(KnowledgeService, contentPath ? { contentPath } : { snapshotDir });
await ctx.plugin(McpService);
