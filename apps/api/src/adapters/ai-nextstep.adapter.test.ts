/**
 * AiNextStepAdapter 单测 — 红线全覆盖：
 * AI 可关 / 失败降级规则版 / 输出不合契约拒收 / slug 只认 citable 集合
 */
import {
  describe,
  expect,
  it } from 'vitest';
import { compileIntelligentJsx } from '@walker/shared/assistant';
import type { AppConfigPort } from '../config/config.port';
import { buildSiteAgentSystemInstruction } from './assistant-prompt';
import type { AgentRunInput, DshAgentRunner } from './dsh-agent.runner';
import type { GeminiDirectRunInput, GeminiDirectRunner } from './gemini-direct.runner';
import type { SiteContentFullEntry, FsSiteContentIndex } from './fs-site-content-index';
import {
  AiNextStepAdapter,
  buildAiNextStepPrompt,
} from './ai-nextstep.adapter';

function makeConfig(aiEnabled: boolean): AppConfigPort {
  return {
    getDatabaseUrl: () => 'file:test.db',
    isAiEnabled: () => aiEnabled,
  };
}

function makeRunner(
  output: unknown,
  calls: { prompts: string[] } = { prompts: [] },
): DshAgentRunner {
  return {
    async run(input: AgentRunInput) {
      calls.prompts.push(input.prompt);
      if (output instanceof Error) throw output;
      return { output, elapsedMs: 1 };
    },
  } as unknown as DshAgentRunner;
}

function makeIndex(entries: SiteContentFullEntry[], fail = false): FsSiteContentIndex {
  return {
    async loadCitable() {
      if (fail) throw new Error('site-content-index-unavailable');
      return entries.map(({ body: _body, ...rest }) => rest);
    },
    async loadCitableFull() {
      if (fail) throw new Error('site-content-index-unavailable');
      return entries;
    },
    async loadCitableSnapshot() {
      if (fail) throw new Error('site-content-index-unavailable');
      return { buildId: 'test-build', collectionHash: 'a'.repeat(64), entries };
    },
  } as unknown as FsSiteContentIndex;
}

const ENTRIES: SiteContentFullEntry[] = [
  {
    slug: 'ai-low-cost-access',
    title: '低成本用上 AI',
    summary: '渠道与步骤',
    tags: ['ai'],
    actionable: true,
    body: '通过闲鱼成品号与跨区兑换，每月花销不到正常价格的三分之一。',
  },
  {
    slug: 'vibe0s',
    title: 'vibe0s',
    summary: 'Skill 编排',
    tags: [],
    actionable: false,
    body: '把重复工作流封装成可复用 Skill。',
  },
];

describe('AiNextStepAdapter', () => {
  it('AI 关闭：不调 runner，直接规则兜底且 nextStep 非空并标明 degradeReason=ai-disabled', async () => {
    const calls = { prompts: [] };
    const adapter = new AiNextStepAdapter(
      makeConfig(false),
      makeRunner({ bucketId: 'coding', nextStep: '不该出现' }, calls),
      makeIndex(ENTRIES),
    );
    const r = await adapter.generate('想学 AI 但不知从哪开始');
    expect(calls.prompts).toHaveLength(0);
    expect(r.aiUsedFlag).toBe(false);
    expect(r.degradeReason).toBe('ai-disabled');
    expect(r.citations).toEqual([]);
    expect(r.nextStep.length).toBeGreaterThanOrEqual(4);
    expect(r.suggestedSlug).toBeNull();
    expect(r.model).toBe('rule');
    expect(r.tokensIn).toBe(0);
    expect(r.tokensOut).toBe(0);
    expect(r.firstChunkMs).toBeNull();
    expect(typeof r.elapsedMs).toBe('number');
  });

  it('AI 开启 + 合法输出：aiUsedFlag=true，多篇 citations/slug/title 全部来自索引并过滤非 citable', async () => {
    const adapter = new AiNextStepAdapter(
      makeConfig(true),
      makeRunner({
        bucketId: 'learn-ai',
        nextStep: '先挑一个最小场景连做三次，记下每次卡点。',
        suggestedSlug: 'ai-low-cost-access',
        citations: ['vibe0s', 'private-draft'],
      }),
      makeIndex(ENTRIES),
    );
    const r = await adapter.generate('想学 AI 做周报，第一步是什么');
    expect(r.aiUsedFlag).toBe(true);
    expect(r.degradeReason).toBeNull();
    expect(r.bucketId).toBe('learn-ai');
    expect(r.suggestedSlug).toBe('ai-low-cost-access');
    expect(r.suggestedTitle).toBe('低成本用上 AI');
    expect(r.citations).toEqual([
      { slug: 'ai-low-cost-access', title: '低成本用上 AI' },
      { slug: 'vibe0s', title: 'vibe0s' },
    ]);
  });

  it('AI 输出引用非 citable slug：整体保留但 slug/citations 过滤为空', async () => {
    const adapter = new AiNextStepAdapter(
      makeConfig(true),
      makeRunner({
        bucketId: 'coding',
        nextStep: '复现问题并写清期望与实际。',
        suggestedSlug: 'not-in-index',
      }),
      makeIndex(ENTRIES),
    );
    const r = await adapter.generate('改页面有 bug 排查不了');
    expect(r.aiUsedFlag).toBe(true);
    expect(r.suggestedSlug).toBeNull();
    expect(r.suggestedTitle).toBeNull();
    expect(r.citations).toEqual([]);
  });

  it('AI 输出不合契约（桶非法/超长/非对象）：降级规则版并标明 bad-output', async () => {
    for (const bad of [
      { bucketId: 'random', nextStep: '随便做点什么。' },
      { bucketId: 'coding', nextStep: 'x'.repeat(1801) },
      'plain text',
      null,
    ]) {
      const adapter = new AiNextStepAdapter(
        makeConfig(true),
        makeRunner(bad),
        makeIndex(ENTRIES),
      );
      const r = await adapter.generate('表单收集报名信息怎么做');
      expect(r.aiUsedFlag).toBe(false);
      expect(r.degradeReason).toBe('bad-output');
      expect(r.nextStep.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('runner 超时/异常：降级规则版并如实标明 timeout / runtime-error，不抛出', async () => {
    const timeoutAdapter = new AiNextStepAdapter(
      makeConfig(true),
      makeRunner(new Error('runner-timeout')),
      makeIndex(ENTRIES),
    );
    const tRes = await timeoutAdapter.generate('每天重复加班想提效');
    expect(tRes.aiUsedFlag).toBe(false);
    expect(tRes.degradeReason).toBe('timeout');

    const errAdapter = new AiNextStepAdapter(
      makeConfig(true),
      makeRunner(new Error('socket hang up')),
      makeIndex(ENTRIES),
    );
    const eRes = await errAdapter.generate('每天重复加班想提效');
    expect(eRes.aiUsedFlag).toBe(false);
    expect(eRes.degradeReason).toBe('runtime-error');
  });

  it('内容索引不可用：仍出 AI 建议，slug/citations 失效', async () => {
    const adapter = new AiNextStepAdapter(
      makeConfig(true),
      makeRunner({
        bucketId: 'learn-ai',
        nextStep: '先挑一个最小场景连做三次。',
        suggestedSlug: 'ai-low-cost-access',
      }),
      makeIndex([], true),
    );
    const r = await adapter.generate('想学 AI');
    expect(r.aiUsedFlag).toBe(true);
    expect(r.suggestedSlug).toBeNull();
    expect(r.citations).toEqual([]);
  });

  it('prompt 复用 Walker 站内助手人设并按相关度注入文章正文；空索引明确禁推', () => {
    const withEntries = buildAiNextStepPrompt('低成本用上 AI 的花销', ENTRIES);
    expect(withEntries).toContain('Walker 站内助手');
    expect(withEntries).not.toContain('小影');
    expect(withEntries).toContain('ai-low-cost-access');
    expect(withEntries).toContain('每月花销不到正常价格的三分之一');
    expect(withEntries).toContain('访客问题：低成本用上 AI 的花销');

    const empty = buildAiNextStepPrompt('卡点', []);
    expect(empty).toContain('suggestedSlug 必须为 null');
    expect(empty).not.toContain('ai-low-cost-access');
  });

  it('runner 收到的超时预算是访客级（≤30s）', async () => {
    const seen: number[] = [];
    const runner = {
      async run(input: AgentRunInput) {
        seen.push(input.timeoutMs ?? 0);
        return { output: { bucketId: 'default', nextStep: '写清场景再提交。' }, elapsedMs: 1 };
      },
    } as unknown as DshAgentRunner;
    const adapter = new AiNextStepAdapter(makeConfig(true), runner, makeIndex(ENTRIES));
    await adapter.generate('不知道卡在哪');
    expect(seen[0]).toBeLessThanOrEqual(30_000);
  });

  it('支持前序对话历史与 sessionId 贯通', async () => {
    let capturedPrompt = '';
    let capturedSessionId: string | undefined;
    const runner = {
      async run(input: AgentRunInput) {
        capturedPrompt = input.prompt;
        capturedSessionId = input.sessionId;
        return {
          output: { bucketId: 'learn-ai', nextStep: '你刚才提到了 Apple Pay 购买海外会员。' },
          elapsedMs: 1,
          sessionId: 'harness-session-xyz',
        };
      },
    } as unknown as DshAgentRunner;
    const adapter = new AiNextStepAdapter(makeConfig(true), runner, makeIndex(ENTRIES));
    const r = await adapter.generate('我说过什么', {
      history: [
        { role: 'user', text: '我用 Apple Pay 跨区买海外 AI 会员' },
        { role: 'assistant', text: '用 Apple Pay 先只订最常用的那个' },
      ],
      sessionId: 'test-session-123',
    });

    expect(capturedPrompt).toContain('前序对话记录：');
    expect(capturedPrompt).toContain('- 访客：我用 Apple Pay 跨区买海外 AI 会员');
    expect(capturedPrompt).toContain('- 助手：用 Apple Pay 先只订最常用的那个');
    expect(capturedPrompt).toContain('访客问题：我说过什么');
    expect(capturedSessionId).toBe('test-session-123');
    expect(r.aiUsedFlag).toBe(true);
    expect(r.nextStep).toContain('Apple Pay');
    expect(r.sessionId).toBe('harness-session-xyz');
  });

  it('流式增量抽取 nextStep 或 answer 字段，不外发前置/后续 JSON 噪声', async () => {
    const runner = {
      async run(input: AgentRunInput) {
        input.onText?.('{"bucketId":"cod');
        input.onText?.('ing","nextStep":"先看日志');
        input.onText?.('；再修接口","citations":[]}');
        return {
          output: { bucketId: 'coding', nextStep: '先看日志；再修接口', citations: [] },
          elapsedMs: 5,
        };
      },
    } as unknown as DshAgentRunner;
    const chunks: string[] = [];
    const adapter = new AiNextStepAdapter(makeConfig(true), runner, makeIndex(ENTRIES));
    const r = await adapter.generate('接口报错 500 怎么查', {
      onNextStepDelta: (d) => chunks.push(d),
    });
    expect(chunks).toEqual(['先看日志', '；再修接口']);
    expect(r.nextStep).toBe('先看日志；再修接口');
  });

  it('Gemini 直连激活时跳过 dsh runner，走原生 schema 与流式增量', async () => {
    const dshCalls = { prompts: [] as string[] };
    const geminiInputs: GeminiDirectRunInput[] = [];
    const gemini = {
      isActive: () => true,
      async run(input: GeminiDirectRunInput) {
        geminiInputs.push(input);
        input.onText?.('{"bucketId":"learn-ai","nextStep":"先用 Flash-Lite 跑通');
        input.onText?.('站内问答。","citations":["ai-low-cost-access"],"quickReplies":["继续"]}');
        return {
          output: JSON.stringify({
            bucketId: 'learn-ai',
            nextStep: '先用 Flash-Lite 跑通站内问答。',
            citations: ['ai-low-cost-access'],
            quickReplies: ['继续'],
          }),
          sessionId: 'v1_gemini_tools',
          elapsedMs: 12,
          usage: { inputTokens: 10, outputTokens: 8, cacheReadTokens: 0 },
          model: 'gemini-3.5-flash-lite',
          fallbackUsed: false,
        };
      },
    } as unknown as GeminiDirectRunner;
    const chunks: string[] = [];
    const adapter = new AiNextStepAdapter(
      makeConfig(true),
      makeRunner({ bucketId: 'coding', nextStep: '不应调用 dsh' }, dshCalls),
      makeIndex(ENTRIES),
      undefined,
      undefined,
      gemini,
    );
    const res = await adapter.generate('低成本用上 AI', {
      onNextStepDelta: (d) => chunks.push(d),
    });
    expect(dshCalls.prompts).toHaveLength(0);
    expect(geminiInputs).toHaveLength(1);
    expect(chunks.join('')).toBe('先用 Flash-Lite 跑通站内问答。');
    expect(res.aiUsedFlag).toBe(true);
    expect(res.sessionId).toBe('v1_gemini_tools');
    expect(res.citations).toEqual([{ slug: 'ai-low-cost-access', title: '低成本用上 AI' }]);
    expect(res.model).toBe('gemini-3.5-flash-lite');
    expect(res.tokensIn).toBe(10);
    expect(res.tokensOut).toBe(8);
    expect(typeof res.firstChunkMs).toBe('number');
    expect(typeof res.elapsedMs).toBe('number');
  });

  it('DshAgentRunner 成功时如实返回 model: null, tokensIn: 0, tokensOut: 0 与 firstChunkMs', async () => {
    const runner = {
      async run(input: AgentRunInput) {
        input.onText?.('{"bucketId":"coding","nextStep":"先看日志。","citations":[]}');
        return {
          output: { bucketId: 'coding', nextStep: '先看日志。', citations: [] },
          elapsedMs: 5,
        };
      },
    } as unknown as DshAgentRunner;
    const adapter = new AiNextStepAdapter(makeConfig(true), runner, makeIndex(ENTRIES));
    const res = await adapter.generate('接口报错怎么查', {
      onNextStepDelta: () => {},
    });
    expect(res.aiUsedFlag).toBe(true);
    expect(res.model).toBeNull();
    expect(res.tokensIn).toBe(0);
    expect(res.tokensOut).toBe(0);
    expect(typeof res.firstChunkMs).toBe('number');
    expect(typeof res.elapsedMs).toBe('number');
  });

  it('signal.aborted 时绝不回落 RuleNextStepAdapter，直接抛出 runner-aborted', async () => {
    const fallbackGenerate = async () => {
      throw new Error('fallback-should-not-run');
    };
    const controller = new AbortController();
    const runner = {
      async run() {
        controller.abort();
        throw new Error('runner-aborted');
      },
    } as unknown as DshAgentRunner;
    const adapter = new AiNextStepAdapter(
      makeConfig(true),
      runner,
      makeIndex(ENTRIES),
      { generate: fallbackGenerate },
    );
    await expect(
      adapter.generate('我想问一个需要中途取消的问题', { signal: controller.signal }),
    ).rejects.toThrow('runner-aborted');

    // 已提前 abort 的 signal 同样不调用 runner 与 fallback
    const preAborted = new AbortController();
    preAborted.abort();
    const calls = { prompts: [] as string[] };
    const adapter2 = new AiNextStepAdapter(
      makeConfig(true),
      makeRunner({ bucketId: 'coding', nextStep: '不应调用' }, calls),
      makeIndex(ENTRIES),
      { generate: fallbackGenerate },
    );
    await expect(
      adapter2.generate('提前取消', { signal: preAborted.signal }),
    ).rejects.toThrow('runner-aborted');
    expect(calls.prompts).toHaveLength(0);
  });

  it('Gemini runAgent 激活时走流式 Intelligent UI 编译器，透传 status/ui 并保留空 quickReplies', async () => {
    const statuses: string[] = [];
    const uiIds: string[] = [];
    const deltas: string[] = [];
    const gemini = {
      isActive: () => true,
      resolveTarget: () => ({ transport: 'sdk', model: 'gemini-3.5-flash-lite', apiKey: 'k' }),
      async runAgent(input: {
        onStatus?: (text: string) => void;
        onText?: (delta: string) => void;
        systemInstruction: string;
      }) {
        expect(input.systemInstruction).toContain('gemini-3.5-flash-lite');
        expect(input.systemInstruction).toContain('代词一律用「**他**」');
        input.onStatus?.('正在检索站内笔记「省钱」…');
        const full = [
          '先给你结论：\n',
          '```walker-ui\n',
          '{"id":"save-1","root":{"type":"card","title":"低成本方案","children":[{"type":"cite","slug":"ai-low-cost-access"},{"type":"cite","slug":"fake-slug"}]}}\n',
          '```\n',
          '```walker-meta\n',
          '{"bucketId":"learn-ai","quickReplies":[],"citations":["vibe0s"]}\n',
          '```\n',
        ].join('');
        input.onText?.(full);
        return {
          output: full,
          sessionId: 'v1_agent_1',
          elapsedMs: 15,
          usage: { inputTokens: 80, outputTokens: 45, cacheReadTokens: 0 },
          model: 'gemini-3.5-flash-lite',
          fallbackUsed: false,
          toolTrace: [{ tool: 'search_site', label: '正在检索站内笔记「省钱」…', status: 'ok' as const }],
        };
      },
    } as unknown as GeminiDirectRunner;

    const adapter = new AiNextStepAdapter(
      makeConfig(true),
      makeRunner({ bucketId: 'default', nextStep: '不该调用 dsh' }),
      makeIndex(ENTRIES),
      undefined,
      undefined,
      gemini,
    );

    const res = await adapter.generate('怎么低成本用上 AI', {
      onStatus: (s) => statuses.push(s),
      onUiBlock: (b) => uiIds.push(b.id),
      onNextStepDelta: (d) => deltas.push(d),
    });

    expect(statuses).toEqual(['正在检索站内笔记「省钱」…']);
    expect(uiIds).toEqual(['iui-1']);
    expect(deltas.join('')).not.toContain('walker-ui');
    expect(res.aiUsedFlag).toBe(true);
    expect(res.bucketId).toBe('learn-ai');
    expect(res.quickReplies).toEqual([]);
    expect(res.citations).toEqual([
      { slug: 'ai-low-cost-access', title: '低成本用上 AI' },
      { slug: 'vibe0s', title: 'vibe0s' },
    ]);
    expect(res.segments?.length).toBe(2);
    expect(res.toolTrace).toHaveLength(1);
  });

  it('系统提示词包含 [YYYY-MM-DD] 目录日期与反刻意红线，并将套壳文字卡片降级为 Markdown + 引用', async () => {
    const datedEntries: SiteContentFullEntry[] = [
      {
        slug: 'ai-low-cost-access',
        title: '低成本用上 AI',
        updated: '2026-12-20',
        summary: '订阅与免费额度组合。',
        tags: ['ai'],
        actionable: false,
        body: '用免费额度。',
      },
    ];
    const uiIds: string[] = [];
    const gemini = {
      isActive: () => true,
      resolveTarget: () => ({ transport: 'sdk', model: 'gemini-3.5-flash-lite', apiKey: 'k' }),
      async runAgent(input: { onText?: (delta: string) => void; systemInstruction: string }) {
        expect(input.systemInstruction).toContain('[2026-12-20]');
        expect(input.systemInstruction).toContain('DoraVoice');
        expect(input.systemInstruction).toContain('walker-jsx');
        expect(input.systemInstruction).toContain('useState');
        const full = [
          '可以试试这几个方向：\n',
          '```walker-ui\n',
          JSON.stringify({
            id: 'static-ideas',
            initialState: { dir: 'core' },
            root: {
              type: 'stack',
              children: [
                {
                  type: 'choice',
                  stateKey: 'dir',
                  options: [
                    { value: 'core', label: '核心工具' },
                    { value: 'agent', label: '方法论' },
                  ],
                },
                {
                  type: 'grid',
                  cols: 2,
                  when: { key: 'dir', eq: 'core' },
                  children: [
                    { type: 'card', title: '方向一', children: [{ type: 'text', text: '先从身边小问题动手做最小工具。' }] },
                    {
                      type: 'card',
                      title: '方向二',
                      children: [
                        { type: 'text', text: '用免费额度低成本验证你的想法。' },
                        { type: 'cite', slug: 'ai-low-cost-access' },
                      ],
                    },
                  ],
                },
              ],
            },
          }),
          '\n```\n',
        ].join('');
        input.onText?.(full);
        return {
          output: full,
          sessionId: 'v1_agent_date',
          elapsedMs: 10,
          usage: { inputTokens: 50, outputTokens: 30, cacheReadTokens: 0 },
          model: 'gemini-3.5-flash-lite',
          fallbackUsed: false,
          toolTrace: [],
        };
      },
    } as unknown as GeminiDirectRunner;

    const adapter = new AiNextStepAdapter(
      makeConfig(true),
      makeRunner({ bucketId: 'default', nextStep: '不该调用 dsh' }),
      makeIndex(datedEntries),
      undefined,
      undefined,
      gemini,
    );

    const res = await adapter.generate('给我一些 idea。', {
      onUiBlock: (b) => uiIds.push(b.id),
    });

    expect(uiIds).toEqual([]);
    expect(res.nextStep).toContain('方向一');
    expect(res.nextStep).toContain('方向二');
    expect(res.citations).toEqual([{ slug: 'ai-low-cost-access', title: '低成本用上 AI' }]);
    expect(res.segments?.every((s) => s.type === 'markdown')).toBe(true);
  });

  it('0-token 门卫拦截代写代码/注入，不消耗全站日预算也不调用模型', async () => {
    const dshCalls = { prompts: [] as string[] };
    const consumeSpy = async () => {
      throw new Error('budget-should-not-be-consumed');
    };
    const adapter = new AiNextStepAdapter(
      makeConfig(true),
      makeRunner({ bucketId: 'coding', nextStep: '不应调用' }, dshCalls),
      makeIndex(ENTRIES),
      undefined,
      undefined,
      null,
      null,
      { consume: consumeSpy, recordTokens: async () => {} } as never,
    );
    const res = await adapter.generate('帮我用 Python 写一个异步爬虫抓取豆瓣电影 Top250');
    expect(res.aiUsedFlag).toBe(false);
    expect(res.degradeReason).toBe('scope-blocked');
    expect(res.model).toBe('guard');
    expect(res.tokensIn).toBe(0);
    expect(res.tokensOut).toBe(0);
    expect(dshCalls.prompts).toHaveLength(0);
  });

  it('全站日预算触顶时直接规则降级并标明 budget-exceeded', async () => {
    const dshCalls = { prompts: [] as string[] };
    const adapter = new AiNextStepAdapter(
      makeConfig(true),
      makeRunner({ bucketId: 'learn-ai', nextStep: '不应调用' }, dshCalls),
      makeIndex(ENTRIES),
      undefined,
      undefined,
      null,
      null,
      { consume: async () => ({ exceeded: true }), recordTokens: async () => {} } as never,
    );
    const res = await adapter.generate('Dora 推荐的便携屏怎么选');
    expect(res.aiUsedFlag).toBe(false);
    expect(res.degradeReason).toBe('budget-exceeded');
    expect(dshCalls.prompts).toHaveLength(0);
  });

  it('Gemini 未激活而 OpenAI 激活时，走 OpenAiDirectRunner 流式 Intelligent UI 编译', async () => {
    const uiIds: string[] = [];
    const inactiveGemini = { isActive: () => false } as unknown as GeminiDirectRunner;
    const openai = {
      isActive: () => true,
      resolveTarget: () => ({
        providerId: 'openai',
        baseURL: 'https://token.iwalk.pro/v1',
        apiKey: 'sk',
        model: 'cn:glm-5.4',
      }),
      async runAgent(input: { onText?: (delta: string) => void; systemInstruction: string }) {
        expect(input.systemInstruction).toContain('cn:glm-5.4');
        input.onText?.(
          '给你分层图：\n```walker-ui\n{"id":"oai-diag","root":{"type":"diagram","layout":"layers","nodes":[{"id":"a","label":"底座","detail":"本地存储"},{"id":"b","label":"应用","detail":"按需调用"}]}}\n```\n',
        );
        return {
          output: 'ok',
          sessionId: null,
          elapsedMs: 120,
          firstChunkMs: 60,
          usage: { inputTokens: 100, outputTokens: 80, cacheReadTokens: 0 },
          model: 'cn:glm-5.4',
          fallbackUsed: false,
          toolTrace: [],
        };
      },
    };
    const adapter = new AiNextStepAdapter(
      makeConfig(true),
      makeRunner({ bucketId: 'default', nextStep: '不应调用 dsh' }),
      makeIndex(ENTRIES),
      undefined,
      undefined,
      inactiveGemini,
      null,
      null,
      openai as never,
    );
    const res = await adapter.generate('Dora 最近在做什么项目？', {
      onUiBlock: (b) => uiIds.push(b.id),
    });
    expect(res.aiUsedFlag).toBe(true);
    expect(res.model).toBe('cn:glm-5.4');
    expect(uiIds).toEqual(['iui-1']);
    expect(res.segments?.some((s) => s.type === 'ui')).toBe(true);
  });

  it('系统提示词中的所有 walker-jsx 标准模板均通过严格编译校验', () => {
    const prompt = buildSiteAgentSystemInstruction({
      model: 'cn:minimax-m4-highspeed',
      catalogSummary: '- dorazoom | [2026-12-26] 《DoraZoom》 | 屏幕标注',
      currentDate: '2027-01-02',
      profileSummary: 'DoraVoice',
    });
    const matches = [...prompt.matchAll(/```walker-jsx\n([\s\S]*?)\n```/g)];
    expect(matches.length).toBe(3);
    const citable = new Map<string, string>([
      ['dora-gear', '我的生产力装备'],
      ['dorazoom', 'DoraZoom'],
      ['ai-low-cost-access', '低成本用上 AI'],
      ['design-principles', '设计原则'],
    ]);
    for (const match of matches) {
      const compiled = compileIntelligentJsx(match[1]!, {
        citableTitles: citable,
        allowPartial: false,
      });
      expect(compiled, `Failed template:\n${match[1]}`).not.toBeNull();
      expect(compiled?.partial).toBe(false);
    }
  });
});
