'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const r = require(path.join(__dirname, '..', 'actions', 'reconcile', 'reconcile.js'));

const NOW = new Date('2026-12-07T12:00:00Z');
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3600000).toISOString();

const cfg = (extra = {}) => ({
  apps: [{ name: 'shop', repos: [{ name: 'acme/web' }, { name: 'acme/api' }] }],
  policies: { mode: 'live' },
  ...extra,
});
const withVersionUrl = (c) => ({ ...c, apps: [{ ...c.apps[0], version_url: 'https://stg.example.com/v' }] });

const issue = (o = {}) => ({
  number: 7,
  stage: 'building',
  labels: ['stage:building', 'app:shop'],
  app: 'shop',
  meta: {},
  statusUpdatedAt: hoursAgo(1),
  versionBody: null,
  ...o,
});
const pr = (ref, o = {}) => ({
  ref,
  repo: ref.split('#')[0],
  state: 'open',
  merged: false,
  draft: true,
  nodeId: `node-${ref}`,
  mergeSha: null,
  ...o,
});
const merged = (ref, sha) => pr(ref, { state: 'closed', merged: true, draft: false, mergeSha: sha });
const ok = [{ status: 'completed', conclusion: 'success' }];

test('parsePrRef accepts owner/repo#n and bare numbers', () => {
  assert.deepStrictEqual(r.parsePrRef('acme/web#12', 'acme/factory'), { repo: 'acme/web', number: 12, ref: 'acme/web#12' });
  assert.deepStrictEqual(r.parsePrRef(5, 'acme/factory'), { repo: 'acme/factory', number: 5, ref: 'acme/factory#5' });
  assert.strictEqual(r.parsePrRef('nonsense', 'acme/factory'), null);
});

test('rule 2: a PR closed without merge sets needs-human', () => {
  const prs = [pr('acme/web#1', { state: 'closed' }), pr('acme/api#2')];
  const [a, ...rest] = r.decide(issue(), prs, {}, cfg(), NOW);
  assert.strictEqual(rest.length, 0);
  assert.strictEqual(a.labels, 'stage:needs-human');
  assert.strictEqual(a.stage, 'building');
  assert.strictEqual(a.meta.reason, 'PR closed without merge');
});

test('rule 2 also applies in code-review', () => {
  const [a] = r.decide(issue({ stage: 'code-review' }), [pr('acme/web#1', { state: 'closed', draft: false })], {}, cfg(), NOW);
  assert.strictEqual(a.labels, 'stage:needs-human');
});

test('issues already needs-human or blocked are left to the person', () => {
  const prs = [pr('acme/web#1', { state: 'closed' })];
  assert.deepStrictEqual(r.decide(issue({ labels: ['stage:building', 'stage:needs-human'] }), prs, {}, cfg(), NOW), []);
  assert.deepStrictEqual(r.decide(issue({ labels: ['stage:building', 'stage:blocked'], statusUpdatedAt: hoursAgo(99) }), [], {}, cfg(), NOW), []);
});

test('rule 3: green draft set in live mode is marked ready and moves to code-review', () => {
  const prs = [pr('acme/web#1'), pr('acme/api#2')];
  const checks = { 'acme/web#1': ok, 'acme/api#2': [...ok, { status: 'completed', conclusion: 'skipped' }, { status: 'completed', conclusion: 'neutral' }] };
  const actions = r.decide(issue(), prs, checks, cfg(), NOW);
  assert.deepStrictEqual(actions.map((a) => a.type), ['ready', 'ready', 'status']);
  assert.deepStrictEqual(actions.slice(0, 2).map((a) => a.nodeId), ['node-acme/web#1', 'node-acme/api#2']);
  assert.strictEqual(actions[2].stage, 'code-review');
});

test('rule 3: already-ready siblings are not marked again; stage kept when already code-review', () => {
  const prs = [pr('acme/web#1'), pr('acme/api#2', { draft: false })];
  const checks = { 'acme/web#1': ok, 'acme/api#2': ok };
  const actions = r.decide(issue({ stage: 'code-review' }), prs, checks, cfg(), NOW);
  assert.deepStrictEqual(actions.map((a) => a.ref), ['acme/web#1']);
});

test('rule 3: not green means nothing happens (failed, pending, missing, no runs)', () => {
  const prs = [pr('acme/web#1'), pr('acme/api#2')];
  const bad = [
    { 'acme/web#1': ok, 'acme/api#2': [{ status: 'completed', conclusion: 'failure' }] },
    { 'acme/web#1': ok, 'acme/api#2': [{ status: 'in_progress', conclusion: null }] },
    { 'acme/web#1': ok, 'acme/api#2': [] },
    { 'acme/web#1': ok },
  ];
  for (const checks of bad) assert.deepStrictEqual(r.decide(issue(), prs, checks, cfg(), NOW), []);
});

test('rule 3: shadow mode never marks ready (also when mode is unset)', () => {
  const prs = [pr('acme/web#1'), pr('acme/api#2')];
  const checks = { 'acme/web#1': ok, 'acme/api#2': ok };
  assert.deepStrictEqual(r.decide(issue(), prs, checks, cfg({ policies: { mode: 'shadow' } }), NOW), []);
  assert.deepStrictEqual(r.decide(issue(), prs, checks, { apps: cfg().apps }, NOW), []);
});

test('rule 3: a lone green draft (other legs had nothing to build) is marked ready', () => {
  const actions = r.decide(issue(), [pr('acme/web#1')], { 'acme/web#1': ok }, cfg(), NOW);
  assert.deepStrictEqual(actions.map((a) => a.type), ['ready', 'status']);
});

test('rule 4: all merged with version_url goes to deploying with merged_shas', () => {
  const prs = [merged('acme/web#1', 'a'.repeat(40)), merged('acme/api#2', 'b'.repeat(40))];
  const [a, ...rest] = r.decide(issue({ stage: 'code-review' }), prs, {}, withVersionUrl(cfg()), NOW);
  assert.strictEqual(rest.length, 0);
  assert.strictEqual(a.stage, 'deploying');
  assert.ok(!a.close);
  assert.deepStrictEqual(a.meta.merged_shas, { 'acme/web': 'a'.repeat(40), 'acme/api': 'b'.repeat(40) });
});

test('rule 4: all merged without version_url goes to done and closes the issue', () => {
  const [a] = r.decide(issue({ stage: 'code-review' }), [merged('acme/web#1', 'c'.repeat(40))], {}, cfg(), NOW);
  assert.strictEqual(a.stage, 'released');
  assert.strictEqual(a.close, true);
  assert.deepStrictEqual(a.meta.merged_shas, { 'acme/web': 'c'.repeat(40) });
});

test('rule 4: one PR still open means no transition', () => {
  const prs = [merged('acme/web#1', 'a'.repeat(40)), pr('acme/api#2', { draft: false })];
  assert.deepStrictEqual(r.decide(issue({ stage: 'code-review' }), prs, {}, cfg(), NOW), []);
});

test('rule 5: deploying with a version that shows every sha goes to done and closes', () => {
  const shas = { 'acme/web': 'abcdef1234567', 'acme/api': '1234567abcdef' };
  const prs = [merged('acme/web#1', shas['acme/web']), merged('acme/api#2', shas['acme/api'])];
  const i = issue({ stage: 'deploying', meta: { merged_shas: shas }, versionBody: 'web abcdef1 api 1234567' });
  const [a] = r.decide(i, prs, {}, withVersionUrl(cfg()), NOW);
  assert.strictEqual(a.stage, 'released');
  assert.strictEqual(a.close, true);
});

test('rule 5: deploying waits while a sha is missing or the version could not be fetched', () => {
  const shas = { 'acme/web': 'abcdef1234567', 'acme/api': '1234567abcdef' };
  const prs = [merged('acme/web#1', shas['acme/web']), merged('acme/api#2', shas['acme/api'])];
  const base = { stage: 'deploying', meta: { merged_shas: shas } };
  const c = withVersionUrl(cfg());
  assert.deepStrictEqual(r.decide(issue({ ...base, versionBody: 'only abcdef1' }), prs, {}, c, NOW), []);
  assert.deepStrictEqual(r.decide(issue({ ...base, versionBody: null }), prs, {}, c, NOW), []);
});

test('versionMatches reads text or the JSON fields version, sha and commit', () => {
  const shas = ['abcdef1234567'];
  assert.ok(r.versionMatches('build ABCDEF1 ok', shas));
  assert.ok(r.versionMatches('{"version":"1.2.3-abcdef1"}', shas));
  assert.ok(r.versionMatches('{"sha":"abcdef1234567890"}', shas));
  assert.ok(r.versionMatches('{"commit":"abcdef1"}', shas));
  assert.ok(!r.versionMatches('{"other":"abcdef1"}', shas));
  assert.ok(!r.versionMatches('nothing here', shas));
  assert.ok(!r.versionMatches('abcdef1', []));
});

test('rule 6: stuck in an active stage goes to needs-human with the hours', () => {
  for (const stage of ['intake', 'spec-drafting', 'building', 'fixing']) {
    const [a] = r.decide(issue({ stage, labels: [`stage:${stage}`], statusUpdatedAt: hoursAgo(30) }), [], {}, cfg(), NOW);
    assert.strictEqual(a.labels, 'stage:needs-human', stage);
    assert.strictEqual(a.meta.reason, 'No progress for 30 hours');
  }
});

test('rule 6: recent updates, other stages and the exact limit are not stuck', () => {
  assert.deepStrictEqual(r.decide(issue({ statusUpdatedAt: hoursAgo(23) }), [], {}, cfg(), NOW), []);
  assert.deepStrictEqual(r.decide(issue({ statusUpdatedAt: hoursAgo(24) }), [], {}, cfg(), NOW), []);
  for (const stage of ['code-review', 'deploying', 'spec-review']) {
    assert.deepStrictEqual(r.decide(issue({ stage, labels: [`stage:${stage}`], statusUpdatedAt: hoursAgo(99) }), [], {}, cfg(), NOW), []);
  }
});

test('rule 6: schedules.stuck_hours changes the limit', () => {
  const c = cfg({ schedules: { stuck_hours: 2 } });
  assert.strictEqual(r.stuckHours(c), 2);
  assert.strictEqual(r.stuckHours(cfg()), 24);
  assert.strictEqual(r.stuckHours(cfg({ schedules: { stuck_hours: 'x' } })), 24);
  const [a] = r.decide(issue({ statusUpdatedAt: hoursAgo(3) }), [], {}, c, NOW);
  assert.strictEqual(a.meta.reason, 'No progress for 3 hours');
});

test('closed PR wins over stuck', () => {
  const [a] = r.decide(issue({ statusUpdatedAt: hoursAgo(99) }), [pr('acme/web#1', { state: 'closed' })], {}, cfg(), NOW);
  assert.strictEqual(a.meta.reason, 'PR closed without merge');
});

test('readOnly: paused and dry run make no changes', () => {
  assert.ok(r.readOnly('paused', false));
  assert.ok(r.readOnly('live', true));
  assert.ok(!r.readOnly('live', false));
  assert.ok(!r.readOnly('shadow', false));
});

// ---- the I/O shell, against a fake GitHub ----

function fakeGitHub({ issues, comments, pulls, checks = {} }) {
  const calls = [];
  const json = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body });
  const fetchImpl = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    const u = new URL(url);
    calls.push({ method, path: u.pathname, body: opts.body ? JSON.parse(opts.body) : null });
    const p = u.pathname;
    if (method === 'GET') {
      let m;
      if (p === '/repos/acme/factory/issues') return json(u.searchParams.get('page') === '1' ? issues : []);
      if ((m = /^\/repos\/acme\/factory\/issues\/(\d+)\/comments$/.exec(p))) return json(u.searchParams.get('page') === '1' ? comments[m[1]] || [] : []);
      if ((m = /^\/repos\/acme\/factory\/issues\/(\d+)$/.exec(p))) return json(issues.find((i) => i.number === Number(m[1])));
      if ((m = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/.exec(p))) return json(pulls[`${m[1]}#${m[2]}`]);
      if ((m = /^\/repos\/([^/]+\/[^/]+)\/commits\/([^/]+)\/check-runs$/.exec(p))) return json({ check_runs: checks[m[2]] || [] });
      if (/^\/repos\/acme\/factory\/labels\//.test(p)) return json({});
      if (p === '/v') return { ok: true, status: 200, text: async () => 'web abcdef1' };
    }
    return json({ id: 1 });
  };
  return { fetchImpl, calls, writes: () => calls.filter((c) => c.method !== 'GET') };
}

const env = (extra = {}) => ({
  GH_TOKEN: 't',
  GITHUB_REPOSITORY: 'acme/factory',
  GITHUB_RUN_ID: '9',
  CONFIG_JSON: JSON.stringify(cfg()),
  ...extra,
});
const statusComment = (meta) => ({
  id: 55,
  updated_at: hoursAgo(1),
  user: { type: 'Bot', login: 'github-actions[bot]' },
  body: `<!-- factory:status -->\n| | |\n\n<!-- factory:meta ${JSON.stringify(meta)} -->`,
});
const rawIssue = (number, labels) => ({ number, labels: labels.map((name) => ({ name })), updated_at: hoursAgo(1) });
const rawPr = (o) => ({ state: 'open', merged: false, draft: true, node_id: 'N', merge_commit_sha: null, head: { sha: 'h1' }, ...o });

test('run: paused mode reads but writes nothing', async () => {
  const gh = fakeGitHub({
    issues: [rawIssue(1, ['stage:building', 'app:shop'])],
    comments: { 1: [statusComment({ prs: ['acme/web#1'] })] },
    pulls: { 'acme/web#1': rawPr({ state: 'closed' }) },
  });
  const lines = [];
  const res = await r.run({ env: env({ CONFIG_JSON: JSON.stringify(cfg({ policies: { mode: 'paused' } })) }), fetchImpl: gh.fetchImpl, now: NOW, log: (l) => lines.push(l) });
  assert.strictEqual(gh.writes().length, 0);
  assert.ok(lines.some((l) => l.includes('would') && l.includes('PR closed without merge')));
  assert.strictEqual(res.failures, 0);
});

test('isStopped: any non-empty FACTORY_STOP stops the line', () => {
  assert.ok(r.isStopped({ FACTORY_STOP: '1' }));
  assert.ok(r.isStopped({ FACTORY_STOP: 'incident 42' }));
  assert.ok(!r.isStopped({ FACTORY_STOP: '' }));
  assert.ok(!r.isStopped({ FACTORY_STOP: '  ' }));
  assert.ok(!r.isStopped({}));
});

test('run: FACTORY_STOP reads but writes nothing, even in live mode', async () => {
  const gh = fakeGitHub({
    issues: [rawIssue(1, ['stage:building', 'app:shop'])],
    comments: { 1: [statusComment({ prs: ['acme/web#1'] })] },
    pulls: { 'acme/web#1': rawPr({ state: 'closed' }) },
  });
  const lines = [];
  const res = await r.run({ env: env({ FACTORY_STOP: '1', CONFIG_JSON: JSON.stringify(cfg({ policies: { mode: 'live' } })) }), fetchImpl: gh.fetchImpl, now: NOW, log: (l) => lines.push(l) });
  assert.strictEqual(gh.writes().length, 0);
  assert.ok(lines.some((l) => l.includes('FACTORY_STOP')));
  assert.ok(lines.some((l) => l.includes('would') && l.includes('PR closed without merge')));
  assert.strictEqual(res.failures, 0);
});

test('run: dry_run writes nothing', async () => {
  const gh = fakeGitHub({
    issues: [rawIssue(1, ['stage:building'])],
    comments: { 1: [statusComment({ prs: [3] })] },
    pulls: { 'acme/factory#3': rawPr({ state: 'closed' }) },
  });
  await r.run({ env: env({ DRY_RUN: 'true' }), fetchImpl: gh.fetchImpl, now: NOW, log: () => {} });
  assert.strictEqual(gh.writes().length, 0);
});

test('run: closed PR updates the one status comment through set-status', async () => {
  const gh = fakeGitHub({
    issues: [rawIssue(1, ['stage:building', 'app:shop'])],
    comments: { 1: [statusComment({ prs: ['acme/web#1'], keep: 'me' })] },
    pulls: { 'acme/web#1': rawPr({ state: 'closed' }) },
  });
  await r.run({ env: env(), fetchImpl: gh.fetchImpl, now: NOW, log: () => {} });
  const w = gh.writes();
  assert.ok(w.some((c) => c.method === 'POST' && c.path.endsWith('/issues/1/labels') && c.body.labels.includes('stage:needs-human')));
  const updates = w.filter((c) => c.method === 'PATCH' && c.path.endsWith('/issues/comments/55'));
  assert.strictEqual(updates.length, 1);
  assert.ok(updates[0].body.body.includes('"reason":"PR closed without merge"'));
  assert.ok(updates[0].body.body.includes('"keep":"me"'));
  assert.ok(!w.some((c) => c.method === 'POST' && c.path.endsWith('/comments')), 'no second status comment');
});

test('run: all merged, no version_url closes the issue as completed', async () => {
  const gh = fakeGitHub({
    issues: [rawIssue(2, ['stage:code-review', 'app:shop'])],
    comments: { 2: [statusComment({ prs: ['acme/web#1'] })] },
    pulls: { 'acme/web#1': rawPr({ state: 'closed', merged: true, draft: false, merge_commit_sha: 'abcdef1234' }) },
  });
  await r.run({ env: env(), fetchImpl: gh.fetchImpl, now: NOW, log: () => {} });
  const close = gh.writes().find((c) => c.method === 'PATCH' && c.path === '/repos/acme/factory/issues/2');
  assert.deepStrictEqual(close.body, { state: 'closed', state_reason: 'completed' });
});

test('run: deploying fetches version_url and finishes the item; green draft set is marked ready by GraphQL', async () => {
  const c = withVersionUrl(cfg());
  const gh = fakeGitHub({
    issues: [rawIssue(3, ['stage:deploying', 'app:shop']), rawIssue(4, ['stage:building', 'app:shop'])],
    comments: {
      3: [statusComment({ prs: ['acme/web#1'], merged_shas: { 'acme/web': 'abcdef1234' } })],
      4: [statusComment({ prs: ['acme/web#5', 'acme/api#6'] })],
    },
    pulls: {
      'acme/web#1': rawPr({ state: 'closed', merged: true, draft: false, merge_commit_sha: 'abcdef1234' }),
      'acme/web#5': rawPr({ node_id: 'N5', head: { sha: 'h5' } }),
      'acme/api#6': rawPr({ node_id: 'N6', head: { sha: 'h6' } }),
    },
    checks: { h5: ok, h6: ok },
  });
  const urls = [];
  const fetchImpl = (url, o) => {
    urls.push(url);
    if (url === 'https://stg.example.com/v') return Promise.resolve({ ok: true, text: async () => 'web abcdef1' });
    if (url.endsWith('/graphql')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ data: {} }) });
    return gh.fetchImpl(url, o);
  };
  const res = await r.run({ env: env({ CONFIG_JSON: JSON.stringify(c), ACTIVITY: 'true' }), fetchImpl, now: NOW, log: () => {} });
  assert.ok(urls.includes('https://stg.example.com/v'));
  assert.strictEqual(gh.writes().filter((w) => w.method === 'PATCH' && w.path === '/repos/acme/factory/issues/3').length, 1);
  assert.strictEqual(urls.filter((u) => u.endsWith('/graphql')).length, 2);
  assert.deepStrictEqual(res.activity.map((a) => [a.issue, a.stage_to]), [[3, 'released'], [4, 'code-review']]);
});

test('run: activity hook is a no-op unless activity is true', async () => {
  const gh = fakeGitHub({
    issues: [rawIssue(1, ['stage:building'])],
    comments: { 1: [statusComment({ prs: [3] })] },
    pulls: { 'acme/factory#3': rawPr({ state: 'closed' }) },
  });
  const res = await r.run({ env: env(), fetchImpl: gh.fetchImpl, now: NOW, log: () => {} });
  assert.strictEqual(res.changes, 1);
  assert.deepStrictEqual(res.activity, []);
});

test('run: one failing issue does not stop the others', async () => {
  const gh = fakeGitHub({
    issues: [rawIssue(1, ['stage:building']), rawIssue(2, ['stage:building'])],
    comments: { 1: [statusComment({ prs: [3] })], 2: [statusComment({ prs: [4] })] },
    pulls: { 'acme/factory#4': rawPr({ state: 'closed' }) }, // #3 is missing, so JSON of undefined fails
  });
  const res = await r.run({ env: env(), fetchImpl: gh.fetchImpl, now: NOW, log: () => {} });
  assert.strictEqual(res.failures, 1);
  assert.strictEqual(res.changes, 1);
});

// ---- scan after release (CONTRACTS.md section 17) ----

const dispatches = (gh) => gh.writes().filter((w) => w.method === 'POST' && w.path.endsWith('/actions/workflows/factory-scan.yml/dispatches'));
const releasedFixture = () => fakeGitHub({
  issues: [rawIssue(2, ['stage:code-review', 'app:shop'])],
  comments: { 2: [statusComment({ prs: ['acme/web#1', 'acme/api#2', 'acme/web#3'] })] },
  pulls: {
    'acme/web#1': rawPr({ state: 'closed', merged: true, draft: false, merge_commit_sha: 'a1' }),
    'acme/api#2': rawPr({ state: 'closed', merged: true, draft: false, merge_commit_sha: 'b2' }),
    'acme/web#3': rawPr({ state: 'closed', merged: true, draft: false, merge_commit_sha: 'c3' }),
  },
});

test('scanRepos lists each repo of the item once', () => {
  assert.deepStrictEqual(r.scanRepos([pr('acme/web#1'), pr('acme/api#2'), pr('acme/web#3')]), ['acme/web', 'acme/api']);
  assert.deepStrictEqual(r.scanRepos([]), []);
});

test('run: an item that reaches released dispatches factory-scan.yml with its repos', async () => {
  const gh = releasedFixture();
  await r.run({ env: env({ GITHUB_REF_NAME: 'main' }), fetchImpl: gh.fetchImpl, now: NOW, log: () => {} });
  const sent = dispatches(gh);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].path, '/repos/acme/factory/actions/workflows/factory-scan.yml/dispatches');
  assert.deepStrictEqual(sent[0].body, { ref: 'main', inputs: { repo: 'acme/web,acme/api' } });
});

test('run: no scan is dispatched for paused mode, dry runs or items that are not released', async () => {
  for (const extra of [{ CONFIG_JSON: JSON.stringify(cfg({ policies: { mode: 'paused' } })) }, { DRY_RUN: 'true' }]) {
    const gh = releasedFixture();
    await r.run({ env: env(extra), fetchImpl: gh.fetchImpl, now: NOW, log: () => {} });
    assert.strictEqual(dispatches(gh).length, 0);
  }
  // deploying is not released yet
  const gh = fakeGitHub({
    issues: [rawIssue(2, ['stage:code-review', 'app:shop'])],
    comments: { 2: [statusComment({ prs: ['acme/web#1'] })] },
    pulls: { 'acme/web#1': rawPr({ state: 'closed', merged: true, draft: false, merge_commit_sha: 'a1' }) },
  });
  await r.run({ env: env({ CONFIG_JSON: JSON.stringify(withVersionUrl(cfg())) }), fetchImpl: gh.fetchImpl, now: NOW, log: () => {} });
  assert.strictEqual(dispatches(gh).length, 0);
});

test('run: a failed scan dispatch is logged and the item still finishes', async () => {
  const gh = releasedFixture();
  const fetchImpl = (url, o = {}) => (String(url).includes('/dispatches')
    ? Promise.resolve({ ok: false, status: 404, text: async () => '{"message":"Not Found"}' })
    : gh.fetchImpl(url, o));
  const lines = [];
  const res = await r.run({ env: env(), fetchImpl, now: NOW, log: (l) => lines.push(l) });
  assert.strictEqual(res.failures, 0);
  assert.ok(gh.writes().some((w) => w.method === 'PATCH' && w.path === '/repos/acme/factory/issues/2'));
  assert.ok(lines.some((l) => l.includes('Could not dispatch factory-scan.yml')));
});

// ---- pen-test rerun after release (CONTRACTS.md section 26) ----

const FINGERPRINT = '4be1c07a9d3f5826';
const rerunDispatches = (gh) => gh.writes().filter((w) => w.method === 'POST' && w.path.endsWith('/actions/workflows/factory-pentest.yml/dispatches'));
const pentestFixture = (labels = ['type:pentest', 'stage:code-review', 'app:shop'], body = `PoC\n\n<!-- factory:meta {"fingerprint":"${FINGERPRINT}"} -->`) => fakeGitHub({
  issues: [{ ...rawIssue(3, labels), body, user: { type: 'Bot', login: 'github-actions[bot]' } }],
  comments: { 3: [statusComment({ prs: ['acme/web#1'] })] },
  pulls: { 'acme/web#1': rawPr({ state: 'closed', merged: true, draft: false, merge_commit_sha: 'a1' }) },
});

test('run: a released type:pentest item dispatches factory-pentest.yml with mode=rerun and its fingerprint', async () => {
  const gh = pentestFixture();
  await r.run({ env: env({ GITHUB_REF_NAME: 'main' }), fetchImpl: gh.fetchImpl, now: NOW, log: () => {} });
  const sent = rerunDispatches(gh);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].path, '/repos/acme/factory/actions/workflows/factory-pentest.yml/dispatches');
  assert.deepStrictEqual(sent[0].body, { ref: 'main', inputs: { mode: 'rerun', finding: FINGERPRINT } });
  assert.strictEqual(dispatches(gh).length, 1, 'the scan of the changed repo is still dispatched');
});

test('run: no rerun for paused mode, dry runs, other types or items that are not released', async () => {
  for (const extra of [{ CONFIG_JSON: JSON.stringify(cfg({ policies: { mode: 'paused' } })) }, { DRY_RUN: 'true' }]) {
    const gh = pentestFixture();
    await r.run({ env: env(extra), fetchImpl: gh.fetchImpl, now: NOW, log: () => {} });
    assert.strictEqual(rerunDispatches(gh).length, 0);
  }
  const vuln = pentestFixture(['type:vuln', 'stage:code-review', 'app:shop']);
  await r.run({ env: env(), fetchImpl: vuln.fetchImpl, now: NOW, log: () => {} });
  assert.strictEqual(rerunDispatches(vuln).length, 0);
  const deploying = pentestFixture();
  await r.run({ env: env({ CONFIG_JSON: JSON.stringify(withVersionUrl(cfg())) }), fetchImpl: deploying.fetchImpl, now: NOW, log: () => {} });
  assert.strictEqual(rerunDispatches(deploying).length, 0);
});

test('run: a pen-test issue opened by a person does not trigger a rerun from its body meta', async () => {
  const gh = fakeGitHub({
    issues: [{ ...rawIssue(3, ['type:pentest', 'stage:code-review', 'app:shop']), body: `x\n<!-- factory:meta {"fingerprint":"${FINGERPRINT}"} -->`, user: { type: 'User' } }],
    comments: { 3: [statusComment({ prs: ['acme/web#1'] })] },
    pulls: { 'acme/web#1': rawPr({ state: 'closed', merged: true, draft: false, merge_commit_sha: 'a1' }) },
  });
  const lines = [];
  const res = await r.run({ env: env(), fetchImpl: gh.fetchImpl, now: NOW, log: (l) => lines.push(l) });
  assert.strictEqual(res.failures, 0);
  assert.strictEqual(rerunDispatches(gh).length, 0);
});

test('run: a pen-test item without a fingerprint is released with a warning and no rerun', async () => {
  const gh = pentestFixture(undefined, 'PoC without meta');
  const lines = [];
  const res = await r.run({ env: env(), fetchImpl: gh.fetchImpl, now: NOW, log: (l) => lines.push(l) });
  assert.strictEqual(res.failures, 0);
  assert.strictEqual(rerunDispatches(gh).length, 0);
  assert.ok(lines.some((l) => l.includes('no fingerprint')));
});

test('run: a failed rerun dispatch is logged and the item still finishes', async () => {
  const gh = pentestFixture();
  const fetchImpl = (url, o = {}) => (String(url).includes('factory-pentest.yml/dispatches')
    ? Promise.resolve({ ok: false, status: 404, text: async () => '{"message":"Not Found"}' })
    : gh.fetchImpl(url, o));
  const lines = [];
  const res = await r.run({ env: env(), fetchImpl, now: NOW, log: (l) => lines.push(l) });
  assert.strictEqual(res.failures, 0);
  assert.ok(gh.writes().some((w) => w.method === 'PATCH' && w.path === '/repos/acme/factory/issues/3'));
  assert.ok(lines.some((l) => l.includes('Could not dispatch factory-pentest.yml')));
});

// ---- gate 3: apps with a release config stop at ready-to-release (CONTRACTS.md section 28) ----

const withRelease = (c) => ({ ...c, apps: [{ ...c.apps[0], release: { method: 'tag' } }] });

test('release config: all merged without version_url goes to ready-to-release and stays open', () => {
  const prs = [merged('acme/web#1', 'c'.repeat(40))];
  const [a, ...rest] = r.decide(issue({ stage: 'code-review' }), prs, {}, withRelease(cfg()), NOW);
  assert.strictEqual(rest.length, 0);
  assert.strictEqual(a.stage, 'ready-to-release');
  assert.ok(!a.close);
  assert.strictEqual(a.event, 'ready_to_release');
  assert.deepStrictEqual(a.meta.merged_shas, { 'acme/web': 'c'.repeat(40) });
});

test('release config: staging still comes first, then ready-to-release instead of released', () => {
  const c = withRelease(withVersionUrl(cfg()));
  const prs = [merged('acme/web#1', 'a'.repeat(40))];
  assert.strictEqual(r.decide(issue({ stage: 'code-review' }), prs, {}, c, NOW)[0].stage, 'deploying');
  const deploying = issue({ stage: 'deploying', meta: { merged_shas: { 'acme/web': 'a'.repeat(40) } }, versionBody: 'build aaaaaaa' });
  const [a] = r.decide(deploying, prs, {}, c, NOW);
  assert.strictEqual(a.stage, 'ready-to-release');
  assert.ok(!a.close);
  assert.deepStrictEqual(r.decide({ ...deploying, versionBody: 'build 0000000' }, prs, {}, c, NOW), []);
});

test('release config is per app: another app without it is still released', () => {
  const c = cfg();
  c.apps = [{ ...c.apps[0], release: { method: 'tag' } }, { name: 'docs', repos: [{ name: 'acme/docs' }] }];
  const prs = [merged('acme/docs#1', 'd'.repeat(40))];
  const [a] = r.decide(issue({ stage: 'code-review', app: 'docs', labels: ['stage:code-review', 'app:docs'] }), prs, {}, c, NOW);
  assert.strictEqual(a.stage, 'released');
  assert.strictEqual(a.close, true);
});

test('release config: a ready-to-release item is left alone by the reconciler', () => {
  assert.deepStrictEqual(r.decide(issue({ stage: 'ready-to-release' }), [], {}, withRelease(cfg()), NOW), []);
});

test('run: ready-to-release keeps the issue open and dispatches no scan', async () => {
  const gh = releasedFixture();
  await r.run({ env: env({ CONFIG_JSON: JSON.stringify(withRelease(cfg())), GITHUB_REF_NAME: 'main' }), fetchImpl: gh.fetchImpl, now: NOW, log: () => {} });
  assert.strictEqual(dispatches(gh).length, 0);
  assert.ok(!gh.writes().some((c) => c.method === 'PATCH' && c.path === '/repos/acme/factory/issues/2'));
  const labels = gh.writes().find((c) => c.path === '/repos/acme/factory/issues/2/labels');
  assert.deepStrictEqual(labels.body.labels, ['stage:ready-to-release']);
});

// ---- work that was missed while the line was stopped ----

const minsAgo = (m) => new Date(NOW.getTime() - m * 60000).toISOString();
const formIssue = (number, o = {}) => ({ number, labels: [], user: { type: 'User', login: 'bob' }, body: '### What\n\nA thing', created_at: minsAgo(60), updated_at: minsAgo(60), ...o });
const botStatus = { user: { type: 'Bot', login: 'github-actions[bot]' }, body: '<!-- factory:status -->\n<!-- factory:meta {} -->' };

test('needsIntake: an old form issue with no stage and no factory comment', () => {
  assert.strictEqual(r.needsIntake(formIssue(1), [], {}, NOW), true);
  assert.strictEqual(r.needsIntake(formIssue(1, { labels: [{ name: 'stage:intake' }] }), [], {}, NOW), false);
  assert.strictEqual(r.needsIntake(formIssue(1, { user: { type: 'Bot' } }), [], {}, NOW), false);
  assert.strictEqual(r.needsIntake(formIssue(1, { body: 'no sections' }), [], {}, NOW), false);
  assert.strictEqual(r.needsIntake(formIssue(1, { created_at: minsAgo(5) }), [], {}, NOW), false);
  assert.strictEqual(r.needsIntake(formIssue(1), [botStatus], {}, NOW), false);
  assert.strictEqual(r.needsIntake(formIssue(1), [{ user: { type: 'Bot' }, body: '<!-- factory:intake-started -->' }], {}, NOW), false);
});

test('run: a missed issue gets intake dispatched once, marked, and nothing when stopped', async () => {
  const gh = fakeGitHub({ issues: [formIssue(3)], comments: {}, pulls: {} });
  await r.run({ env: env({ GITHUB_REF_NAME: 'main' }), fetchImpl: gh.fetchImpl, now: NOW, log: () => {} });
  const sent = gh.writes().filter((w) => w.path.endsWith('/actions/workflows/factory-intake.yml/dispatches'));
  assert.deepStrictEqual(sent.map((w) => w.body), [{ ref: 'main', inputs: { issue_number: '3' } }]);
  assert.ok(gh.writes().some((w) => w.path === '/repos/acme/factory/issues/3/comments' && w.body.body.includes('factory:intake-started')));

  const again = fakeGitHub({ issues: [formIssue(3)], comments: { 3: [{ user: { type: 'Bot', login: 'github-actions[bot]' }, body: '<!-- factory:intake-started -->' }] }, pulls: {} });
  await r.run({ env: env(), fetchImpl: again.fetchImpl, now: NOW, log: () => {} });
  assert.strictEqual(again.writes().length, 0);

  const stopped = fakeGitHub({ issues: [formIssue(3)], comments: {}, pulls: {} });
  await r.run({ env: env({ FACTORY_STOP: 'incident' }), fetchImpl: stopped.fetchImpl, now: NOW, log: () => {} });
  assert.strictEqual(stopped.writes().length, 0);
});

test('needsBuild: only a spec-review item whose spec PR merged more than 15 minutes ago and was not dispatched yet', () => {
  const it = (o = {}) => ({ stage: 'spec-review', labels: ['stage:spec-review'], meta: { spec_pr: 4 }, ...o });
  const pr = (o = {}) => ({ merged: true, merged_at: minsAgo(60), ...o });
  assert.strictEqual(r.needsBuild(it(), pr(), NOW), true);
  assert.strictEqual(r.needsBuild(it(), pr({ merged: false }), NOW), false);
  assert.strictEqual(r.needsBuild(it(), pr({ merged_at: minsAgo(3) }), NOW), false);
  assert.strictEqual(r.needsBuild(it({ meta: { spec_pr: 4, build_dispatched: true } }), pr(), NOW), false);
  assert.strictEqual(r.needsBuild(it({ meta: {} }), pr(), NOW), false);
  assert.strictEqual(r.needsBuild(it({ labels: ['stage:spec-review', 'stage:needs-human'] }), pr(), NOW), false);
  assert.strictEqual(r.needsBuild(it({ stage: 'building' }), pr(), NOW), false);
});

test('run: a merged spec PR at spec-review starts factory-build once and records it in meta', async () => {
  const gh = fakeGitHub({
    issues: [rawIssue(8, ['stage:spec-review', 'app:shop'])],
    comments: { 8: [statusComment({ spec_pr: 4 })] },
    pulls: { 'acme/factory#4': rawPr({ state: 'closed', merged: true, draft: false, merged_at: minsAgo(120) }) },
  });
  await r.run({ env: env({ GITHUB_REF_NAME: 'main' }), fetchImpl: gh.fetchImpl, now: NOW, log: () => {} });
  const sent = gh.writes().filter((w) => w.path.endsWith('/actions/workflows/factory-build.yml/dispatches'));
  assert.deepStrictEqual(sent.map((w) => w.body), [{ ref: 'main', inputs: { issue_number: '8', mode: 'build' } }]);
  const update = gh.writes().find((w) => w.method === 'PATCH' && w.path === '/repos/acme/factory/issues/comments/55');
  assert.match(update.body.body, /"build_dispatched":true/);
  assert.match(update.body.body, /"spec_pr":4/);

  const done = fakeGitHub({
    issues: [rawIssue(8, ['stage:spec-review', 'app:shop'])],
    comments: { 8: [statusComment({ spec_pr: 4, build_dispatched: true })] },
    pulls: { 'acme/factory#4': rawPr({ state: 'closed', merged: true, draft: false, merged_at: minsAgo(120) }) },
  });
  await r.run({ env: env(), fetchImpl: done.fetchImpl, now: NOW, log: () => {} });
  assert.strictEqual(done.writes().length, 0);
});

test('run: a status comment from any bot other than the factory login is not believed', async () => {
  const make = () => fakeGitHub({
    issues: [rawIssue(1, ['stage:building', 'app:shop'])],
    comments: { 1: [statusComment({ prs: ['acme/web#1'] })] }, // written by github-actions[bot]
    pulls: { 'acme/web#1': rawPr({ state: 'closed' }) },
  });
  const trusted = make();
  assert.strictEqual((await r.run({ env: env(), fetchImpl: trusted.fetchImpl, now: NOW, log: () => {} })).changes, 1);
  const forged = make();
  assert.strictEqual((await r.run({ env: env({ FACTORY_BOT_LOGIN: 'lumen-acme[bot]' }), fetchImpl: forged.fetchImpl, now: NOW, log: () => {} })).changes, 0);
});
