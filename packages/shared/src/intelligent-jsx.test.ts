import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { parseIntakeStreamEvent } from './api-contract.js';
import {
  collectCitationsFromJsxProgram,
  compileIntelligentJsx,
  createIntelligentUiStreamCompiler,
  evaluateJsxScope,
  flattenDecorativeJsxToMarkdown,
  isDecorativeProseJsxProgram,
  isValidIntelligentJsxProgram,
} from './entry-assistant.js';

const CITABLE = new Map<string, string>([
  ['dora-gear', '我的生产力装备：选装备三步法与实测清单'],
  ['used-macbook-guide', '二手 MacBook 选购指南'],
]);

const CALC_JSX = [
  'const [budget, setBudget] = useState(3000)',
  'const [withMac, setWithMac] = useState(true)',
  'const [withScreen, setWithScreen] = useState(true)',
  'const total = (withMac ? 2800 : 0) + (withScreen ? 280 : 0)',
  'const remain = budget - total',
  '<Stack gap="md">',
  '  <Row>',
  '    <Metric label="已选合计" value={`¥${fmt(total)}`} tone={remain < 0 ? "warn" : "ok"} />',
  '    <Metric label="预算余量" value={remain >= 0 ? `还剩 ¥${fmt(remain)}` : `超出 ¥${fmt(abs(remain))}`} />',
  '  </Row>',
  '  <Progress value={total} max={budget} label="预算占比" tone={remain < 0 ? "warn" : "ok"} />',
  '  <Slider label="调整预算" min={2000} max={5000} step={100} value={budget} onChange={setBudget} />',
  '  <Checkbox label="二手 M1 Pro (¥2800)" checked={withMac} onChange={setWithMac} />',
  '  <Checkbox label="京东 18W 便携屏 (¥280)" checked={withScreen} onChange={setWithScreen} />',
  '  <Row>',
  '    <Button label="只要主机" onClick={() => { setBudget(3000); setWithMac(true); setWithScreen(false); }} />',
  '    <Button label="看验机文章" onClick={() => openPost("used-macbook-guide")} />',
  '  </Row>',
  '  <Cite slug="dora-gear" note="实测清单" />',
  '</Stack>',
].join('\n');

describe('compileIntelligentJsx', () => {
  it('compiles useState, derived expressions, interactive widgets, and evaluates bounded AST', () => {
    const res = compileIntelligentJsx(CALC_JSX, { citableTitles: CITABLE });
    assert.ok(res);
    assert.equal(res.partial, false);
    assert.equal(res.program.states.length, 3);
    assert.equal(res.program.derived.length, 2);
    assert.equal(isValidIntelligentJsxProgram(res.program), true);
    assert.equal(isDecorativeProseJsxProgram(res.program), false);

    const initialScope = evaluateJsxScope(res.program, {});
    assert.equal(initialScope.total, 3080);
    assert.equal(initialScope.remain, -80);

    const editedScope = evaluateJsxScope(res.program, { budget: 3500, withScreen: false });
    assert.equal(editedScope.total, 2800);
    assert.equal(editedScope.remain, 700);

    assert.deepEqual(collectCitationsFromJsxProgram(res.program), [
      { slug: 'used-macbook-guide', title: '二手 MacBook 选购指南' },
      { slug: 'dora-gear', title: '我的生产力装备：选装备三步法与实测清单' },
    ]);
  });

  it('auto-closes incomplete tags mid-stream while dropping unfinished tail cleanly', () => {
    const partial = [
      'const [sel, setSel] = useState("a")',
      '<Stack gap="md">',
      '  <Flow layout="layers" title="分层">',
      '    <Node id="a" label="底座" active={sel === "a"} onClick={() => setSel("a")} />',
      '    <Node id="b" label="未写完',
    ].join('\n');
    const strict = compileIntelligentJsx(partial, { citableTitles: CITABLE, allowPartial: false });
    assert.equal(strict, null);

    const repaired = compileIntelligentJsx(partial, { citableTitles: CITABLE, allowPartial: true });
    assert.ok(repaired);
    assert.equal(repaired.partial, true);
    assert.equal(isValidIntelligentJsxProgram(repaired.program), true);
  });

  it('enforces security redlines: rejects globals, member access, spreads, cycles, dynamic URLs, and unverified slugs', () => {
    const badCases = [
      'const x = window.location\n<Text>{x}</Text>',
      'const x = document.cookie\n<Text>{x}</Text>',
      'const [a, setA] = useState(1)\nconst b = a.toString()\n<Text>{b}</Text>',
      'const [a, setA] = useState(1)\nconst b = a[0]\n<Text>{b}</Text>',
      'const a = b + 1\nconst b = 2\n<Text>{a}</Text>',
      'const [u, setU] = useState("https://evil.com")\n<Button label="go" onClick={() => openUrl(u)} />',
      'import fs from "node:fs"\n<Text>no</Text>',
      '<Stack><Button label="x" onClick={() => eval("1")} /></Stack>',
      '<Stack><Button label="x" onClick={() => openUrl("javascript:alert(1)")} /></Stack>',
    ];
    for (const src of badCases) {
      assert.equal(compileIntelligentJsx(src, { citableTitles: CITABLE }), null, `Should reject: ${src}`);
    }

    const stripped = compileIntelligentJsx(
      '<Stack><Cite slug="secret-draft" /><Button label="ok" onClick={() => openPost("dora-gear")} /></Stack>',
      { citableTitles: CITABLE },
    );
    assert.ok(stripped);
    assert.deepEqual(stripped.citations, [{ slug: 'dora-gear', title: '我的生产力装备：选装备三步法与实测清单' }]);
  });
});

describe('Intelligent UI stream compiler (walker-jsx v2)', () => {
  it('assigns unique server IDs even when v1 JSON blocks share duplicate model IDs', () => {
    const seenIds: string[] = [];
    const compiler = createIntelligentUiStreamCompiler({
      citableTitles: CITABLE,
      onUiBlock: (b) => seenIds.push(b.id),
    });
    const full = [
      '```walker-ui\n{"id":"dup","root":{"type":"stat","label":"A","value":"1"}}\n```\n',
      '```walker-ui\n{"id":"dup","root":{"type":"stat","label":"B","value":"2"}}\n```\n',
    ].join('');
    compiler.push(full);
    const res = compiler.finish();
    assert.deepEqual(seenIds, ['iui-1', 'iui-2']);
    assert.deepEqual(res.uiBlocks.map((b) => b.id), ['iui-1', 'iui-2']);
  });

  it('emits incremental streaming revisions with stable id and stays invariant across chunk splits', () => {
    const full = `结论如下：\n\`\`\`walker-jsx\n${CALC_JSX}\n\`\`\`\n收尾。`;
    const runWithChunkSize = (size: number) => {
      const emitted: Array<{ id: string; version: number; revision?: number; streaming?: boolean }> = [];
      const compiler = createIntelligentUiStreamCompiler({
        citableTitles: CITABLE,
        onUiBlock: (b) =>
          emitted.push({
            id: b.id,
            version: b.version,
            ...(b.version === 2 ? { revision: b.revision, streaming: b.streaming } : {}),
          }),
      });
      for (let i = 0; i < full.length; i += size) {
        compiler.push(full.slice(i, i + size));
      }
      const res = compiler.finish();
      return { emitted, res };
    };

    const by1 = runWithChunkSize(1);
    const by7 = runWithChunkSize(7);
    const by37 = runWithChunkSize(37);

    assert.equal(by1.emitted.length >= 2, true);
    assert.equal(by1.emitted.every((e) => e.id === 'iui-1' && e.version === 2), true);
    assert.equal(by1.emitted[0]?.streaming, true);
    assert.equal(by1.emitted[by1.emitted.length - 1]?.streaming, false);

    // 单调递增 revision
    const revs = by1.emitted.map((e) => e.revision ?? 0);
    for (let i = 1; i < revs.length; i += 1) {
      assert.equal(revs[i]! > revs[i - 1]!, true);
    }

    assert.equal(by1.res.markdownText, '结论如下：\n\n收尾。');
    assert.equal(by7.res.markdownText, by1.res.markdownText);
    assert.equal(by37.res.markdownText, by1.res.markdownText);
    assert.equal(by1.res.uiBlocks.length, 1);
    assert.equal(by7.res.uiBlocks.length, 1);
    assert.equal(by37.res.uiBlocks.length, 1);
    assert.deepEqual(by7.res.citations, by1.res.citations);
  });

  it('retracts preview and flattens decorative prose JSX boxes to clean Markdown', () => {
    const retracted: string[] = [];
    const compiler = createIntelligentUiStreamCompiler({
      citableTitles: CITABLE,
      onUiRetract: (id) => retracted.push(id),
    });
    const decorative = [
      '<Stack>',
      '  <Box title="建议一"><Text>这是一段普通说明文字，去掉框后信息完全一样。</Text></Box>',
      '  <Box title="建议二"><Text>另一段普通文字，没有滑块也没有图示。</Text><Cite slug="dora-gear" /></Box>',
      '</Stack>',
    ].join('\n');
    for (let i = 0; i < decorative.length; i += 15) {
      compiler.push((i === 0 ? '```walker-jsx\n' : '') + decorative.slice(i, i + 15));
    }
    compiler.push('\n```\n');
    const res = compiler.finish();
    assert.equal(res.uiBlocks.length, 0);
    assert.equal(res.markdownText.includes('建议一'), true);
    assert.equal(res.markdownText.includes('建议二'), true);
    assert.equal(res.markdownText.includes('dora-gear'), false);
    assert.deepEqual(res.citations, [{ slug: 'dora-gear', title: '我的生产力装备：选装备三步法与实测清单' }]);
    assert.equal(retracted.length <= 1, true);
  });

  it('validates v2 ui and ui-retract SSE events recursively', () => {
    const compiled = compileIntelligentJsx(CALC_JSX, { citableTitles: CITABLE })!;
    const okEv = parseIntakeStreamEvent({
      type: 'ui',
      id: 'iui-1',
      block: { id: 'iui-1', version: 2, revision: 1, streaming: false, program: compiled.program },
    });
    assert.equal(okEv?.type, 'ui');

    const badEv = parseIntakeStreamEvent({
      type: 'ui',
      id: 'iui-1',
      block: { id: 'iui-1', version: 2, revision: 1, program: { states: [], derived: [], root: { kind: 'evil' } } },
    });
    assert.equal(badEv, null);

    assert.deepEqual(parseIntakeStreamEvent({ type: 'ui-retract', id: 'iui-1' }), {
      type: 'ui-retract',
      id: 'iui-1',
    });
  });

  it('keeps compiler output and wire validator in parity for deep sums and rejects trailing roots', () => {
    const deepSum = Array.from({ length: 16 }, () => '1').join(' + ');
    const src = `const total = ${deepSum}\n<Stack><Metric label="合计" value={fmt(total)} /></Stack>`;
    const compiled = compileIntelligentJsx(src, { citableTitles: CITABLE, allowPartial: false });
    assert.ok(compiled);
    assert.equal(isValidIntelligentJsxProgram(compiled.program), true);
    assert.equal(evaluateJsxScope(compiled.program, {}).total, 16);

    const trailing = `<Stack><Text>第一个</Text></Stack>\n<Box><Text>第二个</Text></Box>`;
    assert.equal(compileIntelligentJsx(trailing, { citableTitles: CITABLE, allowPartial: false }), null);
  });

  it('retracts truncated JSX blocks at EOF instead of promoting partial previews to final', () => {
    const retracted: string[] = [];
    const emitted: Array<{ id: string; streaming?: boolean }> = [];
    const compiler = createIntelligentUiStreamCompiler({
      citableTitles: CITABLE,
      onUiBlock: (b) => emitted.push({ id: b.id, streaming: b.version === 2 ? b.streaming : false }),
      onUiRetract: (id) => retracted.push(id),
    });
    const truncated =
      '```walker-jsx\n' +
      '<Stack>\n' +
      '  <Box title="预览步骤">\n' +
      '    <Button label="查看细节" ask="继续展开" />\n' +
      '  </Box>\n' +
      '  <Metric label="未完成" value=';
    compiler.push(truncated);
    const res = compiler.finish();
    assert.equal(res.uiBlocks.length, 0);
    assert.equal(emitted.some((e) => e.streaming === false), false);
    if (emitted.length > 0) {
      assert.deepEqual(retracted, ['iui-1']);
    }
  });

  it('evaluates conditions, branches, and expressions during decorative markdown flattening', () => {
    const src = [
      'const cost = 4200',
      'const limit = 3000',
      '<Stack>',
      '  <Box title="预算结论">',
      '    {cost <= limit ? <Text>预算内</Text> : <Text>超出预算</Text>}',
      '    {cost <= limit && <Text>无需缩减</Text>}',
      '    <Text>当前总价 {fmt(cost)} 元</Text>',
      '  </Box>',
      '</Stack>',
    ].join('\n');
    const compiled = compileIntelligentJsx(src, { citableTitles: CITABLE, allowPartial: false });
    assert.ok(compiled);
    const md = flattenDecorativeJsxToMarkdown(compiled.program);
    assert.equal(md.includes('超出预算'), true);
    assert.equal(md.includes('预算内'), false);
    assert.equal(md.includes('无需缩减'), false);
    assert.equal(md.includes('4,200'), true);
  });

  it('emits incremental previews with 64-character chunks across newlines', () => {
    const previews: Array<{ id: string; revision: number }> = [];
    const compiler = createIntelligentUiStreamCompiler({
      citableTitles: CITABLE,
      onUiBlock: (b) => {
        if (b.version === 2 && b.streaming) previews.push({ id: b.id, revision: b.revision });
      },
    });
    const full = `\`\`\`walker-jsx\n${CALC_JSX}\n\`\`\`\n`;
    for (let i = 0; i < full.length; i += 64) {
      compiler.push(full.slice(i, i + 64));
    }
    const res = compiler.finish();
    assert.equal(res.uiBlocks.length, 1);
    assert.ok(previews.length >= 1, `expected >=1 streaming preview with 64-char chunks, got ${previews.length}`);
  });
});
