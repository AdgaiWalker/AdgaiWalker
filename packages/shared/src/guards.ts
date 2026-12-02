/**
 * Shared runtime guards, schema-version checks, and parse result primitives.
 */

export type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: string };

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const asRecord = (value: unknown): Record<string, unknown> | null =>
  isRecord(value) ? value : null;

export const asNonEmptyString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

export const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

export const isStringMatrix = (value: unknown): value is string[][] =>
  Array.isArray(value) && value.every(isStringArray);

export const isNumber = (value: unknown): value is number => typeof value === 'number';

export const isOneOf =
  <const T extends readonly string[]>(values: T) =>
  (value: unknown): value is T[number] =>
    typeof value === 'string' && (values as readonly string[]).includes(value);

export const everyItem = (value: unknown, check: (item: unknown) => boolean): boolean =>
  Array.isArray(value) && value.every(check);

export function parseBoundedInt(raw: unknown, min: number, max: number, emptyValue: number | null): number | null {
  if (raw === undefined || raw === null || raw === '') return emptyValue;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) return null;
  return value;
}

export function collect(...pairs: Array<[boolean, string]>): string[] {
  return pairs.filter(([bad]) => bad).map(([, message]) => message);
}

export function checkSchemaVersion(
  raw: Record<string, unknown>,
  expected: number,
  remediation: string,
): string | null {
  const version = raw.schemaVersion;
  if (typeof version !== 'number') {
    return `缺 schemaVersion（旧格式没有版本位），${remediation}`;
  }
  if (version !== expected) {
    return `schemaVersion ${version} 与当前 ${expected} 不匹配，${remediation}`;
  }
  return null;
}
