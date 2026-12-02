import { describe, expect, it } from 'vitest';
import {
  TRACE_CONTRACT_VERSION,
  TRACE_EVENT_TYPES,
  isTraceEventType,
  normalizeTraceEvent,
  parseTraceLine,
} from './trace.js';

describe('trace 事件契约 v1（TECH-DESIGN §4）', () => {
  it('词表覆盖十个标准类型', () => {
    expect([...TRACE_EVENT_TYPES]).toEqual([
      'run.start', 'stage.start', 'stage.end', 'model.usage',
      'tool.call', 'tool.result', 'gate.check', 'run.end', 'run.error', 'raw',
    ]);
    expect(isTraceEventType('run.start')).toBe(true);
    expect(isTraceEventType('whatever.next')).toBe(false);
  });

  it('v1 事件保留信封与未知字段；未知 type、高版本 v 与坏行均安全降级', () => {
    expect(normalizeTraceEvent({
      v: 1, seq: 12, ts: 1750000000123, runId: 'run_1', type: 'stage.end', source: 'dsh',
      payload: { stage: 'model', elapsedMs: 42, data: { promptTokens: 10, futureField: true } },
    })).toMatchObject({ v: 1, seq: 12, runId: 'run_1', type: 'stage.end', payload: { data: { futureField: true } } });

    expect(normalizeTraceEvent({ v: 1, ts: 100, runId: 'run_1', type: 'run.start', source: 'api', payload: { kind: 'agent' } }).seq).toBe(0);
    expect(normalizeTraceEvent({ v: 1, seq: 3, ts: 100, runId: 'run_1', type: 'run.amended', source: 'api', payload: { note: 'future' } })).toMatchObject({ type: 'run.amended', seq: 3, payload: { note: 'future' } });
    expect(normalizeTraceEvent({ v: 2, seq: 1, ts: 100, runId: 'run_1', type: 'run.start', source: 'api', payload: { kind: 'agent' } })).toMatchObject({ v: 2, type: 'run.start', seq: 1 });
    expect(normalizeTraceEvent('just a string')).toMatchObject({ type: 'raw', payload: { line: 'just a string' } });
    expect(parseTraceLine('{not-json')).toMatchObject({ type: 'raw', payload: { line: '{not-json' } });
    expect(parseTraceLine('')).toBeNull();
    expect(parseTraceLine('   ')).toBeNull();
  });

  it.each([
    [
      { event: 'start', runId: 'run_1', agentId: 'xiaoying', targetFile: 'content/log/a.md', instruction: '分析', timestamp: 1750000000000 },
      { v: TRACE_CONTRACT_VERSION, seq: 0, ts: 1750000000000, runId: 'run_1', type: 'run.start', source: 'api', payload: { kind: 'agent', agentId: 'xiaoying', target: 'content/log/a.md' } },
    ],
    [
      { event: 'stage', stage: 'input', label: '装载 Markdown 文件', elapsedMs: 15, data: { fileBytes: 100 } },
      { type: 'stage.end', payload: { stage: 'input', elapsedMs: 15, data: { fileBytes: 100, label: '装载 Markdown 文件' } } },
    ],
    [{ event: 'stage', stage: 'model', elapsedMs: 900, data: { promptTokens: 10 } }, { type: 'stage.end' }],
    [{ event: 'stage', stage: 'unknown-stage', elapsedMs: 1 }, { type: 'stage' }],
    [{ event: 'done', status: 'SUCCESS', elapsedMs: 1200, metrics: { turns: 1 } }, { type: 'run.end', payload: { status: 'SUCCESS', elapsedMs: 1200, metrics: { turns: 1 } } }],
    [{ event: 'error', status: 'FAILED', elapsedMs: 50, error: 'boom' }, { type: 'run.error', payload: { status: 'FAILED', message: 'boom' } }],
  ])('旧事件兼容映射: %o', (raw, expected) => {
    expect(normalizeTraceEvent(raw)).toMatchObject(expected);
  });

  it('新旧事件、高版本与坏行混合解析互不污染', () => {
    const events = [
      JSON.stringify({ event: 'start', runId: 'r1', agentId: 'a', timestamp: 1 }),
      JSON.stringify({ v: 2, seq: 9, ts: 2, runId: 'r2', type: 'run.end', source: 'api', payload: {} }),
      JSON.stringify({ v: 1, seq: 3, ts: 3, runId: 'r3', type: 'run.start', source: 'api', payload: { kind: 'agent' } }),
      'not-json',
    ].map((line) => parseTraceLine(line));
    expect(events.map((e) => e?.type)).toEqual(['run.start', 'run.end', 'run.start', 'raw']);
    expect([events[1]?.v, events[1]?.seq]).toEqual([2, 9]);
    expect((events[3]?.payload as { line: string }).line).toBe('not-json');
  });
});
