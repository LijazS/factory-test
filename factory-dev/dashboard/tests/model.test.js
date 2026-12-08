import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as M from '../src/model.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const labelsJson = JSON.parse(readFileSync(here('../labels.json'), 'utf8'));

const bot = { type: 'Bot', login: 'github-actions[bot]' };
const person = { type: 'User', login: 'eve' };
const statusBody = (meta, extra = '') =>
  `<!-- factory:status -->\n| | |\n|---|---|\n| Stage | \`spec-review\` |\n\nSpec ready.${extra}\n\n<!-- factory:meta ${JSON.stringify(meta)} -->`;

test('labels.json copy matches the engine copy', () => {
  const engine = here('../../engine/labels.json');
  if (!existsSync(engine)) return; // dashboard deployed on its own
  assert.deepEqual(labelsJson, JSON.parse(readFileSync(engine, 'utf8')));
});

test('parseLabels reads type, stage, app and tier', () => {
  const p = M.parseLabels(['type:feature', 'stage:spec-review', 'app:shop', 'tier:2', 'unrelated']);
  assert.deepEqual(p, { type: 'feature', stage: 'spec-review', app: 'shop', tier: 2, needsHuman: false, blocked: false });
});

test('parseLabels accepts label objects and treats overlays as flags, not stages', () => {
  const p = M.parseLabels([{ name: 'type:bug' }, { name: 'stage:fixing' }, { name: 'stage:needs-human' }, { name: 'stage:blocked' }]);
  assert.equal(p.stage, 'fixing');
  assert.equal(p.needsHuman, true);
  assert.equal(p.blocked, true);
});

test('parseLabels with only an overlay has no stage; empty input is all null', () => {
  assert.equal(M.parseLabels(['stage:needs-human']).stage, null);
  assert.deepEqual(M.parseLabels(undefined), { type: null, stage: null, app: null, tier: null, needsHuman: false, blocked: false });
});

test('parseMeta reads the meta comment and survives bad input', () => {
  assert.deepEqual(M.parseMeta(statusBody({ spec_pr: 7 })), { spec_pr: 7 });
  assert.deepEqual(M.parseMeta('no meta here'), {});
  assert.deepEqual(M.parseMeta('<!-- factory:meta {not json} -->'), {});
  assert.deepEqual(M.parseMeta('<!-- factory:meta [1,2] -->'), {});
  assert.deepEqual(M.parseMeta(undefined), {});
});

test('parseMeta decodes the escaped --> that set-status writes', () => {
  const body = `<!-- factory:status -->\n<!-- factory:meta ${JSON.stringify({ note: 'a-->b' }).replace(/-->/g, '--\\u003e')} -->`;
  assert.deepEqual(M.parseMeta(body), { note: 'a-->b' });
});

test('parseStatusMeta ignores status comments from people', () => {
  const comments = [
    { user: person, body: statusBody({ spec_pr: 666 }) },
    { user: bot, body: statusBody({ spec_pr: 7 }) },
  ];
  const s = M.parseStatusMeta(comments);
  assert.deepEqual(s.meta, { spec_pr: 7 });
  assert.equal(M.parseStatusMeta([comments[0]]), null);
  assert.equal(M.parseStatusMeta([{ user: bot, body: 'just a bot comment' }]), null);
  assert.equal(M.parseStatusMeta([]), null);
});

test('stripStatusMarkup removes the marker and meta but keeps the message', () => {
  const text = M.stripStatusMarkup(statusBody({ spec_pr: 7 }));
  assert.ok(!text.includes('factory:'));
  assert.ok(text.includes('Spec ready.'));
});

test('prRefs normalises numbers, owner/repo#n strings and objects, and drops junk', () => {
  const refs = M.prRefs(
    { spec_pr: 3, code_prs: [12, 'acme/shop#5', { repo: 'acme/api', number: 9 }, 'bad ref', { repo: '../x', number: 1 }, 12], code_pr: 4 },
    'acme/factory',
  );
  assert.deepEqual(refs.spec, { repo: 'acme/factory', number: 3 });
  assert.deepEqual(refs.code, [
    { repo: 'acme/factory', number: 12 },
    { repo: 'acme/shop', number: 5 },
    { repo: 'acme/api', number: 9 },
    { repo: 'acme/factory', number: 4 },
  ]);
  assert.deepEqual(M.prRefs({}, 'a/b'), { spec: null, code: [] });
});

test('groupBoard has one column per stage, in labels.json order', () => {
  const board = M.groupBoard([], labelsJson);
  assert.deepEqual(board.columns.map((c) => c.stage), Object.keys(labelsJson.stage.values));
  assert.equal(board.total, 0);
});

test('groupBoard puts issues in their stage column, newest first, and skips PRs and non-factory issues', () => {
  const issues = [
    { number: 1, title: 'a', labels: ['type:feature', 'stage:spec-review', 'app:shop', 'tier:1'] },
    { number: 2, title: 'b', labels: ['type:bug', 'stage:spec-review', 'app:api', 'stage:needs-human'] },
    { number: 3, title: 'pr', labels: ['type:feature'], pull_request: {} },
    { number: 4, title: 'plain issue', labels: ['good first issue'] },
    { number: 5, title: 'no stage yet', labels: ['type:chore'] },
    { number: 6, title: 'done', labels: ['type:feature', 'stage:released'], state: 'closed' },
  ];
  const board = M.groupBoard(issues, labelsJson);
  const col = (s) => board.columns.find((c) => c.stage === s);
  assert.deepEqual(col('spec-review').items.map((i) => i.number), [2, 1]);
  assert.equal(col('spec-review').count, 2);
  assert.equal(col('spec-review').gate, true);
  assert.equal(col('spec-review').items[0].needsHuman, true);
  assert.deepEqual(col('intake').items.map((i) => i.number), [5]);
  assert.deepEqual(col('released').items.map((i) => i.number), [6]);
  assert.equal(board.total, 4);
  assert.deepEqual(board.apps, ['api', 'shop']);
  assert.deepEqual(board.types, ['bug', 'chore', 'feature']);
});

test('groupBoard filters by app and type but still lists every app and type', () => {
  const issues = [
    { number: 1, title: 'a', labels: ['type:feature', 'stage:building', 'app:shop'] },
    { number: 2, title: 'b', labels: ['type:bug', 'stage:fixing', 'app:api'] },
  ];
  const byApp = M.groupBoard(issues, labelsJson, { app: 'shop' });
  assert.equal(byApp.total, 1);
  assert.deepEqual(byApp.apps, ['api', 'shop']);
  const byType = M.groupBoard(issues, labelsJson, { type: 'bug' });
  assert.deepEqual(byType.columns.find((c) => c.stage === 'fixing').items.map((i) => i.number), [2]);
  assert.equal(M.groupBoard(issues, labelsJson, { app: 'shop', type: 'bug' }).total, 0);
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

test('summarizeChecks', () => {
  const run = (status, conclusion) => ({ status, conclusion });
  assert.equal(M.summarizeChecks(null), 'unknown');
  assert.equal(M.summarizeChecks([]), 'none');
  assert.equal(M.summarizeChecks([run('completed', 'success'), run('completed', 'skipped')]), 'passing');
  assert.equal(M.summarizeChecks([run('completed', 'success'), run('in_progress', null)]), 'pending');
  assert.equal(M.summarizeChecks([run('completed', 'failure'), run('in_progress', null)]), 'failing');
  assert.equal(M.summarizeChecks([run('completed', 'timed_out')]), 'failing');
});

test('summarizePr covers open, draft, merged, closed', () => {
  const base = { number: 7, title: 'Spec: x', html_url: 'https://github.com/a/b/pull/7' };
  const ok = [{ status: 'completed', conclusion: 'success' }];
  assert.equal(M.summarizePr({ ...base, state: 'open', draft: false }, ok).state, 'open');
  assert.equal(M.summarizePr({ ...base, state: 'open', draft: true }, ok).state, 'draft');
  assert.equal(M.summarizePr({ ...base, state: 'closed', merged: true }, ok).state, 'merged');
  assert.equal(M.summarizePr({ ...base, state: 'closed', merged_at: '2026-01-01T00:00:00Z' }, ok).state, 'merged');
  assert.equal(M.summarizePr({ ...base, state: 'closed', merged: false }, ok).state, 'closed');
  const s = M.summarizePr({ ...base, state: 'open' }, ok);
  assert.deepEqual([s.stateLabel, s.checks, s.checksLabel, s.url], ['Open', 'passing', 'Checks passing', base.html_url]);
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

test('specDirFrom prefers meta and validates the folder name', () => {
  assert.equal(M.specDirFrom('specs/0042-coupons', []), 'specs/0042-coupons');
  assert.equal(M.specDirFrom('../etc', []), null);
  assert.equal(M.specDirFrom(undefined, ['README.md', 'specs/0042-coupons/slices.json', 'specs/0042-coupons/spec.md']), 'specs/0042-coupons');
  assert.equal(M.specDirFrom(undefined, ['specs/0042-coupons/slices.json']), null);
});

test('parseSlices', () => {
  const ok = M.parseSlices(JSON.stringify([{ id: 1, repo: 'a/b', title: 'T', acceptance: [1, 2], depends_on: [] }]));
  assert.deepEqual(ok.rows, [{ id: '1', repo: 'a/b', title: 'T', acceptance: ['1', '2'], dependsOn: [] }]);
  assert.ok(M.parseSlices('nope').error);
  assert.ok(M.parseSlices('{}').error);
});

test('prRefs reads prs written by the engine', () => {
  const r = M.prRefs({ prs: [12] }, 'o/r');
  assert.deepStrictEqual(r.code.map((x) => x.number), [12]);
});

// ---------- Phase 3 ----------

test('prRefs: engine-written prs with owner/repo#n strings and bare numbers, spec_pr as string', () => {
  const r = M.prRefs({ spec_pr: 'acme/specs#4', prs: ['acme/shop#7', 'acme/api#8', 9, '#10', 'acme/shop#7'] }, 'acme/factory');
  assert.deepEqual(r.spec, { repo: 'acme/specs', number: 4 });
  assert.deepEqual(r.code, [
    { repo: 'acme/shop', number: 7 },
    { repo: 'acme/api', number: 8 },
    { repo: 'acme/factory', number: 9 },
    { repo: 'acme/factory', number: 10 },
  ]);
  assert.deepEqual(M.prRefs({ prs: ['a/b/c#1', 'acme/shop#0', 'acme/shop#x', '../b#2', 'acme/shop 5'] }, 'acme/factory').code, []);
  assert.equal(M.refKey({ repo: 'acme/shop', number: 7 }), 'acme/shop#7');
});

test('parseRoute knows the new screens', () => {
  assert.deepEqual(M.parseRoute('#/new'), { view: 'new' });
  assert.deepEqual(M.parseRoute('#/runs/'), { view: 'runs' });
  assert.deepEqual(M.parseRoute('#/activity'), { view: 'activity' });
  assert.deepEqual(M.parseRoute('#/item/5'), { view: 'item', number: 5 });
  assert.deepEqual(M.parseRoute('#/newer'), { view: 'notfound' });
});

test('revise and spec commands', () => {
  assert.equal(M.SPEC_COMMAND, '/factory spec');
  assert.equal(M.reviseCommand('  use a queue instead  '), '/factory revise use a queue instead');
  assert.equal(M.reviseCommand('   '), '');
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

test('buildIssue writes ### sections that the intake bundle can read back, and the type labels', () => {
  const issue = M.buildIssue('feature', { title: ' Add export ', app: 'shop', problem: 'Ops need CSV', acceptance: 'A button\nA file', priority: 'high' });
  assert.equal(issue.title, 'Add export');
  assert.deepEqual(issue.labels, ['type:feature', 'stage:intake']);
  assert.ok(issue.body.startsWith('### App\n\nshop\n\n### What problem are we solving, and for whom?\n\nOps need CSV'));
  assert.ok(issue.body.includes('### Out of scope (optional)\n\n_No response_'));
  assert.ok(issue.body.endsWith('### Priority\n\nhigh'));
  const bug = M.buildIssue('bug', { title: 'Crash', app: 'a', what_happened: 'boom', steps: '1. click' });
  assert.deepEqual(bug.labels, ['type:bug', 'stage:intake']);
  assert.ok(bug.body.includes('### Steps to reproduce\n\n1. click'));
});

test('isFactoryRun and summarizeRun', () => {
  assert.equal(M.isFactoryRun({ path: '.github/workflows/factory-spec.yml' }), true);
  assert.equal(M.isFactoryRun({ path: '.github/workflows/factory-build.yml@refs/heads/main' }), true);
  assert.equal(M.isFactoryRun({ path: '.github/workflows/ci.yml' }), false);
  assert.equal(M.isFactoryRun({ path: '.github/workflows/not-factory-spec.yml' }), false);
  assert.equal(M.isFactoryRun({}), false);
  assert.equal(M.isFactoryRun(null), false);
  const base = { id: 1, path: '.github/workflows/factory-spec.yml', display_title: '/factory spec', head_branch: 'main', event: 'issue_comment', actor: { login: 'eve' }, html_url: 'https://github.com/o/f/actions/runs/1', created_at: '2026-12-01T10:00:00Z' };
  assert.deepEqual(M.summarizeRun({ ...base, status: 'completed', conclusion: 'success' }), {
    id: 1, workflow: 'factory-spec', title: '/factory spec', outcome: 'success', kind: 'done', branch: 'main', event: 'issue_comment', actor: 'eve', url: base.html_url, createdAt: base.created_at,
  });
  assert.equal(M.summarizeRun({ ...base, status: 'completed', conclusion: 'timed_out' }).kind, 'bad');
  assert.equal(M.summarizeRun({ ...base, status: 'completed', conclusion: 'timed_out' }).outcome, 'timed out');
  assert.equal(M.summarizeRun({ ...base, status: 'completed', conclusion: 'cancelled' }).kind, 'plain');
  assert.deepEqual([M.summarizeRun({ ...base, status: 'in_progress' }).outcome, M.summarizeRun({ ...base, status: 'in_progress' }).kind], ['running', 'run']);
  assert.equal(M.summarizeRun({ ...base, status: 'queued' }).outcome, 'queued');
  assert.equal(M.summarizeRun({ id: 2, path: '.github/workflows/factory-fix.yml@refs/heads/x', status: 'queued' }).workflow, 'factory-fix');
});

test('activityMonths: this month and last, across a year boundary', () => {
  assert.deepEqual(M.activityMonths(new Date('2026-12-07T10:00:00Z')), ['2026-12', '2026-11']);
  assert.deepEqual(M.activityMonths(new Date('2027-01-02T00:00:00Z')), ['2027-01', '2026-12']);
});

test('parseActivity: newest first, bad lines skipped and counted', () => {
  const text = [
    '{"ts":"2026-12-01T10:00:00Z","issue":4,"event":"stage","stage_to":"spec-review"}',
    '',
    'not json',
    '[1,2]',
    '{"ts":"2026-12-02T09:00:00Z","issue":4,"event":"merged"}',
  ].join('\n');
  const { events, skipped } = M.parseActivity(text);
  assert.deepEqual(events.map((e) => e.event), ['merged', 'stage']);
  assert.equal(skipped, 2);
  assert.deepEqual(M.parseActivity(''), { events: [], skipped: 0 });
  assert.deepEqual(M.parseActivity(null), { events: [], skipped: 0 });
});

// ---------- security findings and verify check ----------

const finding = (o) => ({ tool: 'semgrep', severity: 'high', title: 't', repo: 'acme/shop', status: 'open', ...o });
const indexJson = (list) => JSON.stringify({ version: 1, findings: Object.fromEntries(list.map((f, i) => [`fp${i}`, f])) });

test('parseFindings: normalises, sorts by severity, rejects bad input', () => {
  const r = M.parseFindings(indexJson([
    finding({ severity: 'low', title: 'b' }),
    finding({ severity: 'critical', title: 'a', package: 'lodash', installed_version: '1', fixed_version: '2', issue: 7 }),
    finding({ severity: 'weird', status: 'fixed' }),
  ]));
  assert.deepEqual(r.findings.map((f) => f.severity), ['critical', 'low', 'low']);
  assert.equal(r.findings[0].fixedVersion, '2');
  assert.equal(r.findings[0].issue, 7);
  assert.equal(r.findings[0].fingerprint, 'fp1');
  assert.match(M.parseFindings('nope').error, /not valid JSON/);
  assert.match(M.parseFindings('{"version":1}').error, /no findings/);
});

test('filterFindings and countBySeverity', () => {
  const list = M.parseFindings(indexJson([
    finding({ severity: 'high', repo: 'acme/shop' }),
    finding({ severity: 'high', repo: 'acme/api', tool: 'osv-scanner' }),
    finding({ severity: 'low', status: 'fixed' }),
    finding({ severity: 'medium', app: 'billing', repo: 'acme/billing' }),
  ])).findings;
  assert.equal(M.filterFindings(list).length, 3, 'defaults to open');
  assert.equal(M.filterFindings(list, { status: '' }).length, 4);
  assert.equal(M.filterFindings(list, { severity: 'high' }).length, 2);
  assert.equal(M.filterFindings(list, { tool: 'osv-scanner' }).length, 1);
  assert.equal(M.filterFindings(list, { repo: 'acme/api' }).length, 1);
  assert.equal(M.filterFindings(list, { app: 'shop' }).length, 1, 'app matches repo name');
  assert.equal(M.filterFindings(list, { app: 'billing' }).length, 1, 'app matches app field');
  assert.deepEqual(M.countBySeverity(list), { critical: 0, high: 2, medium: 1, low: 0 });
  assert.deepEqual(M.distinct(list, 'tool'), ['osv-scanner', 'semgrep']);
});

test('pickVerifyCheck takes the latest factory/verify run; verifyState words it', () => {
  const runs = [
    { name: 'ci', status: 'completed', conclusion: 'success', completed_at: '2026-12-03T00:00:00Z' },
    { name: 'factory/verify', status: 'completed', conclusion: 'failure', completed_at: '2026-12-01T00:00:00Z' },
    { name: 'factory/verify', status: 'completed', conclusion: 'success', completed_at: '2026-12-02T00:00:00Z', output: { title: 'All passed' }, html_url: 'https://github.com/x' },
  ];
  assert.equal(M.pickVerifyCheck(runs).conclusion, 'success');
  assert.equal(M.pickVerifyCheck([runs[0]]), null);
  assert.equal(M.pickVerifyCheck(null), null);
  assert.deepEqual(M.verifyState(null), { label: 'not run', kind: 'plain', title: '', url: '' });
  assert.equal(M.verifyState(runs[2]).title, 'All passed');
  assert.equal(M.verifyState(runs[2]).kind, 'done');
  assert.equal(M.verifyState(runs[1]).kind, 'bad');
  assert.equal(M.verifyState({ name: 'factory/verify', status: 'in_progress' }).label, 'running');
  assert.equal(M.verifyState({ status: 'completed', conclusion: 'neutral' }).kind, 'plain');
});

test('routes: security (with app) and qa; holdoutUrl', () => {
  assert.deepEqual(M.parseRoute('#/security'), { view: 'security', app: '' });
  assert.deepEqual(M.parseRoute('#/security?app=shop'), { view: 'security', app: 'shop' });
  assert.deepEqual(M.parseRoute('#/qa'), { view: 'qa' });
  assert.equal(M.holdoutUrl('acme/holdout'), 'https://github.com/acme/holdout');
  assert.equal(M.holdoutUrl('javascript:alert(1)'), '');
  assert.equal(M.holdoutUrl(undefined), '');
});

// ---------- proof (CONTRACTS section 22) ----------

const PROOF_BODY = [
  'Intro text',
  '<!-- factory:proof -->',
  '## Proof',
  '',
  '2 of 3 checks passed.',
  '',
  '- `repro_check`: **passed**. repro test fails without the fix and passes with it',
  '- Run: [workflow run](https://github.com/o/f/actions/runs/7)',
  '- <!-- proof:review -->Factory review: approve, 0 findings',
  '<!-- /factory:proof -->',
  '',
  'Part of #12',
].join('\n');

test('proofText returns the block without markers and hidden line keys, and nothing around it', () => {
  const text = M.proofText(PROOF_BODY);
  assert.ok(text.startsWith('## Proof') && text.endsWith('Factory review: approve, 0 findings'));
  assert.ok(!text.includes('<!--') && !text.includes('Intro text') && !text.includes('Part of #12'));
  assert.equal(M.proofText('no block'), '');
  assert.equal(M.proofText('<!-- factory:proof --> never closed'), '');
  assert.equal(M.proofText(null), '');
});

test('proofText output stays safe through the markdown renderer', async () => {
  const { renderMarkdown } = await import('../src/markdown.js');
  const html = renderMarkdown(M.proofText(PROOF_BODY.replace('Factory review', '<img src=x onerror=alert(1)> review')));
  assert.ok(!html.includes('<img'), html);
  assert.match(html, /<h2>Proof<\/h2>/);
  assert.match(html, /<strong>passed<\/strong>/);
  assert.match(html, /<a href="https:\/\/github\.com\/o\/f\/actions\/runs\/7"/);
});

test('proofChip reads meta.proof and ignores anything malformed', () => {
  const meta = (proof) => ({ proof });
  assert.deepEqual(M.proofChip(meta({ pr: 'o/r#1', checks_passed: 3, checks_total: 3 })), { text: 'proof 3/3', kind: 'done' });
  assert.deepEqual(M.proofChip(meta({ pr: 'o/r#1', checks_passed: 2, checks_total: 3 })), { text: 'proof 2/3', kind: 'bad' });
  assert.deepEqual(M.proofChip(meta({ checks_passed: 0, checks_total: 0 })), { text: 'proof 0/0', kind: 'plain' });
  for (const bad of [undefined, null, 'x', {}, { checks_passed: '3', checks_total: 3 }, { checks_passed: 4, checks_total: 3 }, { checks_passed: -1, checks_total: 3 }, { checks_passed: 1.5, checks_total: 3 }]) {
    assert.equal(M.proofChip(meta(bad)), null, JSON.stringify(bad));
  }
  assert.equal(M.proofChip(null), null);
  assert.equal(M.proofChip({}), null);
});

// ---------- fixes from the browser test ----------

test('mergeNotice names the check and draft state; failing checks are dangerous', () => {
  const ok = M.mergeNotice({ checks: 'passing', state: 'open' });
  assert.equal(ok.text, 'Checks: passing. Not a draft.');
  assert.equal(ok.danger, false);
  const bad = M.mergeNotice({ checks: 'failing', state: 'draft' });
  assert.match(bad.text, /FAILING/);
  assert.match(bad.text, /draft; it will be marked ready/);
  assert.equal(bad.danger, true);
  assert.match(M.mergeNotice({ checks: 'pending', state: 'open' }).text, /still running/);
  assert.equal(M.mergeNotice({ checks: 'pending', state: 'open' }).danger, false);
});

test('retryCommand only offers commands the workflows listen for', () => {
  assert.equal(M.retryCommand('spec-drafting', 'feature'), '/factory spec');
  assert.equal(M.retryCommand('intake', 'chore'), '/factory spec');
  assert.equal(M.retryCommand('building', 'feature'), '/factory build');
  assert.equal(M.retryCommand('fixing', 'bug'), null);
  assert.equal(M.retryCommand('building', 'bug'), null);
  assert.equal(M.retryCommand('verifying', 'feature'), null);
  assert.equal(M.hasSpecStage('feature'), true);
  assert.equal(M.hasSpecStage(null), true);
  for (const t of ['bug', 'vuln', 'pentest']) assert.equal(M.hasSpecStage(t), false);
});

test('statusParts: local Updated time, "View run" link, and the factory message', () => {
  const body = '| | |\n|---|---|\n| Stage | `spec-drafting` |\n| Updated | 2026-12-07T09:05:00.000Z |\n| Run | [run](https://github.com/a/b/actions/runs/1) |\n\nWhich app is this for?';
  const p = M.statusParts(body, (iso) => `local(${iso.slice(0, 10)})`);
  assert.match(p.text, /\| Updated \| local\(2026-12-07\) \|/);
  assert.match(p.text, /\| Run \| \[View run\]\(https:\/\/github.com\/a\/b\/actions\/runs\/1\) \|/);
  assert.equal(p.message, 'Which app is this for?');
  assert.equal(M.statusParts('| | |\n|---|---|\n| Run | - |').message, '');
  assert.doesNotMatch(M.statusParts(body).text, /T09:05:00/); // default formatter: local time string
});

test('runItemNumber, filterRuns', () => {
  assert.equal(M.runItemNumber('Spec for #12'), 12);
  assert.equal(M.runItemNumber('/factory spec #7 now'), 7);
  assert.equal(M.runItemNumber('no number'), null);
  assert.equal(M.runItemNumber('abc#5'), null);
  const rows = [{ workflow: 'factory-spec', outcome: 'success' }, { workflow: 'factory-spec', outcome: 'skipped' }, { workflow: 'factory-build', outcome: 'skipped' }];
  assert.equal(M.filterRuns(rows).length, 1);
  assert.equal(M.filterRuns(rows, { showSkipped: true }).length, 3);
  assert.equal(M.filterRuns(rows, { workflow: 'factory-spec', showSkipped: true }).length, 2);
});

test('qaCandidates: open work items in build or review, capped', () => {
  const issue = (n, stage, extra = {}) => ({ number: n, labels: [{ name: `stage:${stage}` }], ...extra });
  const list = [issue(1, 'code-review'), issue(2, 'spec-review'), issue(3, 'building', { pull_request: {} }), issue(4, 'fixing'), { number: 5, labels: [] }, issue(6, 'building')];
  assert.deepEqual(M.qaCandidates(list).map((i) => i.number), [1, 4, 6]);
  assert.deepEqual(M.qaCandidates(list, 2).map((i) => i.number), [1, 4]);
});
