import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as M from '../src/model.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const labelsJson = JSON.parse(readFileSync(here('../labels.json'), 'utf8'));

test('labels.json copy matches the engine copy', () => {
  const engine = here('../../engine/labels.json');
  if (!existsSync(engine)) return; // dashboard deployed on its own
  assert.deepEqual(labelsJson, JSON.parse(readFileSync(engine, 'utf8')));
});

test('groupBoard has one column per stage, in labels.json order', () => {
  const board = M.groupBoard([], labelsJson);
  assert.deepEqual(board.columns.map((c) => c.stage), Object.keys(labelsJson.stage.values));
  assert.equal(board.total, 0);
});

test('groupBoard puts snapshot items in their stage column, newest first, and skips items with no type or stage', () => {
  const items = [
    { number: 1, title: 'a', type: 'feature', stage: 'spec-review', app: 'shop', tier: 1 },
    { number: 2, title: 'b', type: 'bug', stage: 'spec-review', app: 'api', needs_human: true },
    { number: 4, title: 'plain issue', type: '', stage: '' },
    { number: 5, title: 'no stage yet', type: 'chore', stage: '' },
    { number: 6, title: 'done', type: 'feature', stage: 'released', state: 'closed', proof: { text: 'proof 3/3', kind: 'done' } },
  ];
  const board = M.groupBoard(items, labelsJson);
  const col = (s) => board.columns.find((c) => c.stage === s);
  assert.deepEqual(col('spec-review').items.map((i) => i.number), [2, 1]);
  assert.equal(col('spec-review').count, 2);
  assert.equal(col('spec-review').gate, true);
  assert.equal(col('spec-review').items[0].needsHuman, true);
  assert.equal(col('spec-review').items[1].tier, 1);
  assert.deepEqual(col('intake').items.map((i) => i.number), [5]);
  assert.deepEqual(col('released').items.map((i) => i.number), [6]);
  assert.deepEqual(col('released').items[0].proof, { text: 'proof 3/3', kind: 'done' });
  assert.equal(board.total, 4);
  assert.deepEqual(board.apps, ['api', 'shop']);
  assert.deepEqual(board.types, ['bug', 'chore', 'feature']);
});

test('groupBoard filters by app and type but still lists every app and type', () => {
  const items = [
    { number: 1, title: 'a', type: 'feature', stage: 'building', app: 'shop' },
    { number: 2, title: 'b', type: 'bug', stage: 'fixing', app: 'api' },
  ];
  const byApp = M.groupBoard(items, labelsJson, { app: 'shop' });
  assert.equal(byApp.total, 1);
  assert.deepEqual(byApp.apps, ['api', 'shop']);
  const byType = M.groupBoard(items, labelsJson, { type: 'bug' });
  assert.deepEqual(byType.columns.find((c) => c.stage === 'fixing').items.map((i) => i.number), [2]);
  assert.equal(M.groupBoard(items, labelsJson, { app: 'shop', type: 'bug' }).total, 0);
});

test('stageTimeline marks done, current and todo; fix types skip building', () => {
  const feature = M.stageTimeline('code-review', 'feature', labelsJson);
  const state = (t, s) => t.find((x) => x.stage === s).state;
  assert.equal(state(feature, 'spec-review'), 'done');
  assert.equal(state(feature, 'code-review'), 'current');
  assert.equal(state(feature, 'released'), 'todo');
  assert.ok(!feature.some((t) => t.stage === 'fixing' || t.stage === 'rejected'));
  const bug = M.stageTimeline('verifying', 'bug', labelsJson);
  assert.ok(bug.some((t) => t.stage === 'fixing'));
  assert.ok(!bug.some((t) => t.stage === 'building'));
  assert.ok(M.stageTimeline('rejected', 'feature', labelsJson).some((t) => t.stage === 'rejected' && t.state === 'current'));
});

test('parseRoute', () => {
  assert.deepEqual(M.parseRoute(''), { view: 'board' });
  assert.deepEqual(M.parseRoute('#/'), { view: 'board' });
  assert.deepEqual(M.parseRoute('#/item/12'), { view: 'item', number: 12 });
  assert.deepEqual(M.parseRoute('#/item/12/'), { view: 'item', number: 12 });
  assert.deepEqual(M.parseRoute('#/item/12/spec'), { view: 'spec', number: 12 });
  assert.deepEqual(M.parseRoute('#/item/abc'), { view: 'notfound' });
  assert.deepEqual(M.parseRoute('#/item/0'), { view: 'notfound' });
  assert.deepEqual(M.parseRoute('#/nope'), { view: 'notfound' });
});

test('parseRoute knows the new screens', () => {
  assert.deepEqual(M.parseRoute('#/new'), { view: 'new' });
  assert.deepEqual(M.parseRoute('#/runs/'), { view: 'runs' });
  assert.deepEqual(M.parseRoute('#/activity'), { view: 'activity' });
  assert.deepEqual(M.parseRoute('#/item/5'), { view: 'item', number: 5 });
  assert.deepEqual(M.parseRoute('#/newer'), { view: 'notfound' });
});

test('request forms match the template issue forms (labels, order, required)', () => {
  for (const [type, file] of [['feature', 'feature.yml'], ['bug', 'bug.yml']]) {
    const path = here(`../../template/.github/ISSUE_TEMPLATE/${file}`);
    if (!existsSync(path)) continue; // dashboard deployed on its own
    const yml = readFileSync(path, 'utf8');
    const labels = [...yml.matchAll(/^\s+label: (.+)$/gm)].map((m) => m[1].trim());
    assert.deepEqual(M.REQUEST_FORMS[type].fields.map((f) => f.label), labels, type);
    const ids = [...yml.matchAll(/^\s+- type: \w+\n\s+id: (\w+)/gm)].map((m) => m[1]);
    assert.deepEqual(M.REQUEST_FORMS[type].fields.map((f) => f.id), ids, type);
    const required = yml.split(/\n  - type: /).slice(1).map((b) => /required: true/.test(b));
    assert.deepEqual(M.REQUEST_FORMS[type].fields.map((f) => f.required), required, type);
    const issueLabels = /^labels: \[(.+)\]$/m.exec(yml)[1].split(',').map((x) => x.trim().replace(/"/g, ''));
    assert.deepEqual(M.REQUEST_FORMS[type].labels, issueLabels, type);
  }
});

test('validateRequest lists missing required fields', () => {
  assert.deepEqual(M.validateRequest('nope', {}), ['Choose feature or bug.']);
  const p = M.validateRequest('feature', { title: ' ', app: 'shop' });
  assert.ok(p.includes('Title is required.'));
  assert.ok(p.some((x) => x.startsWith('What problem')));
  assert.ok(!p.some((x) => x.startsWith('App')));
  assert.deepEqual(M.validateRequest('bug', { title: 't', app: 'a', what_happened: 'x', steps: 'y' }), []);
});

test('filterFindings and countBySeverity', () => {
  const f = (o) => ({ tool: 'semgrep', severity: 'low', status: 'open', repo: 'acme/shop', app: '', ...o });
  const list = [
    f({ severity: 'high' }),
    f({ severity: 'high', repo: 'acme/api', tool: 'osv-scanner' }),
    f({ severity: 'low', status: 'fixed' }),
    f({ severity: 'medium', app: 'billing', repo: 'acme/billing' }),
  ];
  assert.equal(M.filterFindings(list).length, 3, 'defaults to open');
  assert.equal(M.filterFindings(list, { status: '' }).length, 4);
  assert.equal(M.filterFindings(list, { severity: 'high' }).length, 2);
  assert.equal(M.filterFindings(list, { tool: 'osv-scanner' }).length, 1);
  assert.equal(M.filterFindings(list, { repo: 'acme/api' }).length, 1);
  assert.equal(M.filterFindings(list, { app: 'shop', status: '' }).length, 2, 'app matches repo name');
  assert.equal(M.filterFindings(list, { app: 'billing' }).length, 1, 'app matches app field');
  assert.deepEqual(M.countBySeverity(list), { critical: 0, high: 2, medium: 1, low: 0 });
  assert.deepEqual(M.distinct(list, 'tool'), ['osv-scanner', 'semgrep']);
});

test('routes: security (with app) and qa; holdoutUrl', () => {
  assert.deepEqual(M.parseRoute('#/security'), { view: 'security', app: '' });
  assert.deepEqual(M.parseRoute('#/security?app=shop'), { view: 'security', app: 'shop' });
  assert.deepEqual(M.parseRoute('#/qa'), { view: 'qa' });
  assert.equal(M.holdoutUrl('acme/holdout'), 'https://github.com/acme/holdout');
  assert.equal(M.holdoutUrl('javascript:alert(1)'), '');
  assert.equal(M.holdoutUrl(undefined), '');
});

test('readyByApp groups open ready-to-release items by app and reports items without an app', () => {
  const items = [
    { number: 3, title: 'c', stage: 'ready-to-release', app: 'shop', state: 'open' },
    { number: 1, title: 'a', stage: 'ready-to-release', app: 'shop', state: 'open' },
    { number: 2, title: 'b', stage: 'ready-to-release', app: '', state: 'open' },
    { number: 4, title: 'closed', stage: 'ready-to-release', app: 'shop', state: 'closed' },
    { number: 5, title: 'other', stage: 'building', app: 'shop', state: 'open' },
  ];
  const r = M.readyByApp(items);
  assert.deepEqual(r.groups, [{ app: 'shop', items: [{ number: 1, title: 'a' }, { number: 3, title: 'c' }] }]);
  assert.deepEqual(r.unassigned, [{ number: 2, title: 'b' }]);
});

test('parseReport shows any metric as a tile, from an object or from text', () => {
  const report = { week: '2026-W49', metrics: { hours_saved: { value: 4.256, numerator: 4, denominator: 1 }, cost_per_change: { value: null, note: 'no prices' } }, extra: 1 };
  for (const input of [report, JSON.stringify(report)]) {
    const r = M.parseReport(input);
    assert.equal(r.week, '2026-W49');
    assert.deepEqual(r.tiles.map((t) => [t.key, t.value, t.computable]), [['hours_saved', '4.26', true], ['cost_per_change', '—', false]]);
    assert.equal(r.tiles[0].title, '4 / 1');
    assert.equal(r.tiles[1].note, 'no prices');
  }
  assert.ok(M.parseReport('{').error);
  assert.ok(M.parseReport({}).error);
});

test('filterActivity and toJsonLines', () => {
  const ev = [{ ts: '2026-12-03T10:00:00Z', n: 3 }, { ts: '2026-12-02T10:00:00Z', n: 2 }, { n: 0 }];
  assert.equal(M.filterActivity(ev, {}).length, 3);
  assert.deepEqual(M.filterActivity(ev, { from: '2026-12-03' }).map((e) => e.n), [3]);
  assert.deepEqual(M.filterActivity(ev, { to: '2026-12-02' }).map((e) => e.n), [2]);
  assert.equal(M.toJsonLines([]), '');
  assert.deepEqual(M.toJsonLines(ev.slice(0, 2)).trim().split('\n').map((l) => JSON.parse(l).n), [2, 3]);
});

test('retryTarget is the same table as the engine command grammar', async () => {
  const { createRequire } = await import('node:module');
  const grammar = createRequire(import.meta.url)('../../engine/actions/command/grammar.js');
  for (const type of ['feature', 'chore', 'bug', 'vuln', 'pentest']) {
    for (const stage of Object.keys(labelsJson.stage.values)) {
      assert.equal(M.retryTarget(stage, type), grammar.retryTarget(stage, type), `${type} at ${stage}`);
    }
  }
});

test('hasSpecStage: bugs, vulnerabilities and pen test findings are fixed, not specified', () => {
  assert.deepEqual(['feature', 'chore', 'bug', 'vuln', 'pentest'].map(M.hasSpecStage), [true, true, false, false, false]);
});

test('runItemNumber and filterRuns', () => {
  assert.equal(M.runItemNumber('Spec for #12'), 12);
  assert.equal(M.runItemNumber('no number'), null);
  assert.equal(M.runItemNumber('build &#39; x'), null);
  const rows = [{ workflow: 'factory-spec', outcome: 'success' }, { workflow: 'factory-build', outcome: 'skipped' }];
  assert.equal(M.filterRuns(rows).length, 1);
  assert.equal(M.filterRuns(rows, { showSkipped: true }).length, 2);
  assert.equal(M.filterRuns(rows, { workflow: 'factory-build', showSkipped: true }).length, 1);
});
