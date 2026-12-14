/**
 * 纯字节二进制媒体魔数嗅探与 ISO-BMFF MP4 faststart 检测（零依赖，Fail-Closed）。
 */
import type { MediaKind } from './media-url.js';

export interface SniffedMediaType {
  mime: string;
  ext: string;
  kind: MediaKind;
}

export interface Mp4FaststartReport {
  isIsoBmff: boolean;
  brand: string;
  isQuickTime: boolean;
  hasMoov: boolean;
  hasMdat: boolean;
  /** true 表示 moov 元数据在 mdat 之前，支持浏览器边下边播与秒拖进度条 */
  faststart: boolean;
}

const MP4_BRANDS = new Set(['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V ', 'M4VH', 'M4VP', 'f4v ']);
const TEXT_DISGUISE_PREFIXES = ['<svg', '<!doctype', '<html', '<?xml', '<script'] as const;

function bytesMatch(buf: Uint8Array, offset: number, sig: readonly number[]): boolean {
  if (buf.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) {
    if (buf[offset + i] !== sig[i]) return false;
  }
  return true;
}

function asciiAt(buf: Uint8Array, offset: number, len: number): string {
  if (buf.length < offset + len) return '';
  let s = '';
  for (let i = 0; i < len; i += 1) s += String.fromCharCode(buf[offset + i]!);
  return s;
}

/** 二进制文件头魔数嗅探（Fail-Closed：绝不信任后缀与 Content-Type，明确拒绝 SVG/HTML/脚本）。 */
export function sniffMediaMagicBytes(bytes: Uint8Array): SniffedMediaType | null {
  if (bytes.length < 12) return null;
  const headSample = asciiAt(bytes, 0, Math.min(64, bytes.length)).trimStart().toLowerCase();
  if (TEXT_DISGUISE_PREFIXES.some((prefix) => headSample.startsWith(prefix))) return null;

  if (bytesMatch(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mime: 'image/png', ext: '.png', kind: 'image' };
  }
  if (bytesMatch(bytes, 0, [0xff, 0xd8, 0xff])) {
    return { mime: 'image/jpeg', ext: '.jpg', kind: 'image' };
  }
  if (asciiAt(bytes, 0, 4) === 'RIFF' && asciiAt(bytes, 8, 4) === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp', kind: 'image' };
  }
  const gif = asciiAt(bytes, 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') {
    return { mime: 'image/gif', ext: '.gif', kind: 'image' };
  }
  if (bytesMatch(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3])) {
    return { mime: 'video/webm', ext: '.webm', kind: 'video' };
  }
  if (asciiAt(bytes, 4, 4) === 'ftyp') {
    const brand = asciiAt(bytes, 8, 4);
    if (brand === 'avif' || brand === 'avis') return { mime: 'image/avif', ext: '.avif', kind: 'image' };
    if (brand === 'qt  ') return { mime: 'video/quicktime', ext: '.mov', kind: 'video' };
    if (MP4_BRANDS.has(brand)) return { mime: 'video/mp4', ext: '.mp4', kind: 'video' };
  }
  return null;
}

/** 纯字节 ISO-BMFF 顶层 box 扫描：判断 MP4/MOV 的 `moov` 索引是否在 `mdat` 媒体数据之前。 */
export function inspectMp4Faststart(bytes: Uint8Array): Mp4FaststartReport {
  if (bytes.length < 12 || asciiAt(bytes, 4, 4) !== 'ftyp') {
    return { isIsoBmff: false, brand: '', isQuickTime: false, hasMoov: false, hasMdat: false, faststart: false };
  }

  const brand = asciiAt(bytes, 8, 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  let moovOffset = -1;
  let mdatOffset = -1;

  while (offset + 8 <= bytes.length) {
    let size = view.getUint32(offset, false);
    const boxType = asciiAt(bytes, offset + 4, 4);
    if (size === 1) {
      if (offset + 16 > bytes.length) break;
      size = view.getUint32(offset + 8, false) * 4294967296 + view.getUint32(offset + 12, false);
      if (size < 16) break;
    } else if (size === 0) {
      size = bytes.length - offset;
    } else if (size < 8) {
      break;
    }

    if (boxType === 'moov' && moovOffset < 0) moovOffset = offset;
    if (boxType === 'mdat' && mdatOffset < 0) mdatOffset = offset;
    if (moovOffset >= 0 && mdatOffset >= 0) break;

    const next = offset + size;
    if (!Number.isFinite(next) || next <= offset) break;
    offset = next;
  }

  return {
    isIsoBmff: true,
    brand,
    isQuickTime: brand === 'qt  ',
    hasMoov: moovOffset >= 0,
    hasMdat: mdatOffset >= 0,
    faststart: moovOffset >= 0 && (mdatOffset < 0 || moovOffset < mdatOffset),
  };
}
