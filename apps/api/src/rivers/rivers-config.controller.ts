import { Body, Controller, Get, Inject, Put } from '@nestjs/common';
import { GOODLOOP_RIVER_ID, type ConnectedRiverConfig } from '@walker/shared/goodloop';
import { FsRiversConfig } from '../adapters/fs-rivers-config';
import { validationError } from '../common/http-error';

const RIVER_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

function assertSafeRiverUrl(raw: string, label: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw validationError(`${label} 格式不正确`);
  }
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw validationError(`${label} 必须使用 https:// 协议`);
  }
  if (parsed.username || parsed.password) {
    throw validationError(`${label} 不能包含内嵌凭据`);
  }
  return trimmed.replace(/\/+$/, '');
}

@Controller('api/admin/rivers')
export class RiversConfigController {
  constructor(@Inject(FsRiversConfig) private readonly store: FsRiversConfig) {}

  @Get()
  getRivers(): { rivers: ConnectedRiverConfig[] } {
    return { rivers: this.store.read() };
  }

  @Put()
  putRivers(@Body() body: { rivers?: unknown }): { rivers: ConnectedRiverConfig[] } {
    if (!body || !Array.isArray(body.rivers) || body.rivers.length === 0) {
      throw validationError('rivers 必须是非空数组');
    }
    if (body.rivers.length > 20) {
      throw validationError('最多接入 20 条大河配置');
    }
    const seen = new Set<string>();
    const validated: ConnectedRiverConfig[] = [];
    for (const item of body.rivers) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw validationError('大河配置项格式非法');
      }
      const r = item as Record<string, unknown>;
      const id = typeof r.id === 'string' ? r.id.trim().toLowerCase() : '';
      const name = typeof r.name === 'string' ? r.name.trim() : '';
      const mode = r.mode === 'legacy' ? 'legacy' : r.mode === 'studio' ? 'studio' : null;
      if (!RIVER_ID_RE.test(id) || !name || !mode) {
        throw validationError('大河配置缺少合法 id、name 或 mode');
      }
      if (seen.has(id)) {
        throw validationError(`存在重复大河 id：${id}`);
      }
      seen.add(id);
      const origin = assertSafeRiverUrl(String(r.origin ?? ''), '大河站点地址');
      const embedUrl = assertSafeRiverUrl(String(r.embedUrl ?? ''), 'Studio 嵌入地址');
      const studioOrigin = new URL(embedUrl).origin;
      validated.push({ id, name, origin, studioOrigin, embedUrl, mode });
    }
    if (!validated.some((r) => r.id === GOODLOOP_RIVER_ID)) {
      throw validationError('不能移除默认 Goodloop 大河配置');
    }
    return { rivers: this.store.write(validated) };
  }
}
