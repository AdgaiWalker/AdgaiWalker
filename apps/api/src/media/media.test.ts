import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MEDIA_MAX_LOCAL_IMAGE_BYTES } from '@walker/shared/media';
import { FsMediaStorageConfig } from '../adapters/fs-media-storage-config';
import { publishSingleArticle, publishSingleTranslation } from '../adapters/git-content-plumbing';
import { createPresignedPutUrl, createSignedHeadBucketRequest } from '../adapters/s3-sigv4';
import { ApiError } from '../common/http-error';
import { MediaService } from './media.service';

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true });
  return stdout.trim();
}

function makeMinimalWebp(tag = 'DEMO'): Buffer {
  const body = Buffer.from(`VP8 ${tag}0123456789`, 'ascii');
  const buf = Buffer.alloc(12 + body.length);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(4 + body.length, 4);
  buf.write('WEBP', 8, 'ascii');
  body.copy(buf, 12);
  return buf;
}

function makeMinimalMp4(): Buffer {
  const buf = Buffer.alloc(24);
  buf.writeUInt32BE(24, 0);
  buf.write('ftypisom', 4, 'ascii');
  return buf;
}

describe('MediaService, SigV4 签名与本地媒体原子打包', () => {
  let tmpRoot: string;
  let homeDir: string;
  let repoRoot: string;
  let storage: FsMediaStorageConfig;
  let service: MediaService;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-media-'));
    homeDir = path.join(tmpRoot, 'dsh-home');
    repoRoot = path.join(tmpRoot, 'repo');
    await fs.mkdir(repoRoot, { recursive: true });
    storage = new FsMediaStorageConfig(homeDir);
    service = new MediaService(storage, () => repoRoot);
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('SigV4 生成确定性的 R2/S3 预签名 PUT URL 与 HEAD Bucket 签名头', async () => {
    const fixedDate = new Date('2026-12-13T12:00:00.000Z');
    const signedPut = await createPresignedPutUrl({
      endpoint: 'https://acc123.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'walker-media',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'SECRETEXAMPLE',
      key: 'media/videos/0123456789abcdef01234567.mp4',
      contentType: 'video/mp4',
      expiresInSec: 600,
      now: fixedDate,
    });
    expect(signedPut.uploadUrl).toContain('https://acc123.r2.cloudflarestorage.com/walker-media/media/videos/0123456789abcdef01234567.mp4?');
    expect(signedPut.uploadUrl).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    expect(signedPut.uploadUrl).toContain('X-Amz-Date=20261213T120000Z');
    expect(signedPut.uploadUrl).toContain('X-Amz-SignedHeaders=content-type%3Bhost');
    expect(signedPut.uploadUrl).toMatch(/X-Amz-Signature=[a-f0-9]{64}$/);
    expect(signedPut.uploadUrl).not.toContain('SECRETEXAMPLE');
    expect(signedPut.headers).toEqual({ 'Content-Type': 'video/mp4' });

    const headReq = await createSignedHeadBucketRequest(
      {
        endpoint: 'https://acc123.r2.cloudflarestorage.com',
        region: 'auto',
        bucket: 'walker-media',
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'SECRETEXAMPLE',
      },
      fixedDate,
    );
    expect(headReq.url).toBe('https://acc123.r2.cloudflarestorage.com/walker-media');
    expect(headReq.headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/20261213\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/);
  });

  it('对象存储配置：0600 落盘不回显 Secret、更新域名自动保秘钥、L3 清除 fail-closed', async () => {
    expect(service.readStorageConfig().mode).toBe('local');
    expect(service.readStorageConfig().hasSecretAccessKey).toBe(false);

    // 首次配置缺少 Secret 拒绝
    expect(() =>
      service.saveStorageConfig({
        endpoint: 'https://acc123.r2.cloudflarestorage.com',
        bucket: 'walker-media',
        publicBaseUrl: 'https://media.iwalk.pro',
        accessKeyId: 'AK123',
      }),
    ).toThrow(ApiError);

    // 非 HTTPS 远端地址拒绝
    expect(() =>
      service.saveStorageConfig({
        endpoint: 'http://evil.example.com',
        bucket: 'walker-media',
        publicBaseUrl: 'https://media.iwalk.pro',
        accessKeyId: 'AK123',
        secretAccessKey: 'SK123',
      }),
    ).toThrow(ApiError);

    const saved = service.saveStorageConfig({
      endpoint: 'https://acc123.r2.cloudflarestorage.com/',
      bucket: 'walker-media',
      publicBaseUrl: 'https://media.iwalk.pro/',
      accessKeyId: 'AK123',
      secretAccessKey: 'SUPER_SECRET',
    });
    expect(saved.mode).toBe('s3');
    expect(saved.hasSecretAccessKey).toBe(true);
    expect(JSON.stringify(saved)).not.toContain('SUPER_SECRET');

    // 留空 Secret 更新域名，保持既有密钥不丢失
    const updated = service.saveStorageConfig({
      endpoint: 'https://acc123.r2.cloudflarestorage.com',
      bucket: 'walker-media',
      publicBaseUrl: 'https://cdn.iwalk.pro',
      accessKeyId: 'AK123',
    });
    expect(updated.publicBaseUrl).toBe('https://cdn.iwalk.pro');
    expect(storage.read()?.secretAccessKey).toBe('SUPER_SECRET');

    // 连通测试：200 OK 与 403 鉴权失败均如实返回
    const okFetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    const okTest = await service.testStorageConfig(okFetch as unknown as typeof fetch);
    expect(okTest.ok).toBe(true);
    expect(okTest.mode).toBe('s3');

    const deniedFetch = vi.fn().mockResolvedValue(new Response(null, { status: 403 }));
    const deniedTest = await service.testStorageConfig(deniedFetch as unknown as typeof fetch);
    expect(deniedTest.ok).toBe(false);
    expect(deniedTest.detail).toContain('403');

    // L3 清除必须 confirm === true
    expect(() => service.clearStorageConfig(undefined)).toThrow(ApiError);
    expect(() => service.clearStorageConfig(false)).toThrow(ApiError);
    expect(() => service.clearStorageConfig('true')).toThrow(ApiError);
    expect(service.readStorageConfig().mode).toBe('s3');

    const cleared = service.clearStorageConfig(true);
    expect(cleared.mode).toBe('local');
    expect(cleared.hasSecretAccessKey).toBe(false);
  });

  it('本地图片上传：内容寻址去重、严格拒绝伪装 SVG/HTML/超大包与路径穿越', async () => {
    const webp = makeMinimalWebp('A1');
    const first = await service.uploadLocalImage(webp);
    const second = await service.uploadLocalImage(webp);
    expect(first.url).toMatch(/^\/uploads\/media\/[a-f0-9]{24}\.webp$/);
    expect(second.url).toBe(first.url);

    const readBack = await service.readLocalMedia(first.filename);
    expect(readBack.mime).toBe('image/webp');
    expect(readBack.bytes.equals(webp)).toBe(true);

    // 伪装 SVG / HTML 坚决拒绝
    await expect(service.uploadLocalImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).rejects.toMatchObject({ status: 415 });
    await expect(service.uploadLocalImage(Buffer.from('<!doctype html><script>alert(1)</script>'))).rejects.toMatchObject({ status: 415 });

    // 视频走本地接口拒绝并提示配置 R2
    await expect(service.uploadLocalImage(makeMinimalMp4())).rejects.toMatchObject({ status: 409 });

    // 超出上限拒绝
    const huge = Buffer.alloc(MEDIA_MAX_LOCAL_IMAGE_BYTES + 1);
    await expect(service.uploadLocalImage(huge)).rejects.toMatchObject({ status: 413 });

    // 路径穿越拒绝
    await expect(service.readLocalMedia('../package.json')).rejects.toMatchObject({ status: 404 });
    await expect(service.readLocalMedia('evil.svg')).rejects.toMatchObject({ status: 404 });
  });

  it('预签名校验：未配 R2 返回 409；配置后按白名单签发视频/封面直传地址并支持 HEAD 秒传去重', async () => {
    const sha = 'a'.repeat(64);
    await expect(
      service.presignUpload({ kind: 'video', sha256: sha, mime: 'video/mp4', bytes: 1024 }),
    ).rejects.toBeInstanceOf(ApiError);

    service.saveStorageConfig({
      endpoint: 'https://acc123.r2.cloudflarestorage.com',
      bucket: 'walker-media',
      publicBaseUrl: 'https://media.iwalk.pro',
      accessKeyId: 'AK123',
      secretAccessKey: 'SK123',
    });

    await expect(
      service.presignUpload({ kind: 'image', sha256: sha, mime: 'image/svg+xml', bytes: 128 }),
    ).rejects.toBeInstanceOf(ApiError);

    const notFoundFetch = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    const presign = await service.presignUpload(
      { kind: 'video', sha256: sha, mime: 'video/mp4', bytes: 12_000_000 },
      notFoundFetch as unknown as typeof fetch,
    );
    expect(presign.key).toBe(`media/videos/${sha.slice(0, 24)}.mp4`);
    expect(presign.publicUrl).toBe(`https://media.iwalk.pro/media/videos/${sha.slice(0, 24)}.mp4`);
    expect(presign.method).toBe('PUT');
    expect(presign.uploadUrl).toContain('X-Amz-Signature=');
    expect(presign.alreadyExists).toBeUndefined();

    const existsFetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    const deduped = await service.presignUpload(
      { kind: 'video', sha256: sha, mime: 'video/mp4', bytes: 12_000_000 },
      existsFetch as unknown as typeof fetch,
    );
    expect(deduped.alreadyExists).toBe(true);
    expect(deduped.publicUrl).toBe(presign.publicUrl);
  });

  it('单篇与译文原子发布：自动打包正文引用的本地图片进同一提交，缺图时 fail-closed 拦截，sparse-checkout 仍可读回预览', async () => {
    const bareDir = path.join(tmpRoot, 'origin.git');
    const seedDir = path.join(tmpRoot, 'seed');
    const serverDir = path.join(tmpRoot, 'server');
    await fs.mkdir(bareDir, { recursive: true });
    await git(bareDir, ['init', '--bare', '--initial-branch=main']);

    await git(tmpRoot, ['clone', bareDir, seedDir]);
    await git(seedDir, ['config', 'user.name', 'Seed']);
    await git(seedDir, ['config', 'user.email', 'seed@example.com']);
    await fs.mkdir(path.join(seedDir, 'content/log'), { recursive: true });
    await fs.writeFile(path.join(seedDir, 'content/log/init.md'), '---\ntitle: "Init"\ndate: 2026-12-01\n---\n\nHi\n', 'utf8');
    await git(seedDir, ['add', '.']);
    await git(seedDir, ['commit', '-m', 'init']);
    await git(seedDir, ['push', '-u', 'origin', 'main']);

    // 模拟生产服务器仅 sparse-checkout /content/
    await git(tmpRoot, ['clone', '--no-checkout', bareDir, serverDir]);
    await git(serverDir, ['sparse-checkout', 'init', '--no-cone']);
    await git(serverDir, ['sparse-checkout', 'set', '/content/']);
    await git(serverDir, ['checkout', 'main']);
    await git(serverDir, ['config', 'user.name', 'Walker Publisher']);
    await git(serverDir, ['config', 'user.email', 'walker@iwalk.pro']);

    const serverMedia = new MediaService(storage, () => serverDir);
    const uploaded = await serverMedia.uploadLocalImage(makeMinimalWebp('BUNDLE'));

    // 1) 引用不存在的本地图片必须 fail-closed 拒绝发布
    const missingRes = await publishSingleArticle({
      repoRoot: serverDir,
      slug: 'missing-media',
      ext: '.md',
      rawContent: '---\ntitle: "Missing"\ndate: 2026-12-13\n---\n\n![缺失](/uploads/media/deadbeefdeadbeefdeadbeef.webp)\n',
      releaseId: 'rel-missing',
    });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.error).toContain('deadbeefdeadbeefdeadbeef.webp');

    // 2) 引用已上传的本地图片 -> 文章与图片在同一原子提交进入 origin/main
    const okRes = await publishSingleArticle({
      repoRoot: serverDir,
      slug: 'with-photo',
      ext: '.md',
      rawContent: `---\ntitle: "Photo"\ndate: 2026-12-13\n---\n\n![实拍](${uploaded.url}#w=1200&h=800)\n`,
      releaseId: 'rel-photo',
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.commit).toBeTruthy();

    const filesInCommit = await git(bareDir, ['ls-tree', '-r', '--name-only', 'main']);
    expect(filesInCommit).toContain('content/log/with-photo.md');
    expect(filesInCommit).toContain(`public/uploads/media/${uploaded.filename}`);

    // 3) 即使删除本地工作区磁盘文件（模拟另一台 sparse-checkout 节点），readLocalMedia 仍能从 Git HEAD 读回预览
    await fs.rm(path.join(serverDir, 'public/uploads/media', uploaded.filename), { force: true });
    const fromGit = await serverMedia.readLocalMedia(uploaded.filename);
    expect(fromGit.mime).toBe('image/webp');
    expect(fromGit.bytes.length).toBe(uploaded.bytes);

    // 4) 译文引用已在远端存在的该图片无需重复磁盘存在也可正常发布
    const trRes = await publishSingleTranslation({
      repoRoot: serverDir,
      slug: 'with-photo',
      locale: 'en',
      rawContent: `---\ntitle: "Photo EN"\nsourceHash: "${'a'.repeat(64)}"\n---\n\n![Shot](${uploaded.url}#w=1200&h=800)\n`,
    });
    expect(trRes.ok).toBe(true);
  });
});
