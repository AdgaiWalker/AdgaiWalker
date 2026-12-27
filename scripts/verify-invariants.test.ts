import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { collectInvariantViolations } from './verify-invariants';

test('verify-invariants catches raw fetch, missing noValidate, and banned deps in isolated fixture', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-invariants-'));
  try {
    fs.mkdirSync(path.join(tmp, 'apps/web/src/components'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'apps/admin/src/pages'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'package.json'),
      JSON.stringify({ dependencies: { '@refinedev/core': '^4.0.0' } }),
    );
    fs.writeFileSync(
      path.join(tmp, 'apps/web/src/components/BadCard.tsx'),
      'export async function load() { return fetch("/version.json"); }\n',
    );
    fs.writeFileSync(
      path.join(tmp, 'apps/admin/src/pages/BadPage.tsx'),
      'export function Page() { return <form onSubmit={() => {}} />; }\n',
    );

    fs.mkdirSync(path.join(tmp, '.agents/skills/bloat-skill'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), 'x'.repeat(5000));
    fs.writeFileSync(path.join(tmp, '.agents/skills/bloat-skill/SKILL.md'), '# bloat\n');

    const violations = collectInvariantViolations(tmp);
    const rules = new Set(violations.map((v) => v.rule));
    assert.equal(rules.has('banned-dependencies'), true);
    assert.equal(rules.has('frontend-http-facade'), true);
    assert.equal(rules.has('ux-css-tombstones'), true);
    assert.equal(rules.has('agent-text-budget'), true);
    assert.equal(rules.has('no-shared-root-barrel'), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('no-shared-root-barrel allows subpath imports and rejects root @walker/shared imports', () => {
  const sharedPkg = '@walker/' + 'shared';
  const positiveTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-invariants-subpath-ok-'));
  try {
    fs.mkdirSync(path.join(positiveTmp, 'apps/web/src'), { recursive: true });
    fs.mkdirSync(path.join(positiveTmp, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(positiveTmp, 'package.json'), '{}');
    fs.writeFileSync(
      path.join(positiveTmp, 'apps/web/src/good.ts'),
      `import { resolveLocale } from '${sharedPkg}/i18n';\nexport { resolveLocale };\n`,
    );
    fs.writeFileSync(
      path.join(positiveTmp, 'scripts/good.ts'),
      `import type { GraphPayload } from '${sharedPkg}/graph';\nexport type { GraphPayload };\n`,
    );

    const violations = collectInvariantViolations(positiveTmp).filter(
      (v) => v.rule === 'no-shared-root-barrel',
    );
    assert.deepEqual(violations, []);
  } finally {
    fs.rmSync(positiveTmp, { recursive: true, force: true });
  }

  const negativeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-invariants-root-bad-'));
  try {
    fs.mkdirSync(path.join(negativeTmp, 'apps/api/src'), { recursive: true });
    fs.mkdirSync(path.join(negativeTmp, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(negativeTmp, 'packages/shared/src'), { recursive: true });
    fs.writeFileSync(path.join(negativeTmp, 'package.json'), '{}');
    fs.writeFileSync(path.join(negativeTmp, 'packages/shared/src/index.ts'), 'export {};\n');
    fs.writeFileSync(
      path.join(negativeTmp, 'apps/api/src/bad.ts'),
      `import { isRecord } from '${sharedPkg}';\nexport { isRecord };\n`,
    );
    fs.writeFileSync(
      path.join(negativeTmp, 'scripts/bad.ts'),
      `const m = await import('${sharedPkg}');\nexport default m;\n`,
    );

    const violations = collectInvariantViolations(negativeTmp).filter(
      (v) => v.rule === 'no-shared-root-barrel',
    );
    const files = new Set(violations.map((v) => v.file));
    assert.equal(files.has('packages/shared/src/index.ts'), true);
    assert.equal(files.has('apps/api/src/bad.ts'), true);
    assert.equal(files.has('scripts/bad.ts'), true);
  } finally {
    fs.rmSync(negativeTmp, { recursive: true, force: true });
  }
});
