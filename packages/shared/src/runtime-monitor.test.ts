import { describe, expect, it } from 'vitest';
import {
  ADMIN_UI_EVENT_NAMES,
  formatAdminUiEventLine,
  isAdminUiEventName,
} from './runtime-log.js';
import {
  RUNTIME_LOG_LINE_MAX_BYTES,
  RUNTIME_REQUEST_PAGE_LIMIT_MAX,
  RUNTIME_UNMATCHED_ROUTE,
  channelForContext,
  combineRuntimeLogLevel,
  computeRuntimeMetrics,
  flattenRuntimeLogText,
  formatRuntimeDuration,
  formatRuntimeRatio,
  isHumanRuntimeRequest,
  isRuntimeErrorEntry,
  isRuntimeRequestError,
  isRuntimeRequestInterrupted,
  isRuntimeWarningEntry,
  levelForText,
  outcomeForStatus,
  parseRuntimeFlag,
  parseRuntimePageLimit,
  prepareRuntimeLogEntry,
  rateOrNull,
  routeTemplate,
  truncateRuntimeLogText,
  utf8Length,
} from './runtime-monitor.js';

describe('运行监控：日志频道、级别与截断', () => {
  it.each([
    ['AgentExecutionService', 'task'],
    ['ContentReleaseService', 'task'],
    ['ReminderScanService', 'task'],
    ['OutboxDispatcher', 'task'],
    ['AssistantExecutionRunner', 'task'],
    ['HarnessAssistantAdapter', 'chat'],
    ['ModelConfigService', 'chat'],
    ['AssistantEventRecorder', 'chat'],
    ['NestApplication', 'sys'],
    ['', 'sys'],
    [null, 'sys'],
    [undefined, 'sys'],
  ] as const)('channelForContext(%s) = %s', (ctx, expected) => {
    expect(channelForContext(ctx)).toBe(expected);
  });

  it('文本级别判定、合并与报错/警告归类', () => {
    expect([
      levelForText('TypeError: x is not a function'),
      levelForText('发布运行异常结束：超时'),
      levelForText('写入失败'),
      levelForText('AI 已降级为规则回答'),
      levelForText('账号冷却中'),
      levelForText('api_started'),
    ]).toEqual(['error', 'error', 'error', 'warn', 'warn', 'info']);

    expect([
      combineRuntimeLogLevel('warn', '保存失败'),
      combineRuntimeLogLevel('error', '一切正常'),
      combineRuntimeLogLevel('info', '已降级'),
      combineRuntimeLogLevel('info', '一切正常'),
    ]).toEqual(['error', 'error', 'warn', 'info']);

    expect(isRuntimeErrorEntry({ level: 'error', text: '普通文案' })).toBe(true);
    expect(isRuntimeErrorEntry({ level: 'info', text: '读取失败' })).toBe(true);
    expect(isRuntimeErrorEntry({ level: 'info', text: '一切正常' })).toBe(false);
    expect(isRuntimeWarningEntry({ level: 'info', text: '已降级' })).toBe(true);
    expect(isRuntimeWarningEntry({ level: 'info', text: '读取失败' })).toBe(false);
  });

  it('单行扁平化、字节截断与先脱敏后截断', () => {
    expect(flattenRuntimeLogText('第一行\n第二行')).toBe('第一行 ⏎ 第二行');
    expect(flattenRuntimeLogText('  前后留白  ')).toBe('前后留白');
    expect(truncateRuntimeLogText('api_started')).toEqual({ text: 'api_started', truncated: false });

    const asciiCut = truncateRuntimeLogText('a'.repeat(RUNTIME_LOG_LINE_MAX_BYTES + 50));
    expect(asciiCut.truncated).toBe(true);
    expect(utf8Length(asciiCut.text)).toBeLessThanOrEqual(RUNTIME_LOG_LINE_MAX_BYTES);

    const zhCut = truncateRuntimeLogText('中'.repeat(1_000));
    expect(zhCut.truncated).toBe(true);
    expect(zhCut.text.endsWith('…')).toBe(true);
    expect(utf8Length(zhCut.text)).toBeLessThanOrEqual(RUNTIME_LOG_LINE_MAX_BYTES);

    const entry = prepareRuntimeLogEntry({
      ts: new Date('2026-10-12T00:00:00.000Z'),
      context: 'ModelConfigService',
      text: '调用模型 sk-abcdefghijklmnopqrstuvwxyz 失败',
      requestId: 'req-1',
      redact: (text) => text.replace(/sk-[a-z]+/gu, '[redacted-api-key]'),
    });
    expect(entry.text).toContain('[redacted-api-key]');
    expect(entry.text).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
    expect(entry).toMatchObject({ channel: 'chat', level: 'error', ts: '2026-10-12T00:00:00.000Z', requestId: 'req-1' });
  });
});

describe('运行监控：请求结果、指标与参数', () => {
  it('状态映射、中断与人工判定', () => {
    expect([outcomeForStatus(200), outcomeForStatus(304), outcomeForStatus(404), outcomeForStatus(500)]).toEqual([
      'success', 'redirect', 'client_error', 'server_error',
    ]);
    expect(isRuntimeRequestError({ outcome: 'client_error' })).toBe(true);
    expect(isRuntimeRequestError({ outcome: 'success' })).toBe(false);
    expect(isRuntimeRequestError({ outcome: 'interrupted' })).toBe(false);
    expect(isRuntimeRequestInterrupted({ outcome: 'interrupted' })).toBe(true);
    expect(isHumanRuntimeRequest({ background: false })).toBe(true);
    expect(isHumanRuntimeRequest({ background: true })).toBe(false);
    expect([
      routeTemplate('/ops', '/runtime/logs'),
      routeTemplate(undefined, '/health'),
      routeTemplate('/ops', undefined),
      routeTemplate(undefined, undefined),
    ]).toEqual(['/ops/runtime/logs', '/health', RUNTIME_UNMATCHED_ROUTE, RUNTIME_UNMATCHED_ROUTE]);
  });

  it('指标计算与格式化（分母为 0 显示 —）', () => {
    const empty = computeRuntimeMetrics({
      startedAt: '2026-10-12T00:00:00.000Z', now: new Date('2026-10-12T00:00:10.000Z'),
      completed: 0, failed: 0, inFlight: 2, interrupted: 0, totalDurationMs: 0, droppedLogLines: 0, droppedRequests: 0,
    });
    expect(empty).toMatchObject({ successRate: null, avgDurationMs: null, inFlight: 2, uptimeMs: 10_000 });

    const populated = computeRuntimeMetrics({
      startedAt: '2026-10-12T00:00:00.000Z', now: new Date('2026-10-12T00:00:01.000Z'),
      completed: 4, failed: 1, inFlight: 0, interrupted: 2, totalDurationMs: 100, droppedLogLines: 3, droppedRequests: 1,
    });
    expect(populated).toMatchObject({ successRate: 0.75, avgDurationMs: 25, interrupted: 2, droppedLogLines: 3, droppedRequests: 1 });
    expect([formatRuntimeRatio(null), formatRuntimeRatio(1), formatRuntimeRatio(0.75), formatRuntimeRatio(0.8333)]).toEqual(['—', '100%', '75%', '83.3%']);
    expect(formatRuntimeDuration(null)).toBe('—');
    expect([rateOrNull(3, 4), rateOrNull(1, 0), rateOrNull(1, -2), rateOrNull(Number.NaN, 2)]).toEqual([0.75, null, null, null]);
  });

  it.each([
    [undefined, RUNTIME_REQUEST_PAGE_LIMIT_MAX],
    ['50', 50],
    ['0', null],
    ['201', null],
    ['abc', null],
    ['1.5', null],
  ])('parseRuntimePageLimit(%s) = %s', (raw, expected) => {
    expect(parseRuntimePageLimit(raw, RUNTIME_REQUEST_PAGE_LIMIT_MAX)).toBe(expected);
  });

  it('parseRuntimeFlag 只认 1/true', () => {
    expect([parseRuntimeFlag('1'), parseRuntimeFlag('true'), parseRuntimeFlag('0'), parseRuntimeFlag(undefined)]).toEqual([true, true, false, false]);
  });

  it('锁定 Admin UI 埋点事件白名单（8 项）并裁剪标量载荷', () => {
    expect([...ADMIN_UI_EVENT_NAMES]).toEqual([
      'admin.page_view',
      'editor.save_completed',
      'publish.flow_started',
      'publish.flow_completed',
      'publish.flow_abandoned',
      'drawer.opened',
      'ai.silent_degraded',
      'app.version_drift_refreshed',
    ]);
    expect(isAdminUiEventName('admin.page_view')).toBe(true);
    expect(isAdminUiEventName('unknown.event')).toBe(false);
    expect(formatAdminUiEventLine('drawer.opened', { section: 'meta', nested: { bad: true } })).toBe('[ui] drawer.opened section=meta');
  });
});
