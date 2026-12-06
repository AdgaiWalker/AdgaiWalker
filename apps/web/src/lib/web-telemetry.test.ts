import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  formatDiagnosticsReport,
  getWebBuildVersion,
  installGlobalWebErrorHandlers,
  PRELOAD_RELOAD_SESSION_KEY,
} from './web-telemetry';

describe('web-telemetry 诊断兜底与 chunk 自愈', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('可导出包含构建版本与错误栈的诊断摘要（不含访客 PII/原文）', () => {
    const report = JSON.parse(formatDiagnosticsReport(new Error('boom'))) as {
      version: string;
      route: string;
      capturedAt: string;
      error: { message: string; stack?: string };
    };
    expect(Object.keys(report).sort()).toEqual(['capturedAt', 'error', 'route', 'version']);
    expect(report.version).toBe(getWebBuildVersion());
    expect(report.error.message).toBe('boom');
  });

  it('vite:preloadError 仅安全重载一次防止死循环', () => {
    const reload = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', { value: { ...originalLocation, reload }, configurable: true });
    const cleanup = installGlobalWebErrorHandlers();
    try {
      window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
      window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(PRELOAD_RELOAD_SESSION_KEY)).toBeTruthy();
    } finally {
      cleanup();
      Object.defineProperty(window, 'location', { value: originalLocation, configurable: true });
    }
  });
});
