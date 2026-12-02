import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_ANSWER_MAX_LENGTH,
  ASSISTANT_MAX_CITATIONS,
  DEGRADE_REASONS,
  diagnoseAssistantOutput,
  extractStreamedAnswer,
  extractStreamedNextStep,
  isValidAssistantBody,
  sanitizeAnswerText,
  type AssistantRunResult,
} from './assistant.js';

const CITABLE = new Set(['used-macbook-guide', 'ai-low-cost-access', 'cc-intro']);

describe('diagnoseAssistantOutput（助手 Run 合同与失败诊断）', () => {
  it.each([
    ['今天天气不错，我们聊聊别的。', 'JSON'],
    ['{"citations":[]}', 'answer'],
    ['{"answer":"hi"}', '过短'],
    [JSON.stringify({ answer: 'x'.repeat(ASSISTANT_ANSWER_MAX_LENGTH + 1) }), '过长'],
    [null, '对象'],
  ])('非法输出拒收并给出诊断原因: %s', (raw, expectedReason) => {
    const res = diagnoseAssistantOutput(raw, CITABLE);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain(expectedReason);
  });

  it.each([
    ['直接对象', { answer: 'duola 是一位艺术生。', citations: ['used-macbook-guide', { slug: 'cc-intro' }] }, 'duola 是一位艺术生。', ['used-macbook-guide', 'cc-intro']],
    ['JSON 字符串', JSON.stringify({ answer: '先读入门教程再动手。', citations: [] }), '先读入门教程再动手。', []],
    ['markdown 围栏', '```json\n{"answer":"推荐先读入门教程。","citations":["cc-intro"]}\n```', '推荐先读入门教程。', ['cc-intro']],
    ['前后夹散文', '好的：\n{"answer":"先读入门教程，再动手实践。","citations":[]}\n希望有帮助。', '先读入门教程，再动手实践。', []],
    ['丢弃非法/重复引用', { answer: '推荐从这篇开始读起。', citations: ['draft', 'cc-intro', 'cc-intro', 42, { slug: 'ai-low-cost-access' }] }, '推荐从这篇开始读起。', ['cc-intro', 'ai-low-cost-access']],
  ])('合法输出解析 (%s)', (_label, raw, answer, slugs) => {
    const res = diagnoseAssistantOutput(raw, CITABLE);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.answer).toBe(answer);
      expect(res.value.citations.map((c) => c.slug)).toEqual(slugs);
    }
  });

  it('citations 超过上限截断', () => {
    const res = diagnoseAssistantOutput({
      answer: '多引用场景下只保留前几条。',
      citations: ['used-macbook-guide', 'cc-intro', 'ai-low-cost-access', 'used-macbook-guide'],
    }, CITABLE);
    expect(res.ok && res.value.citations).toHaveLength(ASSISTANT_MAX_CITATIONS);
  });
});

describe('提问校验 / sanitize / 观测 P1 / 流式抽取', () => {
  it.each([
    ['你好', true],
    ['  你好  ', true],
    ['hi', true],
    ['好', false],
    ['   ', false],
  ])('isValidAssistantBody(%j) -> %s', (body, ok) => {
    expect(isValidAssistantBody(body)).toBe(ok);
  });

  it('sanitizeAnswerText 与流式字段抽取', () => {
    expect(sanitizeAnswerText('看[这篇](/posts/x)<b>hi</b>\n\n\n\n尾  \n末')).toBe('看这篇bhi/b\n\n尾\n末');
    expect(extractStreamedAnswer('{"answer":"你好')).toBe('你好');
    expect(extractStreamedAnswer('{ "answer" : "换行\\n引号\\"\\\\","citations":[]}')).toBe('换行\n引号"\\');
    expect(extractStreamedAnswer('{"ans')).toBe('');
    expect(extractStreamedNextStep('{"bucketId":"coding","nextStep":"先看日志\\n再\\"缩\\"","quickReplies":[]}')).toBe('先看日志\n再"缩"');
    expect(extractStreamedNextStep('{"bucketId":"coding","next')).toBe('');
  });

  it('DEGRADE_REASONS 与 AssistantRunResult 形状', () => {
    expect(DEGRADE_REASONS).toContain('bad-output');
    const ai: AssistantRunResult = {
      answer: 'AI 回答。', citations: [{ slug: 'cc-intro' }], sessionId: 's1', aiUsedFlag: true, elapsedMs: 3200,
      usage: { inputTokens: 1850, outputTokens: 340, cacheReadTokens: 1620 }, firstChunkMs: 820, queueWaitMs: 40, degradeReason: null,
    };
    expect(ai.usage?.cacheReadTokens).toBe(1620);
  });
});
