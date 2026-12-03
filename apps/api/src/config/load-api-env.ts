import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from '../common/fs-atomic';

/**
 * 寻找 API 的真实 .env 文件路径。
 *
 * 优先级：
 * 1. 显式指定的 customRoot / apiRoot；
 * 2. 当前工作目录（process.cwd() / .env）；
 * 3. 源码或构建产物相对路径（dev: apps/api/.env，prod: apps/api/dist/../../.env）。
 */
export function findApiEnvPath(customRoot?: string): string {
  if (customRoot) {
    const explicit = path.join(customRoot, '.env');
    if (fs.existsSync(explicit)) return explicit;
  }

  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(__dirname, '../../.env'),
    path.resolve(__dirname, '../../../.env'),
  ];

  for (const file of candidates) {
    if (fs.existsSync(file)) return file;
  }

  return customRoot ? path.join(customRoot, '.env') : candidates[0];
}

export function loadApiEnvFile(apiRoot?: string): void {
  const envFile = findApiEnvPath(apiRoot);
  if (!fs.existsSync(envFile)) return;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const separator = trimmed.indexOf('=');
    if (separator < 0) continue;
    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

/** 校验并持久化单个 API `.env` 变量：禁止换行注入，且用原子写 + `0o600` 落盘。 */
export function persistApiEnvVar(key: string, value: string, apiRoot?: string): void {
  if (!/^[A-Z0-9_]+$/.test(key)) {
    throw new Error(`Invalid env key: ${key}`);
  }
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`Invalid env value for ${key}: control characters are not allowed`);
  }
  process.env[key] = value;
  const envFile = findApiEnvPath(apiRoot);
  if (!fs.existsSync(envFile)) return;
  const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);
  const keyPattern = new RegExp(`^\\s*${key}\\s*=`);
  let found = false;
  const nextLines = lines.map((line) => {
    if (keyPattern.test(line)) {
      found = true;
      return `${key}=${value}`;
    }
    return line;
  });
  if (!found) {
    nextLines.push(`${key}=${value}`);
  }
  atomicWriteFileSync(envFile, nextLines.join('\n'), { mode: 0o600 });
}
