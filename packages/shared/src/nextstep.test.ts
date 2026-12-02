import { describe, expect, it } from 'vitest';
import {
  AI_NEXT_STEP_MAX_LENGTH,
  isNextStepBucketId,
  matchNextStepBucket,
  matchedNextStepTrigger,
  nextStepBucketLabel,
  parseAiNextStepOutput,
  sanitizeNextStepText,
} from './nextstep.js';

const CITABLE = new Set(['ai-low-cost-access', 'vibe0s']);

describe('nextStep AI 输出契约', () => {
  it('合法输出与 JSON 字符串都能解析，非 citable slug 降为 null', () => {
    const ok = parseAiNextStepOutput({
      bucketId: 'learn-ai',
      nextStep: '先挑一个最小场景，连做三次。',
      suggestedSlug: 'ai-low-cost-access',
      quickReplies: ['海外支付怎么搞', '提示词总写不好'],
    }, CITABLE);
    expect(ok).toEqual({
      bucketId: 'learn-ai',
      nextStep: '先挑一个最小场景，连做三次。',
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
    { bucketId: 'coding' },
    { bucketId: 'coding', nextStep: '长'.repeat(AI_NEXT_STEP_MAX_LENGTH + 1) },
    { bucketId: 'coding', nextStep: '<svg viewBox="0 0 100 100"></svg>' },
    { bucketId: 'coding', nextStep: '```python\ndef snake(): pass\n```' },
    '不是 JSON',
    null,
  ])('非法输入拒收: %j', (raw) => {
    expect(parseAiNextStepOutput(raw, CITABLE)).toBeNull();
  });

  it('sanitizeNextStepText 与 isNextStepBucketId', () => {
    expect(sanitizeNextStepText('看[这篇](/posts/x)  <b>hi</b>\n换行  ')).toBe('看这篇 bhi/b 换行');
    expect(isNextStepBucketId('learn-ai')).toBe(true);
    expect(isNextStepBucketId('default')).toBe(true);
    expect(isNextStepBucketId('Learn-AI')).toBe(false);
    expect(isNextStepBucketId(1)).toBe(false);
  });
});

describe('nextStep 桶标签与命中依据', () => {
  it('标签与触发词与规则版一致', () => {
    expect(nextStepBucketLabel('learn-ai')).toBe('学 AI 入门');
    expect(nextStepBucketLabel('unknown' as never)).toBe('通用起步');
    const hit = matchedNextStepTrigger('公众号文章写不出来，卡在选题');
    expect(hit).toEqual({ bucketId: 'writing', trigger: '公众号' });
    expect(matchNextStepBucket('公众号文章写不出来，卡在选题')).toBe('writing');
    expect(matchedNextStepTrigger('随便说点什么')).toBeNull();
  });
});
