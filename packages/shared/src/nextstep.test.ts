import { describe, expect, it } from 'vitest';
import {
  parseAiNextStepOutput,
  ruleNextStep,
} from './nextstep.js';

const CITABLE = new Set(['ai-low-cost-access', 'vibe0s']);

describe('nextStep AI 输出契约', () => {
  it('合法输出与 JSON 字符串都能解析，保留 Markdown 换行，支持多篇 citations 过滤与 suggestedSlug 同步', () => {
    const ok = parseAiNextStepOutput({
      bucketId: 'learn-ai',
      nextStep: '看[这篇](/posts/x)  <b>hi</b>\n换行  ',
      suggestedSlug: 'ai-low-cost-access',
      citations: ['vibe0s', 'draft-post', 'ai-low-cost-access'],
      quickReplies: ['海外支付怎么搞', '提示词总写不好'],
    }, CITABLE);
    expect(ok).toEqual({
      bucketId: 'learn-ai',
      nextStep: '看这篇  bhi/b\n换行',
      suggestedSlug: 'ai-low-cost-access',
      citations: [{ slug: 'ai-low-cost-access' }, { slug: 'vibe0s' }],
      quickReplies: ['海外支付怎么搞', '提示词总写不好'],
    });

    const answerOnly = parseAiNextStepOutput(
      JSON.stringify({ answer: 'Dora 在文章里提到：\n\n- 第一步\n- 第二步', citations: ['vibe0s', 'draft-post'] }),
      CITABLE,
    );
    expect(answerOnly?.bucketId).toBe('default');
    expect(answerOnly?.suggestedSlug).toBe('vibe0s');
    expect(answerOnly?.citations).toEqual([{ slug: 'vibe0s' }]);
    expect(answerOnly?.nextStep).toContain('\n\n- 第一步');

    const wrapped = parseAiNextStepOutput(
      JSON.stringify({ bucketId: 'writing', nextStep: '先写五条大纲再扩写。', suggestedSlug: 'draft-post' }),
      CITABLE,
    );
    expect(wrapped?.suggestedSlug).toBeNull();
    expect(wrapped?.citations).toEqual([]);
    expect(wrapped?.quickReplies?.length).toBeGreaterThan(0);
  });

  it.each([
    { bucketId: 'random', nextStep: '做点什么。' },
    { bucketId: 'Learn-AI', nextStep: '做点什么。' },
    { bucketId: 'coding' },
    { bucketId: 'coding', nextStep: '长'.repeat(1801) },
    { bucketId: 'coding', nextStep: '<svg viewBox="0 0 100 100"></svg>' },
    { bucketId: 'coding', nextStep: '```python\ndef snake(): pass\n```' },
    '不是 JSON',
    null,
  ])('非法输入拒收: %j', (raw) => {
    expect(parseAiNextStepOutput(raw, CITABLE)).toBeNull();
  });
});

describe('nextStep 桶命中规则', () => {
  it('触发词按桶匹配且无触发词回退 default；打招呼返回友好引导而非生硬字数提示', () => {
    expect(ruleNextStep('公众号文章写不出来，卡在选题').bucketId).toBe('writing');
    expect(ruleNextStep('随便说点什么').bucketId).toBe('default');
    const greeting = ruleNextStep('你好');
    expect(greeting.bucketId).toBe('default');
    expect(greeting.nextStep).toContain('Walker 站内助手');
    expect(greeting.nextStep).not.toContain('至少 10 个字');
  });
});
