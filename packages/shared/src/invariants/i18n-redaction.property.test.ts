/**
 * i18n 路由幂等、敏感信息脱敏、守卫与助手交互契约不变量属性测试（P18, P19, P24）。
 */
import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_INTERACTION_EVENTS,
  parseAssistantInteraction,
  placementContentAvailable,
  sanitizePlainText,
} from '../entry-assistant.js';
import { parseBoundedInt, redactSensitive, redactSensitiveText } from '../entry-guards.js';
import {
  DEFAULT_LOCALE,
  localizePath,
  resolveLocaleFromPath,
  stripLocalePrefix,
} from '../entry-i18n.js';
import { createRng } from './test-helpers.js';

describe('Property-Based Invariants: i18n, Redaction & Assistant Contracts', () => {
  it('P18: stripLocalePrefix 严格幂等且消除全部重复前缀，localizePath 与 resolveLocaleFromPath 严格对偶', () => {
    const rng = createRng(0x118a01);
    const bases = ['/', '/posts/a', '/english/guide', '/me', '/graph', '/posts/a?x=1#top', '/#work'];
    for (let i = 0; i < 200; i += 1) {
      const base = rng.pick(bases);
      const repeats = rng.int(0, 4);
      const prefixed = repeats === 0 ? base : `${'/en'.repeat(repeats)}${base.startsWith('/') ? base : `/${base}`}`;
      const stripped = stripLocalePrefix(prefixed);
      expect(stripLocalePrefix(stripped)).toBe(stripped);
      expect(resolveLocaleFromPath(stripped)).toBe(DEFAULT_LOCALE);

      const enPath = localizePath(prefixed, 'en');
      expect(resolveLocaleFromPath(enPath)).toBe('en');
      expect(localizePath(enPath, 'en')).toBe(enPath);
      const zhPath = localizePath(enPath, 'zh-CN');
      expect(resolveLocaleFromPath(zhPath)).toBe('zh-CN');
      expect(zhPath).toBe(stripped);
    }
  });

  it('P19: redactSensitiveText 严格幂等且 100% 拦截 sk-/sk_/rk-/rk_/Bearer/邮箱/手机/身份证/超长数字', () => {
    const rng = createRng(0x00deda);
    const randAlphaNum = (len: number) => {
      const pool = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
      return Array.from({ length: len }, () => pool[rng.int(0, pool.length - 1)]!).join('');
    };

    for (let i = 0; i < 150; i += 1) {
      const secret = rng.pick([
        `sk-${randAlphaNum(24)}`,
        `sk_live_${randAlphaNum(24)}`,
        `rk_test_${randAlphaNum(24)}`,
        `ghp_${randAlphaNum(24)}`,
        `Bearer ${randAlphaNum(28)}`,
        `user${i}@example.com`,
        `13${rng.int(0, 9)}${String(rng.int(10000000, 99999999))}`,
      ]);
      const input = `请检查这段日志 ${secret} 是否安全`;
      const once = redactSensitiveText(input);
      expect(once.changed, input).toBe(true);
      expect(once.text).not.toContain(secret);
      expect(redactSensitive(once.text)).toBe(once.text);
    }

    expect(redactSensitive('AKIAIOSFODNN7EXAMPLE-prod')).toBe('[redacted-api-key]-prod');
    expect(redactSensitive('foo-AKIAIOSFODNN7EXAMPLE')).toBe('foo-[redacted-api-key]');
    expect(redactSensitive('ghp_AbCdEfGhIjKlMnOpQrSt-dev')).toBe('[redacted-api-key]-dev');
    expect(redactSensitive('ask-abcdefghijklmnopqrstuv')).toBe('ask-abcdefghijklmnopqrstuv');
    expect(redactSensitive('my_sk_abcdefghijklmnopqrstuv')).toBe('my_sk_abcdefghijklmnopqrstuv');
    expect(parseBoundedInt('42', 1, 100, null)).toBe(42);
    expect(parseBoundedInt('101', 1, 100, null)).toBeNull();
  });

  it('P24: 助手交互契约 Fail-Closed：非注册 placement/未知键/超限字符被拒绝，sanitizePlainText 幂等无尖括号', () => {
    const rng = createRng(0xaa2401);
    const citable = ['alpha', 'beta'];
    expect(placementContentAvailable('post-detail', 'alpha', citable)).toBe(true);
    expect(placementContentAvailable('post-detail', 'secret', citable)).toBe(false);
    expect(placementContentAvailable('site-search', 'site-public', citable)).toBe(true);
    expect(placementContentAvailable('unknown-place', 'alpha', citable)).toBe(false);

    for (let i = 0; i < 80; i += 1) {
      const event = rng.pick(ASSISTANT_INTERACTION_EVENTS);
      const hex24 = i.toString(16).padStart(24, '0');
      const payload = {
        schemaVersion: 1,
        eventId: `evt_${i.toString().padStart(8, '0')}`,
        event,
        placementKey: rng.bool(0.7) ? 'post-detail' : 'invalid-placement',
        scopeSlug: 'alpha',
        ...(event === 'member-switch' ? { memberKey: 'm1' } : {}),
        ...(event === 'send' || event === 'follow-up' || event === 'citation-click' || event === 'feedback'
          ? { messageId: `message-${hex24}` }
          : {}),
        ...(event === 'citation-click' ? { targetSlug: 'beta' } : {}),
        ...(event === 'feedback' ? { feedback: 'helpful' as const } : {}),
      };
      const parsed = parseAssistantInteraction(payload);
      if (payload.placementKey === 'post-detail') {
        expect(parsed).not.toBeNull();
      } else {
        expect(parsed).toBeNull();
      }
      expect(parseAssistantInteraction({ ...payload, extraUrl: 'https://evil.test' })).toBeNull();

      const dirty = `看 [链接](https://evil.test/${i}) <script>alert(1)</script>   文本`;
      const cleaned = sanitizePlainText(dirty, rng.bool());
      expect(cleaned).not.toContain('<');
      expect(cleaned).not.toContain('>');
      expect(sanitizePlainText(cleaned, false)).toBe(cleaned.replace(/\n{3,}/g, '\n\n'));
    }
  });
});
