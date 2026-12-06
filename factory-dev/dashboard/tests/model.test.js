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
  assert.deepEqual(M.parseRoute('#/item/abc'), { view: 'board' });
  assert.deepEqual(M.parseRoute('#/item/0'), { view: 'board' });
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
