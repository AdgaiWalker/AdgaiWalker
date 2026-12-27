import { HttpException, HttpStatus } from '@nestjs/common';
import type { ErrorCode } from '@walker/shared/ops';

export class ApiError extends HttpException {
  constructor(code: ErrorCode | string, status: HttpStatus, message?: string) {
    super({ code, message: message ?? code }, status);
  }
}

export function storageUnavailable(): ApiError {
  return new ApiError('storage-unavailable', HttpStatus.SERVICE_UNAVAILABLE);
}

export function validationError(message: string): ApiError {
  return new ApiError('validation-error', HttpStatus.BAD_REQUEST, message);
}

export function missingClue(): ApiError {
  return new ApiError('missing-clue', HttpStatus.BAD_REQUEST);
}

export function guestQuotaExceeded(): ApiError {
  return new ApiError(
    'guest-quota-exceeded',
    HttpStatus.TOO_MANY_REQUESTS,
    '游客完整问答次数已用完',
  );
}

export function rateLimited(): ApiError {
  return new ApiError('rate-limited', HttpStatus.TOO_MANY_REQUESTS);
}

function readErrorResponseRecord(error: unknown): Record<string, unknown> | null {
  const response = error instanceof HttpException ? error.getResponse() : null;
  return typeof response === 'object' && response !== null ? (response as Record<string, unknown>) : null;
}

/** 从 ApiError（或未知异常）中安全提取字符串错误码；非 ApiError 返回 null。 */
export function getApiErrorCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const record = readErrorResponseRecord(error);
  return typeof record?.code === 'string' ? record.code : null;
}

/** 从 Nest HttpException 或普通异常中提取统一错误码与可读消息。 */
export function extractHttpErrorMeta(
  error: unknown,
  fallbackCode: string,
  fallbackMessage: string,
): { code: string; message: string } {
  const record = readErrorResponseRecord(error);
  return {
    code: typeof record?.code === 'string' && record.code ? record.code : fallbackCode,
    message: typeof record?.message === 'string' && record.message ? record.message : fallbackMessage,
  };
}
