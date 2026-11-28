import { describe, expect, it } from 'vitest';
import { ExecutionObjectPolicy } from './execution-object-policy';
import type { SiteContentIndexPort } from '../ports/site-content-index.port';

describe('公开站内容范围', () => {
  it('只对可引用文章授予只读执行权限，未登记文章与已下线全站范围均拒绝', async () => {
    const content = { loadCitable: async () => [{ slug: 'post-a' }] } as SiteContentIndexPort;
    const policy = new ExecutionObjectPolicy(content);
    expect(await policy.actions('content', 'post-a', 'xiaoying')).toEqual(['agent:run', 'content:read']);
    expect(await policy.actions('content', 'site-public', 'xiaoying')).toEqual([]);
    expect(await policy.actions('content', 'missing-post', 'xiaoying')).toEqual([]);
  });
});
