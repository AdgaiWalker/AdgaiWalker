import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PATH_METADATA } from '@nestjs/common/constants';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_GOODLOOP_RIVER_CONFIG, FsRiversConfig } from '../adapters/fs-rivers-config';
import { RiversConfigController } from './rivers-config.controller';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-rivers-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('FsRiversConfig & RiversConfigController', () => {
  it('Controller 路由前缀不含 api/，与代理层剥离规则一致', () => {
    expect(Reflect.getMetadata(PATH_METADATA, RiversConfigController)).toBe('admin/rivers');
  });

  it('未持久化时返回默认 Goodloop Studio 配置，写入后跨实例持久化读取', () => {
    const dir = makeTempDir();
    const store = new FsRiversConfig(dir);
    const ctrl = new RiversConfigController(store);

    expect(ctrl.getRivers().rivers).toEqual([DEFAULT_GOODLOOP_RIVER_CONFIG]);

    const saved = ctrl.putRivers({
      rivers: [
        DEFAULT_GOODLOOP_RIVER_CONFIG,
        {
          id: 'ai-river',
          name: 'AI River',
          origin: 'https://river.example.com',
          studioOrigin: 'https://studio.river.example.com',
          embedUrl: 'https://studio.river.example.com/embed',
          mode: 'studio',
        },
      ],
    });
    expect(saved.rivers).toHaveLength(2);

    const store2 = new FsRiversConfig(dir);
    expect(store2.read().map((r) => r.id)).toEqual(['goodloop', 'ai-river']);
  });

  it('拒绝非 HTTPS 地址与移除默认 Goodloop 配置', () => {
    const ctrl = new RiversConfigController(new FsRiversConfig(makeTempDir()));
    expect(() =>
      ctrl.putRivers({
        rivers: [
          {
            id: 'goodloop',
            name: 'Goodloop',
            origin: 'http://evil.example.com',
            studioOrigin: 'https://studio.goodloop.si',
            embedUrl: 'https://studio.goodloop.si/embed',
            mode: 'studio',
          },
        ],
      }),
    ).toThrow(/https:\/\//);

    expect(() =>
      ctrl.putRivers({
        rivers: [
          {
            id: 'other',
            name: 'Other',
            origin: 'https://other.example.com',
            studioOrigin: 'https://studio.other.example.com',
            embedUrl: 'https://studio.other.example.com/embed',
            mode: 'studio',
          },
        ],
      }),
    ).toThrow(/Goodloop/);
  });
});
