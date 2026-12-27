/**
 * 脱敏交互回合 JSONL 日志写入器（L0 / L4 兜底三件套）。
 *
 * 纪律：
 * - 仅当配置了 WALKER_UX_EPISODE_LOG_PATH（或测试显式传 filePath）时写盘；
 * - 严格白名单提取，零原始 prompt / PII / 密钥载荷；
 * - POSIX 权限强制锁定 0o600，单文件上限 5 MiB，超限即停写；
 * - 全路径 fail-open：任何文件系统异常绝不阻断业务请求。
 */
import { appendFileSync, chmodSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { newId } from '../common/crypto';

export const UX_EPISODE_LOG_ENV = 'WALKER_UX_EPISODE_LOG_PATH';
export const UX_EPISODE_MAX_BYTES = 5 * 1024 * 1024;
export const UX_EPISODE_FILE_MODE = 0o600;

const SAFE_TOKEN_RE = /^[a-zA-Z0-9._:-]{1,64}$/;
const ALLOWED_OUTCOMES = new Set([
  'direct_hit',
  'recovered',
  'fallback_used',
  'completed',
  'abandoned',
  'cancelled',
  'failed',
  'recorded',
]);

export interface UxEpisodeInput {
  ts?: string;
  episode_id?: string;
  episode?: string;
  mode?: string;
  surface?: string;
  ttft_ms?: number | null;
  degraded_to_deterministic?: boolean;
  user_aborted?: boolean;
  validation_errors?: number;
  outcome?: string;
  error_code?: string | null;
}

export interface UxEpisodeRecord {
  ts: string;
  episode_id: string;
  episode: string;
  mode: string;
  surface: string;
  ttft_ms: number | null;
  degraded_to_deterministic: boolean;
  user_aborted: boolean;
  validation_errors: number;
  outcome: string;
  error_code: string | null;
}

export interface UxEpisodeWriteOptions {
  filePath?: string;
  maxBytes?: number;
}

export type UxEpisodeWriteResult =
  | { written: true; path: string; record: UxEpisodeRecord }
  | {
      written: false;
      reason: 'disabled' | 'size-cap-exceeded' | 'not-a-file' | 'write-failed';
    };

function sanitizeToken(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return SAFE_TOKEN_RE.test(trimmed) ? trimmed : fallback;
}

function sanitizeOptionalToken(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return SAFE_TOKEN_RE.test(trimmed) ? trimmed : null;
}

function sanitizeIsoTs(value: unknown): string {
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return new Date().toISOString();
}

function sanitizeTtft(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0) return 0;
  return Math.min(3_600_000, Math.round(value));
}

function sanitizeValidationErrors(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1_000, Math.trunc(value)));
}

function sanitizeOutcome(value: unknown): string {
  const token = sanitizeOptionalToken(value);
  if (token && ALLOWED_OUTCOMES.has(token)) return token;
  return 'completed';
}

/** 构造严格白名单化的交互回合记录，剥离任何额外字段、PII 或原始文本。 */
export function buildUxEpisodeRecord(input: UxEpisodeInput): UxEpisodeRecord {
  const surface = sanitizeToken(input.surface, 'admin');
  const episode = sanitizeToken(input.episode ?? surface, surface);
  return {
    ts: sanitizeIsoTs(input.ts),
    episode_id: sanitizeToken(input.episode_id, newId()),
    episode,
    mode: sanitizeToken(input.mode, 'interactive'),
    surface,
    ttft_ms: sanitizeTtft(input.ttft_ms),
    degraded_to_deterministic: input.degraded_to_deterministic === true,
    user_aborted: input.user_aborted === true,
    validation_errors: sanitizeValidationErrors(input.validation_errors),
    outcome: sanitizeOutcome(input.outcome),
    error_code: sanitizeOptionalToken(input.error_code),
  };
}

/** 将单条白名单回合记录以 0o600 与 5 MiB 封顶策略追加写入 JSONL 文件（fail-open）。 */
export function appendUxEpisodeLog(
  input: UxEpisodeInput,
  options?: UxEpisodeWriteOptions,
): UxEpisodeWriteResult {
  const target = (options?.filePath ?? process.env[UX_EPISODE_LOG_ENV] ?? '').trim();
  if (!target) return { written: false, reason: 'disabled' };

  const maxBytes = options?.maxBytes ?? UX_EPISODE_MAX_BYTES;
  const record = buildUxEpisodeRecord(input);
  const line = `${JSON.stringify(record)}\n`;
  const lineBytes = Buffer.byteLength(line, 'utf8');

  try {
    mkdirSync(path.dirname(target), { recursive: true });
    try {
      const st = statSync(target);
      if (!st.isFile()) return { written: false, reason: 'not-a-file' };
      if (st.size + lineBytes > maxBytes) {
        return { written: false, reason: 'size-cap-exceeded' };
      }
      if ((st.mode & 0o777) !== UX_EPISODE_FILE_MODE) {
        chmodSync(target, UX_EPISODE_FILE_MODE);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        return { written: false, reason: 'write-failed' };
      }
      if (lineBytes > maxBytes) {
        return { written: false, reason: 'size-cap-exceeded' };
      }
    }

    appendFileSync(target, line, { encoding: 'utf8', mode: UX_EPISODE_FILE_MODE });
    chmodSync(target, UX_EPISODE_FILE_MODE);
    return { written: true, path: target, record };
  } catch {
    return { written: false, reason: 'write-failed' };
  }
}

export interface FeatureEventForEpisode {
  featureKey: string;
  event: 'expose' | 'attempt' | 'success' | 'fail';
  actorType: 'guest' | 'user' | 'owner';
  failCode?: string | null;
  props?: Record<string, unknown> | null;
}

/** 将已校验白名单的特征/UI 观测事件映射为脱敏 UX 回合记录并 fail-open 写盘。 */
export function recordUxEpisodeFromFeatureEvent(
  episodeId: string,
  input: FeatureEventForEpisode,
  options?: UxEpisodeWriteOptions,
): UxEpisodeWriteResult {
  const props = input.props ?? undefined;
  const ttftRaw =
    typeof props?.ttft_ms === 'number'
      ? props.ttft_ms
      : typeof props?.latencyMs === 'number'
        ? props.latencyMs
        : null;
  const defaultOutcome =
    input.event === 'fail' ? 'failed' : input.event === 'success' ? 'completed' : 'recorded';
  const surface = sanitizeToken(
    props?.surface,
    input.actorType === 'owner' ? 'admin' : 'web',
  );

  return appendUxEpisodeLog(
    {
      episode_id: episodeId,
      episode: input.featureKey,
      mode: input.event,
      surface,
      ttft_ms: ttftRaw,
      degraded_to_deterministic:
        props?.degraded_to_deterministic === true || props?.degraded === true,
      user_aborted: props?.user_aborted === true || props?.aborted === true,
      validation_errors:
        typeof props?.validation_errors === 'number' ? props.validation_errors : 0,
      outcome: typeof props?.outcome === 'string' ? props.outcome : defaultOutcome,
      error_code: input.failCode ?? null,
    },
    options,
  );
}
