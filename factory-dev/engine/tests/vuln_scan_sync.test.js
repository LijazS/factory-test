'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const s = require(path.join(__dirname, '..', 'bundles', 'vuln-scan', 'sync.js'));
const { parseMeta } = require(path.join(__dirname, '..', 'actions', 'set-status', 'set_status.js'));

const REPO = 'acme/web';
const T1 = '2026-12-06T21:00:00Z';
const T2 = '2026-12-07T21:00:00Z';

const finding = (fp, o = {}) => ({
  fingerprint: fp, tool: 'semgrep', rule_id: 'r', severity: 'high', title: `Finding ${fp}`, repo: REPO, path: 'a.py', line: 1,
  package: null, installed_version: null, fixed_version: null, cve: null, message: 'm', first_seen: T2, last_seen: T2, ...o,
});
const sca = (fp, pkg, o = {}) => finding(fp, { tool: 'osv-scanner', package: pkg, installed_version: '1.0.0', fixed_version: '1.0.1', title: `${fp} in ${pkg}`, ...o });
const scan = (findings, tools_ok = ['semgrep', 'osv-scanner']) => ({ repo: REPO, tools_ok, findings });
const empty = { version: 1, findings: {} };
const plan = (index, sc, now = T2, minSev = 'high') => s.planSync({ index, scan: sc, now, minSev });
const types = (p) => p.actions.map((a) => a.type);

test('minSeverity defaults to high and reads bundles.vuln-scan.file_min_severity', () => {
  assert.strictEqual(s.minSeverity({}), 'high');
  assert.strictEqual(s.minSeverity({ bundles: { 'vuln-scan': { use: 'core/vuln-scan@1', file_min_severity: 'medium' } } }), 'medium');
  assert.strictEqual(s.minSeverity({ bundles: { vuln_scan: { file_min_severity: 'CRITICAL' } } }), 'critical');
  assert.strictEqual(s.minSeverity({ bundles: { 'vuln-scan': { file_min_severity: 'urgent' } } }), 'high');
});

test('new finding at or above the minimum opens an issue; the index gets an open record', () => {
  const p = plan(empty, scan([finding('aa'), finding('bb', { severity: 'low' })]));
  assert.deepStrictEqual(p.stats, { new: 2, known: 0, fixed: 0 });
  assert.deepStrictEqual(p.actions.map((a) => [a.type, a.fingerprints]), [['open', ['aa']]]);
  assert.strictEqual(p.index.findings.aa.status, 'open');
  assert.strictEqual(p.index.findings.aa.first_seen, T2);
  assert.strictEqual(p.index.findings.bb.status, 'open', 'low findings are indexed without an issue');
});

test('the minimum severity is a setting', () => {
  const low = finding('bb', { severity: 'medium' });
  assert.deepStrictEqual(types(plan(empty, scan([low]), T2, 'high')), []);
  assert.deepStrictEqual(types(plan(empty, scan([low]), T2, 'medium')), ['open']);
});

test('known finding: last_seen moves, first_seen stays, nothing else happens', () => {
  const idx = plan(empty, scan([finding('aa', { first_seen: T1, last_seen: T1 })]), T1).index;
  s.setIssue(idx, ['aa'], 12);
  const p = plan(idx, scan([finding('aa')]), T2);
  assert.deepStrictEqual(p.stats, { new: 0, known: 1, fixed: 0 });
  assert.deepStrictEqual(p.actions, []);
  assert.deepStrictEqual([p.index.findings.aa.first_seen, p.index.findings.aa.last_seen, p.index.findings.aa.issue], [T1, T2, 12]);
});

test('fixed finding: marked fixed and its issue is closed', () => {
  const idx = plan(empty, scan([finding('aa')]), T1).index;
  s.setIssue(idx, ['aa'], 12);
  const p = plan(idx, scan([]), T2);
  assert.deepStrictEqual(p.stats, { new: 0, known: 0, fixed: 1 });
  assert.deepStrictEqual(p.actions, [{ type: 'close', group: 'aa', fingerprints: ['aa'], issue: 12, tools: ['semgrep'] }]);
  assert.deepStrictEqual([p.index.findings.aa.status, p.index.findings.aa.fixed_at], ['fixed', T2]);
});

test('a tool that did not run never closes anything', () => {
  const idx = plan(empty, scan([finding('aa'), sca('bb', 'lodash')]), T1).index;
  s.setIssue(idx, ['aa'], 12);
  s.setIssue(idx, ['bb'], 13);
  const p = plan(idx, scan([], ['osv-scanner']), T2); // semgrep failed or was skipped
  assert.strictEqual(p.index.findings.aa.status, 'open');
  assert.strictEqual(p.index.findings.bb.status, 'fixed');
  assert.deepStrictEqual(p.actions.map((a) => [a.type, a.issue]), [['close', 13]]);
});

test('records of other repos are untouched', () => {
  const other = { ...finding('zz'), repo: 'acme/api', status: 'open', issue: 3 };
  const p = plan({ version: 1, findings: { zz: other } }, scan([]));
  assert.deepStrictEqual(p.index.findings.zz, other);
  assert.deepStrictEqual(p.actions, []);
});

test('a fixed finding that comes back is new again, with a fresh issue', () => {
  let idx = plan(empty, scan([finding('aa', { first_seen: T1 })]), T1).index;
  s.setIssue(idx, ['aa'], 12);
  idx = plan(idx, scan([]), T2).index;
  const p = plan(idx, scan([finding('aa')]), '2026-12-08T21:00:00Z');
  assert.deepStrictEqual(types(p), ['open']);
  assert.strictEqual(p.index.findings.aa.issue, null);
  assert.strictEqual(p.index.findings.aa.status, 'open');
  assert.strictEqual(p.index.findings.aa.first_seen, T1);
  assert.strictEqual(p.index.findings.aa.fixed_at, undefined);
});

test('SCA findings for one package share one issue', () => {
  const found = [sca('p1', 'lodash'), sca('p2', 'lodash', { severity: 'medium' }), sca('p3', 'express')];
  const p = plan(empty, scan(found));
  assert.deepStrictEqual(p.actions.map((a) => [a.type, a.group, a.fingerprints]),
    [['open', `${REPO}|lodash`, ['p1', 'p2']], ['open', `${REPO}|express`, ['p3']]]);
});

test('a new member joins the open issue of its group and the issue is updated', () => {
  const idx = plan(empty, scan([sca('p1', 'lodash')]), T1).index;
  s.setIssue(idx, ['p1'], 20);
  const p = plan(idx, scan([sca('p1', 'lodash'), sca('p2', 'lodash', { severity: 'low' })]), T2);
  assert.deepStrictEqual(p.actions, [{ type: 'update', group: `${REPO}|lodash`, fingerprints: ['p1', 'p2'], issue: 20 }]);
  assert.strictEqual(p.index.findings.p2.issue, 20);
});

test('a group closes only when every member is fixed; one fixed member updates the issue', () => {
  const idx = plan(empty, scan([sca('p1', 'lodash'), sca('p2', 'lodash')]), T1).index;
  s.setIssue(idx, ['p1', 'p2'], 20);
  const one = plan(idx, scan([sca('p2', 'lodash')]), T2);
  assert.deepStrictEqual(one.actions.map((a) => [a.type, a.fingerprints]), [['update', ['p2']]]);
  const none = plan(one.index, scan([]), '2026-12-08T21:00:00Z');
  assert.deepStrictEqual(none.actions.map((a) => [a.type, a.issue, a.fingerprints]), [['close', 20, ['p2']]]);
});

test('mergeIndex keeps other repos from the fresh index and takes this repo from ours', () => {
  const fresh = { version: 1, findings: { x: { repo: 'acme/api', status: 'open' }, a: { repo: REPO, status: 'open', stale: true } } };
  const ours = { findings: { a: { repo: REPO, status: 'fixed' }, b: { repo: REPO, status: 'open' } } };
  const merged = s.mergeIndex(fresh, ours, REPO, T2);
  assert.deepStrictEqual(Object.keys(merged.findings), ['a', 'b', 'x']);
  assert.strictEqual(merged.findings.a.status, 'fixed');
  assert.strictEqual(merged.updated_at, T2);
  assert.strictEqual(merged.version, 1);
});

test('issue title and body: one finding, a package group, hidden meta', () => {
  const one = [finding('aa', { title: 'SQL injection' })];
  assert.strictEqual(s.issueTitle(one, REPO), '[vuln] SQL injection in acme/web');
  const group = [sca('p1', 'lodash'), sca('p2', 'lodash')];
  assert.strictEqual(s.issueTitle(group, REPO), '[vuln] lodash: 2 vulnerabilities in acme/web');
  const body = s.renderBody({ members: group, repo: REPO, runUrl: 'https://example.test/run/1' });
  assert.deepStrictEqual(parseMeta(body), { fingerprint: 'p1', fingerprints: ['p1', 'p2'], repo: REPO });
  assert.ok(body.includes('lodash@1.0.0'));
  assert.ok(body.includes('https://example.test/run/1'));
});

test('a secret issue says the value is not stored', () => {
  const leak = finding('ls', { tool: 'gitleaks', title: 'Hard-coded secret (generic-api-key)', message: 'gitleaks rule matched a secret.' });
  assert.ok(s.renderBody({ members: [leak], repo: REPO }).includes('Rotate the credential'));
});

// ---- run(): the I/O shell against a fake GitHub ----

function fakeGitHub({ issues = [], indexText = null } = {}) {
  const calls = [];
  const byNumber = new Map(issues.map((i) => [i.number, { ...i }]));
  let nextNumber = 100;
  const rest = {
    repos: {
      getContent: async () => {
        if (indexText === null) throw Object.assign(new Error('Not Found'), { status: 404 });
        return { data: { content: Buffer.from(indexText).toString('base64') } };
      },
    },
    issues: {
      listForRepo: Symbol('listForRepo'),
      create: async (p) => {
        calls.push(['create', p]);
        const issue = { number: nextNumber++, state: 'open', body: p.body, labels: p.labels };
        byNumber.set(issue.number, issue);
        return { data: issue };
      },
      get: async (p) => ({ data: byNumber.get(p.issue_number) }),
      update: async (p) => {
        calls.push(['update', p]);
        Object.assign(byNumber.get(p.issue_number), p.state ? { state: p.state } : {}, p.body ? { body: p.body } : {});
        return {};
      },
      createComment: async (p) => {
        calls.push(['comment', p]);
        return {};
      },
    },
  };
  const github = { rest, paginate: async (fn) => (fn === rest.issues.listForRepo ? [...byNumber.values()] : []) };
  return { github, calls, byNumber };
}

const logger = () => {
  const lines = [];
  return { lines, info: (m) => lines.push(m), warning: (m) => lines.push(`warning: ${m}`) };
};
const config = (extra = {}) => ({ apps: [{ name: 'shop', repos: [{ name: REPO }] }], policies: { mode: 'live' }, ...extra });

test('run: opens one issue with labels, stores its number in the written index', async () => {
  const gh = fakeGitHub();
  const writes = [];
  const writeData = async (args) => {
    const files = await args.build(async () => null);
    writes.push({ branch: args.branch, files });
  };
  const result = await s.run({ github: gh.github, repo: { owner: 'acme', repo: 'factory' }, config: config(), scan: scan([sca('p1', 'lodash'), sca('p2', 'lodash')]),
    runUrl: '', now: T2, core: logger(), deps: { writeData } });
  assert.strictEqual(result.opened, 1);
  const create = gh.calls.find((c) => c[0] === 'create')[1];
  assert.deepStrictEqual(create.labels, ['type:vuln', 'app:shop']);
  assert.strictEqual(create.title, '[vuln] lodash: 2 vulnerabilities in acme/web');
  assert.strictEqual(writes.length, 1);
  assert.strictEqual(writes[0].branch, 'factory-data');
  assert.strictEqual(writes[0].files[0].path, 'findings/index.json');
  const index = JSON.parse(writes[0].files[0].content);
  assert.deepStrictEqual([index.findings.p1.issue, index.findings.p2.issue], [100, 100]);
});

test('run: an open issue that already carries the meta is reused, not duplicated', async () => {
  const body = s.renderBody({ members: [finding('aa')], repo: REPO });
  const gh = fakeGitHub({ issues: [{ number: 7, state: 'open', body, labels: ['type:vuln'], user: { type: 'Bot', login: 'github-actions[bot]' } }] });
  const result = await s.run({ github: gh.github, repo: { owner: 'acme', repo: 'factory' }, config: config(), scan: scan([finding('aa')]),
    now: T2, core: logger(), deps: { writeData: async (a) => { await a.build(async () => null); } } });
  assert.strictEqual(result.opened, 0);
  assert.ok(!gh.calls.some((c) => c[0] === 'create'));
});

test('run: an issue with the meta that a person wrote is not reused', async () => {
  const body = s.renderBody({ members: [finding('aa')], repo: REPO });
  const gh = fakeGitHub({ issues: [{ number: 7, state: 'open', body, labels: ['type:vuln'], user: { type: 'User' } }] });
  const result = await s.run({ github: gh.github, repo: { owner: 'acme', repo: 'factory' }, config: config(), scan: scan([finding('aa')]),
    now: T2, core: logger(), deps: { writeData: async (a) => { await a.build(async () => null); } } });
  assert.strictEqual(result.opened, 1);
});

test('run: a fixed group gets a comment, stage released through set-status, and is closed', async () => {
  const idx = plan(empty, scan([finding('aa')]), T1).index;
  s.setIssue(idx, ['aa'], 7);
  const gh = fakeGitHub({ issues: [{ number: 7, state: 'open', body: '', labels: [] }], indexText: JSON.stringify(idx) });
  const statuses = [];
  const result = await s.run({ github: gh.github, repo: { owner: 'acme', repo: 'factory' }, config: config(), scan: scan([]),
    now: T2, core: logger(), deps: { writeData: async (a) => { await a.build(async () => JSON.stringify(idx)); }, applyStatus: async (a) => { statuses.push(a); } } });
  assert.strictEqual(result.closed, 1);
  assert.strictEqual(gh.calls.find((c) => c[0] === 'comment')[1].body, 'No longer reported by semgrep.');
  assert.deepStrictEqual([statuses[0].issue, statuses[0].stage], [7, 'released']);
  assert.deepStrictEqual(gh.calls.find((c) => c[0] === 'update')[1], { owner: 'acme', repo: 'factory', issue_number: 7, state: 'closed', state_reason: 'completed' });
});

test('run: an issue a person already closed is left alone', async () => {
  const idx = plan(empty, scan([finding('aa')]), T1).index;
  s.setIssue(idx, ['aa'], 7);
  const gh = fakeGitHub({ issues: [{ number: 7, state: 'closed', body: '', labels: [] }], indexText: JSON.stringify(idx) });
  const result = await s.run({ github: gh.github, repo: { owner: 'acme', repo: 'factory' }, config: config(), scan: scan([]),
    now: T2, core: logger(), deps: { writeData: async () => {}, applyStatus: async () => { throw new Error('must not run'); } } });
  assert.strictEqual(result.closed, 0);
  assert.strictEqual(gh.calls.length, 0);
});

test('run: paused mode writes nothing and only logs the plan', async () => {
  const gh = fakeGitHub();
  const core = logger();
  const result = await s.run({ github: gh.github, repo: { owner: 'acme', repo: 'factory' }, config: config({ policies: { mode: 'paused' } }),
    scan: scan([finding('aa')]), now: T2, core,
    deps: { writeData: async () => { throw new Error('must not write'); }, applyStatus: async () => { throw new Error('must not write'); } } });
  assert.strictEqual(gh.calls.length, 0);
  assert.strictEqual(result.opened, 0);
  assert.ok(core.lines.some((l) => l.includes('paused') && l.includes('Planned')));
  assert.ok(core.lines.some((l) => l.includes('would open')));
});

test('run: nothing known and nothing found leaves the index alone', async () => {
  const gh = fakeGitHub();
  await s.run({ github: gh.github, repo: { owner: 'acme', repo: 'factory' }, config: config(), scan: scan([]), now: T2, core: logger(),
    deps: { writeData: async () => { throw new Error('must not write'); } } });
});

test('run: a failing issue call is counted and the index is still written', async () => {
  const gh = fakeGitHub();
  gh.github.rest.issues.create = async () => { throw new Error('boom'); };
  let written = 0;
  const result = await s.run({ github: gh.github, repo: { owner: 'acme', repo: 'factory' }, config: config(), scan: scan([finding('aa')]), now: T2, core: logger(),
    deps: { writeData: async () => { written++; } } });
  assert.strictEqual(result.failures, 1);
  assert.strictEqual(written, 1);
});

test('run: extraLabels go on new issues and created lists their numbers (sensors)', async () => {
  const gh = fakeGitHub();
  const result = await s.run({ github: gh.github, repo: { owner: 'acme', repo: 'factory' }, config: config(), scan: scan([finding('aa')]), now: T2, core: logger(),
    extraLabels: ['source:sensor'], deps: { writeData: async (a) => { await a.build(async () => null); } } });
  assert.deepStrictEqual(gh.calls.find((c) => c[0] === 'create')[1].labels, ['type:vuln', 'source:sensor', 'app:shop']);
  assert.deepStrictEqual(result.created, [100]);
});

// ---- intake dispatch (issues opened by a bot do not trigger intake) ----

function dispatchGitHub({ failOn = [] } = {}) {
  const base = fakeGitHub();
  const dispatched = [];
  base.github.rest.repos.get = async () => ({ data: { default_branch: 'main' } });
  base.github.rest.actions = {
    createWorkflowDispatch: async (p) => {
      if (failOn.includes(p.inputs.issue_number)) throw new Error('no such workflow');
      dispatched.push(p);
    },
  };
  return { ...base, dispatched };
}
const FACTORY = { owner: 'acme', repo: 'factory' };

test('dispatchIntake starts the intake workflow on the default branch for each issue; a failure is counted', async () => {
  const gh = dispatchGitHub({ failOn: ['8'] });
  const core = logger();
  const failures = await s.dispatchIntake({ github: gh.github, repo: FACTORY, workflow: 'factory-intake.yml', numbers: [7, 8, 9], core });
  assert.strictEqual(failures, 1);
  assert.deepStrictEqual(gh.dispatched.map((d) => [d.workflow_id, d.ref, d.inputs]), [
    ['factory-intake.yml', 'main', { issue_number: '7' }],
    ['factory-intake.yml', 'main', { issue_number: '9' }],
  ]);
  assert.ok(core.lines.some((l) => l.includes('warning') && l.includes('#8')));
  const none = dispatchGitHub();
  none.github.rest.repos.get = async () => { throw new Error('must not be called'); };
  assert.strictEqual(await s.dispatchIntake({ github: none.github, repo: FACTORY, workflow: 'x.yml', numbers: [], core }), 0);
});

async function runMain(mode, { intake = 'factory-intake.yml' } = {}) {
  const fs = require('fs');
  const os = require('os');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scan-')), 'scan.json');
  fs.writeFileSync(file, JSON.stringify(scan([finding('aa')])));
  const saved = { ...process.env };
  Object.assign(process.env, { SCAN_JSON: file, CONFIG_JSON: JSON.stringify(config({ policies: { mode } })), RUN_URL: '' });
  if (intake) process.env.INTAKE_WORKFLOW = intake;
  else delete process.env.INTAKE_WORKFLOW;
  const gh = dispatchGitHub();
  const core = logger();
  core.setFailed = (m) => core.lines.push(`failed: ${m}`);
  try {
    await s.main({ github: gh.github, context: { repo: FACTORY }, core, deps: { writeData: async (a) => { await a.build(async () => null); } } });
  } finally {
    process.env = saved;
  }
  return { gh, core };
}

test('main: engine-scan starts intake for each issue the sync opened', async () => {
  const { gh, core } = await runMain('live');
  assert.deepStrictEqual(gh.dispatched.map((d) => d.inputs.issue_number), ['100']);
  assert.deepStrictEqual(core.lines.filter((l) => l.startsWith('failed')), []);
});

test('main: paused mode starts nothing', async () => {
  const { gh } = await runMain('paused');
  assert.deepStrictEqual(gh.dispatched, []);
});

test('main: without INTAKE_WORKFLOW nothing is dispatched (callers that do not ask for it)', async () => {
  const { gh } = await runMain('live', { intake: '' });
  assert.deepStrictEqual(gh.dispatched, []);
});
