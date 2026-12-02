import { afterEach, describe, expect, it, vi } from 'vitest';
import { TelemetryReporter } from './telemetry.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('telemetry（MCP 工具调用观测）', () => {
  it('record 上报 attempt + success 两条，带 token 与 agent.mcp 键', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 201 }));
    new TelemetryReporter({ endpoint: 'http://admin.test', token: 'secret-token' }).record({
      tool: 'search_judgment', ok: true, detail: 'AI 工具',
    });
    await flush();

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const payloads = fetchSpy.mock.calls.map(([url, init]) => {
      const headers = init?.headers as Record<string, string>;
      expect(url).toBe('http://admin.test/admin/events');
      expect(headers['x-admin-token']).toBe('secret-token');
      return JSON.parse(String(init?.body)) as Record<string, unknown>;
    });
    expect(payloads.every((p) => p.featureKey === 'agent.mcp' && p.actorType === 'owner')).toBe(true);
    expect(payloads.find((p) => p.event === 'attempt')?.props).toEqual({ tool: 'search_judgment', detail: 'AI 工具' });
    expect(payloads.find((p) => p.event === 'success')?.failCode).toBeNull();
  });

  it('ok=false 上报 fail 并带 failCode，且端点异常/500/缺 token 均不抛错', async () => {
    const failSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 500 }));
    const reporter = new TelemetryReporter({ endpoint: 'http://admin.test', token: 't' });
    expect(() => reporter.record({ tool: 'read_article', ok: false, detail: 'not-readable' })).not.toThrow();
    await flush();
    const body = JSON.parse(String(failSpy.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ event: 'fail', failCode: 'empty-result' });

    failSpy.mockRejectedValue(new Error('ECONNREFUSED'));
    expect(() => reporter.record({ tool: 'list_citable', ok: true })).not.toThrow();
    await flush();

    failSpy.mockClear();
    new TelemetryReporter({ endpoint: 'http://admin.test', token: undefined }).record({ tool: 'list_citable', ok: true });
    await flush();
    expect(failSpy).not.toHaveBeenCalled();
  });
});
