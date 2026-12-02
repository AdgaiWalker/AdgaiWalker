import { describe, expect, it } from 'vitest';
import { sanitizeHtml } from '../components/ui/SafeMarkdown';

describe('sanitizeHtml', () => {
  it('剥离 script 标签', () => {
    const out = sanitizeHtml('<p>你好</p><script>alert(1)</script>');
    expect(out).toContain('你好');
    expect(out.toLowerCase()).not.toContain('script');
  });

  it('剥离 onerror 事件', () => {
    const out = sanitizeHtml('<img src=x onerror="alert(1)">');
    expect(out.toLowerCase()).not.toContain('onerror');
  });

  it('放行待写双链 span 的 class 与 title 属性', () => {
    const out = sanitizeHtml('<p>见 <span class="wikilink-unresolved" title="待写词条">自然语言编程心法</span></p>');
    expect(out).toContain('<span class="wikilink-unresolved" title="待写词条">自然语言编程心法</span>');
  });
});
