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
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
