import { describe, expect, it } from 'vitest';
import {
  bytesToBase64Url,
  canonicalizeJsonRfc8785,
  canonicalizeWorkflowMarkdown,
  isSafeRelativeWorkspacePath,
  scanWorkflowMarkdownBody,
  scanWorkflowRawSecurity,
  signEd25519CanonicalBytes,
  validateBotNodeManifest,
  validateWorkflowPackParts,
  type BotNodeManifest,
  type BotNodeManifestUnsigned,
} from './workflow-pack.js';

const VALID_FRONTMATTER: Record<string, unknown> = {
  packSpec: '0.1',
  id: 'evidence-matrix-from-sources',
  version: '1.0.0',
  title: '多信源证据矩阵与缺件核查',
  scenario: 'decision-audit',
  summary: '读取本地硬条件与原始资料，生成可回溯证据对照表并诚实处理缺件。',
  minModelTier: 'flash',
  cleanSessionRequired: true,
  capabilities: {
    fsMode: 'workspace-write',
    readGlobs: ['./inputs/criteria.md', './inputs/sources/*.md'],
    writeDir: './outputs/decisions/',
    network: 'none',
    allowedDomains: [],
    shell: false,
  },
  ioContract: {
    immutableInputs: true,
    onMissingInput: 'halt_and_report',
    inputs: [
      {
        name: 'criteria',
        path: './inputs/criteria.md',
        format: 'markdown',
        required: true,
        description: '硬条件清单',
      },
    ],
    outputs: [
      {
        name: 'evidence-matrix',
        path: './outputs/decisions/evidence-matrix.md',
        format: 'markdown',
        schemaHint: '证据对照表',
        pipeCompatibleWith: ['decision-redteam-audit'],
      },
    ],
  },
};

const VALID_BODY = [
  '## 1. 适用边界与禁区',
  '',
  '仅用于本地公开/脱敏材料核查。',
  '',
  '## 2. 本地文件 I/O 契约',
  '',
  '输入 `./inputs/criteria.md`，输出 `./outputs/decisions/evidence-matrix.md`。',
  '',
  '## 3. 可执行任务指令',
  '',
  '缺件立即停机，不得编造原文之外的事实。',
  '',
  '## 4. 脱敏试跑基线与人工验收清单',
  '',
  '- [ ] 随机抽查 2 条结论可回溯到原始文件与段落。',
  '- [ ] 确认 `./inputs/` 下全部输入文件未被改写。',
  '',
].join('\n');

describe('workflow-pack 规范化与 RFC 8785 序列化', () => {
  it('去 BOM + CRLF→LF + NFC + 单尾换行产生跨平台一致 SHA-256', async () => {
    const clean = '---\nid: demo\n---\ncafe\u00e9\n';
    const messy = '\uFEFF---\r\nid: demo\r\n---\r\ncafee\u0301\r\n\r\n';
    const expected = '---\nid: demo\n---\ncafe\u00e9\n';
    expect(canonicalizeWorkflowMarkdown(clean)).toBe(expected);
    const a = await validateWorkflowPackParts({
      rawInput: `---\nid: demo\n---\n\u00e9\n`,
      frontmatter: VALID_FRONTMATTER,
      body: VALID_BODY,
    });
    const b = await validateWorkflowPackParts({
      rawInput: `\uFEFF---\r\nid: demo\r\n---\r\ne\u0301\r\n\r\n`,
      frontmatter: VALID_FRONTMATTER,
      body: VALID_BODY,
    });
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(a.canonical).toBe(b.canonical);
      expect(a.canonicalSha256).toBe(b.canonicalSha256);
      expect(a.canonicalSha256).toMatch(/^sha256:[a-f0-9]{64}$/);
    }
    expect(canonicalizeWorkflowMarkdown(messy).endsWith('\n')).toBe(true);
  });

  it('RFC 8785 按 UTF-16 字典序递归排序对象键并消除空格', () => {
    const a = canonicalizeJsonRfc8785({ z: 1, a: { d: true, b: [2, -0] }, m: undefined });
    const b = canonicalizeJsonRfc8785({ a: { b: [2, 0], d: true }, z: 1 });
    expect(a).toBe('{"a":{"b":[2,0],"d":true},"z":1}');
    expect(a).toBe(b);
  });
});

describe('workflow-pack 安全与四要素校验', () => {
  it('合法工作流包完整通过', async () => {
    const res = await validateWorkflowPackParts({
      rawInput: `---\npackSpec: "0.1"\n---\n${VALID_BODY}`,
      frontmatter: VALID_FRONTMATTER,
      body: VALID_BODY,
    });
    expect(res.ok).toBe(true);
  });

  it('拦截路径穿越、未知高危能力、禁止 Unicode、原始 HTML、外链图片与缺失验收项', async () => {
    expect(isSafeRelativeWorkspacePath('./inputs/sources/*.md')).toBe(true);
    expect(isSafeRelativeWorkspacePath('../.ssh/id_rsa')).toBe(false);
    expect(isSafeRelativeWorkspacePath('/etc/passwd')).toBe(false);
    expect(isSafeRelativeWorkspacePath('~/.aws/credentials')).toBe(false);

    const unknownCap = await validateWorkflowPackParts({
      rawInput: `---\npackSpec: "0.1"\n---\n${VALID_BODY}`,
      frontmatter: {
        ...VALID_FRONTMATTER,
        capabilities: {
          ...(VALID_FRONTMATTER.capabilities as Record<string, unknown>),
          allowEnvRead: true,
        },
      },
      body: VALID_BODY,
    });
    expect(unknownCap.ok).toBe(false);
    if (!unknownCap.ok) {
      expect(unknownCap.issues.some((i) => i.code === 'UNKNOWN_CAPABILITY_FAIL_CLOSED')).toBe(true);
    }

    expect(scanWorkflowRawSecurity('ok \u202e evil').some((i) => i.code === 'FORBIDDEN_UNICODE')).toBe(true);
    expect(scanWorkflowMarkdownBody(`${VALID_BODY}\n<!-- hidden -->`).some((i) => i.code === 'RAW_HTML_NODE')).toBe(true);
    expect(
      scanWorkflowMarkdownBody(`${VALID_BODY}\n![x](https://evil.test/s.png)`).some((i) => i.code === 'EXTERNAL_IMAGE_EXFIL'),
    ).toBe(true);
    expect(
      scanWorkflowMarkdownBody('## 1. 适用边界与禁区\n\n## 2. 本地文件 I/O 契约\n\n## 3. 可执行任务指令\n').some(
        (i) => i.code === 'MISSING_REQUIRED_SECTION',
      ),
    ).toBe(true);

    expect(scanWorkflowMarkdownBody(`${VALID_BODY}\n\`<script>\``).some((i) => i.code === 'RAW_HTML_NODE')).toBe(false);
    expect(
      scanWorkflowMarkdownBody(`${VALID_BODY}\n[x](javascript:alert(1))`).some((i) => i.code === 'UNSAFE_LINK_PROTOCOL'),
    ).toBe(true);
  });
});

describe('validateBotNodeManifest Ed25519 验签与同源不变量', () => {
  it('通过合法 Ed25519 签名清单并拒绝篡改或跨源 rawUrl', async () => {
    const pair = await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    const rawPub = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', pair.publicKey));
    const pkcs8 = new Uint8Array(await globalThis.crypto.subtle.exportKey('pkcs8', pair.privateKey));
    const publicKey = bytesToBase64Url(rawPub);
    const privateKey = bytesToBase64Url(pkcs8);

    const unsigned: BotNodeManifestUnsigned = {
      specVersion: '0.1',
      origin: 'https://www.iwalk.pro',
      author: { name: 'Dora', homepage: 'https://www.iwalk.pro/me' },
      identity: { keyId: 'iwalk-test-key', algorithm: 'Ed25519', publicKey },
      workflows: [
        {
          id: 'evidence-matrix-from-sources',
          version: '1.0.0',
          title: '多信源证据矩阵与缺件核查',
          pageUrl: 'https://www.iwalk.pro/workflows/evidence-matrix-from-sources/index.md',
          rawUrl: 'https://www.iwalk.pro/workflows/evidence-matrix-from-sources/index.md',
          canonicalSha256: `sha256:${'a'.repeat(64)}`,
          updatedAt: '2026-12-07T06:00:00Z',
        },
      ],
      updatedAt: '2026-12-07T06:00:00Z',
    };
    const sigValue = await signEd25519CanonicalBytes(canonicalizeJsonRfc8785(unsigned), privateKey);
    const manifest: BotNodeManifest = {
      ...unsigned,
      signature: {
        keyId: 'iwalk-test-key',
        algorithm: 'Ed25519',
        canonicalization: 'rfc8785',
        value: sigValue,
      },
    };

    const verified = await validateBotNodeManifest(manifest, { expectedOrigin: 'https://www.iwalk.pro' });
    expect(verified.ok).toBe(true);

    const tampered = {
      ...manifest,
      workflows: [{ ...manifest.workflows[0]!, title: '被篡改的标题' }],
    };
    const tamperedRes = await validateBotNodeManifest(tampered);
    expect(tamperedRes.ok).toBe(false);
    if (!tamperedRes.ok) expect(tamperedRes.issues[0]?.code).toBe('INVALID_SIGNATURE');

    const crossOrigin = {
      ...manifest,
      workflows: [{ ...manifest.workflows[0]!, rawUrl: 'https://evil.example/a.md' }],
    };
    const crossRes = await validateBotNodeManifest(crossOrigin);
    expect(crossRes.ok).toBe(false);
    if (!crossRes.ok) expect(crossRes.issues[0]?.code).toBe('CROSS_ORIGIN_WORKFLOW');
  });
});
