/**
 * 脱敏 UX 回合 JSONL 日志写入器单测（0o600 权限、5 MiB 封顶、白名单剥离 PII、环境变量门控）。
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  UX_EPISODE_LOG_ENV,
  UX_EPISODE_MAX_BYTES,
  appendUxEpisodeLog,
  recordUxEpisodeFromFeatureEvent,
} from './ux-episode-log';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'walker-ux-episode-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('ux-episode-log', () => {
  it('未配置 WALKER_UX_EPISODE_LOG_PATH 且未传 filePath 时静默跳过写盘', () => {
    vi.stubEnv(UX_EPISODE_LOG_ENV, '');
    const res = appendUxEpisodeLog({
      episode_id: 'ep-skip',
      mode: 'attempt',
      surface: 'web',
      outcome: 'completed',
    });
    expect(res).toEqual({ written: false, reason: 'disabled' });
  });

  it('自动创建父目录、强制 0o600 POSIX 权限并输出合法 JSONL', () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, 'nested', 'episodes.jsonl');

    const first = appendUxEpisodeLog(
      {
        ts: '2026-12-03T10:00:00.000Z',
        episode_id: 'ep-001',
        mode: 'stream',
        surface: 'assistant.ask',
        ttft_ms: 142.6,
        degraded_to_deterministic: false,
        user_aborted: false,
        validation_errors: 0,
        outcome: 'direct_hit',
        error_code: null,
      },
      { filePath: logPath },
    );

    expect(first.written).toBe(true);
    const stat = statSync(logPath);
    if (process.platform !== 'win32') {
      expect(stat.mode & 0o777).toBe(0o600);
    }

    // 即便外部文件被改宽权限，下一次追加仍强制收紧回 0o600
    if (process.platform !== 'win32') {
      chmodSync(logPath, 0o644);
    }
    vi.stubEnv(UX_EPISODE_LOG_ENV, logPath);
    const second = appendUxEpisodeLog({
      episode_id: 'ep-002',
      mode: 'attempt',
      surface: 'admin.quota',
      ttft_ms: 18,
      degraded_to_deterministic: true,
      user_aborted: true,
      validation_errors: 2,
      outcome: 'cancelled',
      error_code: 'validation-error',
    });

    expect(second.written).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(logPath).mode & 0o777).toBe(0o600);
    }

    const lines = readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({
      ts: '2026-12-03T10:00:00.000Z',
      episode_id: 'ep-001',
      episode: 'assistant.ask',
      mode: 'stream',
      surface: 'assistant.ask',
      ttft_ms: 143,
      degraded_to_deterministic: false,
      user_aborted: false,
      validation_errors: 0,
      outcome: 'direct_hit',
      error_code: null,
    });
    expect(lines[1]?.user_aborted).toBe(true);
    expect(lines[1]?.validation_errors).toBe(2);
  });

  it('严格剥离原始 prompt、PII 与未知字段，非安全 token 不入盘', () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, 'sanitized.jsonl');

    const dirtyInput = {
      episode_id: 'bad id with secret sk-123456',
      mode: 'attempt',
      surface: 'web',
      outcome: 'completed',
      error_code: 'postgres://user:pass@host/db',
      prompt: '我的密码是 secret-password-123',
      body: '用户提问原文',
      email: 'alice@example.com',
      apiKey: 'sk-live-secret',
    };

    const res = appendUxEpisodeLog(
      dirtyInput as unknown as Parameters<typeof appendUxEpisodeLog>[0],
      { filePath: logPath },
    );
    expect(res.written).toBe(true);

    const rawText = readFileSync(logPath, 'utf8');
    expect(rawText).not.toContain('secret-password-123');
    expect(rawText).not.toContain('用户提问原文');
    expect(rawText).not.toContain('alice@example.com');
    expect(rawText).not.toContain('sk-live-secret');
    expect(rawText).not.toContain('postgres://');

    const parsed = JSON.parse(rawText.trim()) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual([
      'degraded_to_deterministic',
      'episode',
      'episode_id',
      'error_code',
      'mode',
      'outcome',
      'surface',
      'ts',
      'ttft_ms',
      'user_aborted',
      'validation_errors',
    ]);
    expect(parsed.error_code).toBeNull();
    expect(parsed.episode_id).not.toContain('sk-123456');
  });

  it('单文件超过 5 MiB 上限时 fail-open 停写而不抛错', () => {
    expect(UX_EPISODE_MAX_BYTES).toBe(5 * 1024 * 1024);
    const dir = makeTempDir();
    const logPath = path.join(dir, 'capped.jsonl');
    writeFileSync(logPath, 'x'.repeat(256), { mode: 0o600 });

    const res = appendUxEpisodeLog(
      {
        episode_id: 'ep-cap',
        mode: 'attempt',
        surface: 'web',
        outcome: 'completed',
      },
      { filePath: logPath, maxBytes: 256 },
    );

    expect(res).toEqual({ written: false, reason: 'size-cap-exceeded' });
    expect(statSync(logPath).size).toBe(256);
  });

  it('观测事件映射支持脱敏透传并在目标为目录时 fail-open', () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, 'events.jsonl');

    const okRes = recordUxEpisodeFromFeatureEvent(
      'evt-1',
      {
        featureKey: 'assistant.ask',
        event: 'fail',
        actorType: 'guest',
        failCode: 'rate-limited',
        props: {
          ttft_ms: 88,
          degraded_to_deterministic: true,
          prompt: '绝不能落盘的提问正文',
        },
      },
      { filePath: logPath },
    );
    expect(okRes.written).toBe(true);
    const content = readFileSync(logPath, 'utf8');
    expect(content).not.toContain('绝不能落盘的提问正文');
    expect(JSON.parse(content.trim())).toMatchObject({
      episode_id: 'evt-1',
      episode: 'assistant.ask',
      mode: 'fail',
      surface: 'web',
      ttft_ms: 88,
      degraded_to_deterministic: true,
      outcome: 'failed',
      error_code: 'rate-limited',
    });

    const dirRes = recordUxEpisodeFromFeatureEvent(
      'evt-2',
      {
        featureKey: 'agent.mcp',
        event: 'success',
        actorType: 'owner',
      },
      { filePath: dir },
    );
    expect(dirRes).toEqual({ written: false, reason: 'not-a-file' });
  });
});
