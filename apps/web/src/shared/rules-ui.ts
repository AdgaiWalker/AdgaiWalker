/**
 * 前台展示用规则文案（限流数字与 packages/shared 同源，不在 UI 重写状态机）
 */
import { CLUE_BODY_MIN_LENGTH, GUEST_INTAKE_QUOTA, RATE_LIMITS, RATE_WINDOW_MINUTES } from '@walker/shared';

export const GUEST_RATE_LIMIT = RATE_LIMITS.guestPerWindow;
export { CLUE_BODY_MIN_LENGTH, GUEST_INTAKE_QUOTA, RATE_WINDOW_MINUTES };

export const ERROR_CODE_LABELS: Record<string, string> = {
  'guest-quota-exceeded': `游客完整问答次数已用完（每位访客 ${GUEST_INTAKE_QUOTA} 次）。登录后可继续，或改用管理端热记。`,
  'rate-limited': `请求过于频繁（游客 ${GUEST_RATE_LIMIT} 次 / ${RATE_WINDOW_MINUTES} 分钟）。请稍后再试。`,
  'storage-unavailable': '服务暂时无法写入，请稍后再试。',
  'validation-error': '输入不合法，请检查后重试。',
  'clue-body-too-short': `描述至少 ${CLUE_BODY_MIN_LENGTH} 个字（去掉首尾空格）。`,
  'missing-clue': '主选必须挂入池线索。',
  'network-error': '连不上提问服务，请稍后再试。本地开发时可确认 API 已启动；文章仍可阅读。',
  'api-not-found': '提问接口暂不可用；你仍可以阅读文章。',
  'api-unavailable': '提问服务暂时不可用，请稍后再试，或先读读文章。',
  'request-failed': '请求失败，请稍后再试。',
  'client-abort': '已打断生成。',
};

export function explainErrorCode(code: string | undefined, fallback?: string, quota?: number): string {
  if (!code) return fallback ?? '请求失败';
  if (code === 'guest-quota-exceeded') {
    const q = quota ?? GUEST_INTAKE_QUOTA;
    return `游客完整问答次数已用完（每位访客 ${q} 次）。登录后可继续，或改用管理端热记。`;
  }
  return ERROR_CODE_LABELS[code] ?? fallback ?? code;
}

const CLUE_POOL_STATUS_LABELS: Record<string, string> = {
  candidate: '候选（等站主主选）',
  'in-pool': '已入池',
  discarded: '已归档',
};

export function cluePoolStatusLabel(status: string): string {
  return CLUE_POOL_STATUS_LABELS[status] ?? status;
}
