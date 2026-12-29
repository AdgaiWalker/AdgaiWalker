import { afterEach, describe, expect, it, vi } from 'vitest';
import { TurnstileVerifier } from './turnstile.verifier';

describe('TurnstileVerifier (canonical siteverify)', () => {
  afterEach(() => {
    delete process.env.TURNSTILE_SECRET;
    delete process.env.TURNSTILE_SITE_KEY;
    delete process.env.TURNSTILE_HOSTNAMES;
  });

  it('skips cleanly and returns null siteKey when TURNSTILE_SECRET is unset', async () => {
    const fetchSpy = vi.fn();
    const verifier = new TurnstileVerifier(fetchSpy as unknown as typeof fetch);
    expect(verifier.isEnabled()).toBe(false);
    expect(verifier.siteKey()).toBeNull();
    await expect(verifier.verify({ token: undefined, clientIp: '1.2.3.4' })).resolves.toEqual({
      ok: true,
      skipped: true,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('accepts valid token matching expected action and hostname', async () => {
    process.env.TURNSTILE_SECRET = 'sec_test';
    process.env.TURNSTILE_SITE_KEY = 'site_test';
    process.env.TURNSTILE_HOSTNAMES = 'www.iwalk.pro,iwalk.pro';
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, action: 'intake', hostname: 'www.iwalk.pro' }),
    });
    const verifier = new TurnstileVerifier(fetchSpy as unknown as typeof fetch);
    expect(verifier.siteKey()).toBe('site_test');
    await expect(
      verifier.verify({ token: 'tok_valid', clientIp: '203.0.113.5', expectedAction: 'intake' }),
    ).resolves.toEqual({ ok: true });
  });

  it('fails closed on replay, wrong action, wrong hostname, missing hostnames, or network error', async () => {
    process.env.TURNSTILE_SECRET = 'sec_test';
    process.env.TURNSTILE_HOSTNAMES = 'www.iwalk.pro';

    const cases: Array<() => Promise<unknown>> = [
      async () => ({ ok: true, json: async () => ({ success: false, 'error-codes': ['timeout-or-duplicate'] }) }),
      async () => ({ ok: true, json: async () => ({ success: true, action: 'other', hostname: 'www.iwalk.pro' }) }),
      async () => ({ ok: true, json: async () => ({ success: true, action: 'intake', hostname: 'evil.example' }) }),
      async () => ({ ok: false, status: 500, json: async () => ({}) }),
      async () => {
        throw new Error('network down');
      },
    ];

    for (const responder of cases) {
      const verifier = new TurnstileVerifier(vi.fn().mockImplementation(responder) as unknown as typeof fetch);
      await expect(
        verifier.verify({ token: 'tok', clientIp: '203.0.113.5', expectedAction: 'intake' }),
      ).rejects.toSatisfy((err: { getResponse?: () => { code?: string } }) => err.getResponse?.()?.code === 'turnstile-failed');
    }

    delete process.env.TURNSTILE_HOSTNAMES;
    const missingHostVerifier = new TurnstileVerifier(vi.fn() as unknown as typeof fetch);
    await expect(
      missingHostVerifier.verify({ token: 'tok', clientIp: '203.0.113.5' }),
    ).rejects.toSatisfy((err: { getResponse?: () => { code?: string } }) => err.getResponse?.()?.code === 'turnstile-failed');
  });
});
