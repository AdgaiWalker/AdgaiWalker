import { describe, expect, it } from 'vitest';
import { extractClientIpKey, hashAnonId, resolveOrSetAnonId } from './anon-cookie';

function fakeRes() {
  const headers: Record<string, string> = {};
  return {
    headers,
    setHeader(name: string, value: string) {
      headers[name] = value;
    },
  };
}

describe('匿名 cookie（V08）', () => {
  it('签发 64 位随机 hex，带 HttpOnly/SameSite=Lax/Secure', () => {
    const res = fakeRes();
    const id = resolveOrSetAnonId(undefined, res as never);
    expect(id).toMatch(/^[a-f0-9]{64}$/);
    const cookie = res.headers['Set-Cookie']!;
    expect(cookie).toContain(`walker-anon=${id}`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Secure');
  });

  it('合法 token 原样沿用不重签；形状不符的注入值一律重签', () => {
    const good = fakeRes();
    const token = 'a'.repeat(64);
    expect(resolveOrSetAnonId(`walker-anon=${token}`, good as never)).toBe(token);
    expect(good.headers['Set-Cookie']).toBeUndefined();

    for (const injected of ['../../etc/passwd', 'aaaaaaaa-uuid-like-1111-222222222222', 'x'.repeat(63), 'z'.repeat(64)]) {
      const res = fakeRes();
      const id = resolveOrSetAnonId(`walker-anon=${encodeURIComponent(injected)}`, res as never);
      expect(id).toMatch(/^[a-f0-9]{64}$/);
      expect(id).not.toBe(injected);
      expect(res.headers['Set-Cookie']).toContain(`walker-anon=${id}`);
    }

    for (const malformed of ['%E0%A4%A', '%']) {
      const res = fakeRes();
      const id = resolveOrSetAnonId(`walker-anon=${malformed}`, res as never);
      expect(id).toMatch(/^[a-f0-9]{64}$/);
      expect(res.headers['Set-Cookie']).toContain(`walker-anon=${id}`);
    }
  });

  it('hashAnonId 稳定且不同输入不同 hash', () => {
    expect(hashAnonId('a'.repeat(64))).toBe(hashAnonId('a'.repeat(64)));
    expect(hashAnonId('a'.repeat(64))).not.toBe(hashAnonId('b'.repeat(64)));
    expect(hashAnonId('x')).toMatch(/^[a-f0-9]{64}$/);
  });

  it('extractClientIpKey 优先 x-caddy-remote-ip 并忽略客户端伪造的 XFF 首位', () => {
    expect(
      extractClientIpKey({
        headers: {
          'x-forwarded-for': '1.2.3.4, 203.0.113.9',
          'x-caddy-remote-ip': '198.51.100.7',
        },
        socket: { remoteAddress: '127.0.0.1' },
      }),
    ).toBe('198.51.100.7');

    expect(
      extractClientIpKey({
        headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.9' },
      }),
    ).toBe('203.0.113.9');
  });

  it('extractClientIpKey 正确解析 Vercel -> Cloudflare -> Caddy 链路真实访客 IP，并拒绝直连伪造', () => {
    expect(
      extractClientIpKey({
        headers: {
          'x-vercel-id': 'iad1::abc123',
          'x-vercel-forwarded-for': '104.23.187.202',
          'cf-connecting-ip': '98.84.156.214',
          'x-caddy-remote-ip': '104.23.107.64',
        },
        socket: { remoteAddress: '127.0.0.1' },
      }),
    ).toBe('104.23.187.202');

    // 直连 api.iwalk.pro（无 Vercel 转发）时取 Cloudflare 边缘注入的 cf-connecting-ip
    expect(
      extractClientIpKey({
        headers: {
          'cf-connecting-ip': '198.51.100.42',
          'x-caddy-remote-ip': '104.23.107.64',
        },
        socket: { remoteAddress: '127.0.0.1' },
      }),
    ).toBe('198.51.100.42');

    // 无代理上下文时拒绝伪造的 x-vercel-forwarded-for，也拒绝非法 IP 字符串
    expect(
      extractClientIpKey({
        headers: {
          'x-vercel-id': 'fake-id',
          'x-vercel-forwarded-for': '1.1.1.1',
        },
        socket: { remoteAddress: '127.0.0.1' },
      }),
    ).toBe('127.0.0.1');

    expect(
      extractClientIpKey({
        headers: {
          'x-vercel-id': 'iad1::abc123',
          'x-vercel-forwarded-for': 'not-an-ip',
          'cf-connecting-ip': '198.51.100.99',
          'x-caddy-remote-ip': '104.23.107.64',
        },
      }),
    ).toBe('198.51.100.99');
  });
});
