import { describe, expect, it } from 'vitest';
import {
  parseAiNextStepOutput,
  ruleNextStep,
} from './nextstep.js';

const CITABLE = new Set(['ai-low-cost-access', 'vibe0s']);

describe('nextStep AI 输出契约', () => {
  it('合法输出与 JSON 字符串都能解析，非 citable slug 降为 null，并清洗文本', () => {
    const ok = parseAiNextStepOutput({
      bucketId: 'learn-ai',
      nextStep: '看[这篇](/posts/x)  <b>hi</b>\n换行  ',
      suggestedSlug: 'ai-low-cost-access',
      quickReplies: ['海外支付怎么搞', '提示词总写不好'],
    }, CITABLE);
    expect(ok).toEqual({
      bucketId: 'learn-ai',
      nextStep: '看这篇 bhi/b 换行',
      suggestedSlug: 'ai-low-cost-access',
      quickReplies: ['海外支付怎么搞', '提示词总写不好'],
    });

    const wrapped = parseAiNextStepOutput(
      JSON.stringify({ bucketId: 'writing', nextStep: '先写五条大纲再扩写。', suggestedSlug: 'draft-post' }),
      CITABLE,
    );
    expect(wrapped?.suggestedSlug).toBeNull();
    expect(wrapped?.quickReplies?.length).toBeGreaterThan(0);
  });

  it.each([
    { bucketId: 'random', nextStep: '做点什么。' },
    { bucketId: 'Learn-AI', nextStep: '做点什么。' },
    { bucketId: 'coding' },
    { bucketId: 'coding', nextStep: '长'.repeat(201) },
    { bucketId: 'coding', nextStep: '<svg viewBox="0 0 100 100"></svg>' },
    { bucketId: 'coding', nextStep: '```python\ndef snake(): pass\n```' },
    '不是 JSON',
    null,
  ])('非法输入拒收: %j', (raw) => {
    expect(parseAiNextStepOutput(raw, CITABLE)).toBeNull();
  });
});

describe('nextStep 桶命中规则', () => {
  it('触发词按桶匹配且无触发词回退 default', () => {
    expect(ruleNextStep('公众号文章写不出来，卡在选题').bucketId).toBe('writing');
    expect(ruleNextStep('随便说点什么').bucketId).toBe('default');
  });
});
