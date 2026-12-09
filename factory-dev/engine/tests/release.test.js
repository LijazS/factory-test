'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rel = require(path.join(__dirname, '..', 'actions', 'release', 'release.js'));

const NOW = new Date('2026-12-08T10:30:45Z');
const FACTORY = 'acme/factory';
const config = (release = { method: 'tag' }, extra = {}) => ({
  apps: [{ name: 'shop', repos: [{ name: 'acme/shop' }, { name: 'acme/api' }], release }],
  ...extra,
});
const issue = (number, labels, meta = {}, o = {}) => ({
  number, title: `Item ${number}`, html_url: `https://github.com/${FACTORY}/issues/${number}`,
  labels: ['stage:ready-to-release', 'app:shop', ...labels], meta, ...o,
});

// ---- pure functions ----

test('releaseVersion is release-YYYYMMDD-HHMM in UTC', () => {
  assert.strictEqual(rel.releaseVersion(NOW), 'release-20261208-1030');
  assert.strictEqual(rel.releaseVersion(new Date('2026-01-02T03:04:00+02:00')), 'release-20260102-0104');
});

test('releaseTarget applies the defaults and checks the method', () => {
  const app = config().apps[0];
  assert.deepStrictEqual(rel.releaseTarget(app), { method: 'tag', repo: 'acme/shop', workflow: '', ref: '', environment: 'production' });
  const d = rel.releaseTarget({ ...app, release: { method: 'dispatch', repo: 'acme/api', workflow: 'deploy.yml', ref: 'main', environment: 'prod' } });
  assert.deepStrictEqual(d, { method: 'dispatch', repo: 'acme/api', workflow: 'deploy.yml', ref: 'main', environment: 'prod' });
  assert.throws(() => rel.releaseTarget({ name: 'x', repos: [] }), /no release config/);
  assert.throws(() => rel.releaseTarget({ ...app, release: { method: 'ftp' } }), /tag or dispatch/);
  assert.throws(() => rel.releaseTarget({ ...app, release: { method: 'dispatch' } }), /release.workflow/);
  assert.throws(() => rel.releaseTarget({ ...app, release: { method: 'dispatch', workflow: '../x.yml' } }), /release.workflow/);
  assert.throws(() => rel.releaseTarget({ ...app, release: { method: 'tag', repo: 'nope' } }), /owner\/name/);
});

test('parseIssueList accepts numbers and hash numbers, nothing else', () => {
  assert.deepStrictEqual(rel.parseIssueList('12, #15,12'), [12, 15]);
  assert.deepStrictEqual(rel.parseIssueList(''), []);
  assert.throws(() => rel.parseIssueList('12; rm'), /issue numbers/);
});

test('itemOf takes type, PR links and proof counts from the issue', () => {
  const item = rel.itemOf(issue(7, ['type:bug'], { prs: ['acme/shop#3', 4, 'junk'], proof: { pr: 'x', checks_passed: 3, checks_total: 4 } }), FACTORY);
  assert.deepStrictEqual(item, {
    number: 7, title: 'Item 7', type: 'bug', url: `https://github.com/${FACTORY}/issues/7`,
    prs: [{ ref: 'acme/shop#3', url: 'https://github.com/acme/shop/pull/3' }, { ref: 'acme/factory#4', url: 'https://github.com/acme/factory/pull/4' }],
    proof: { checks_passed: 3, checks_total: 4 },
  });
  const bare = rel.itemOf(issue(8, []), FACTORY);
  assert.strictEqual(bare.type, 'other');
  assert.strictEqual(bare.proof, null);
  assert.deepStrictEqual(bare.prs, []);
});

test('selectItems keeps ready items of the app, skips person-owned ones and reports missing asked-for numbers', () => {
  const issues = [
    issue(1, []),
    issue(2, ['stage:needs-human']),
    { ...issue(3, []), labels: ['stage:building', 'app:shop'] },
    { ...issue(4, []), labels: ['stage:ready-to-release', 'app:other'] },
    issue(5, []),
  ];
  const all = rel.selectItems(issues, { app: 'shop', config: config(), wanted: [], factoryRepo: FACTORY });
  assert.deepStrictEqual(all.items.map((i) => i.number), [1, 5]);
  assert.deepStrictEqual(all.skipped.map((s) => s.number), [2]);
  assert.match(all.skipped[0].reason, /stage:needs-human/);
  const some = rel.selectItems(issues, { app: 'shop', config: config(), wanted: [5, 3, 4], factoryRepo: FACTORY });
  assert.deepStrictEqual(some.items.map((i) => i.number), [5]);
  assert.deepStrictEqual(some.skipped.map((s) => s.number), [3, 4]);
});

test('selectItems: an issue without an app label belongs to the only app', () => {
  const noApp = { ...issue(1, []), labels: ['stage:ready-to-release'] };
  assert.strictEqual(rel.selectItems([noApp], { app: 'shop', config: config(), wanted: [], factoryRepo: FACTORY }).items.length, 1);
  const two = config();
  two.apps.push({ name: 'docs', repos: [{ name: 'acme/docs' }] });
  assert.strictEqual(rel.selectItems([noApp], { app: 'shop', config: two, wanted: [], factoryRepo: FACTORY }).items.length, 0);
});

test('approvers lists the people who approved, once', () => {
  const list = [{ state: 'approved', user: { login: 'ana' } }, { state: 'rejected', user: { login: 'bo' } }, { state: 'approved', user: { login: 'ana' } }, null];
  assert.deepStrictEqual(rel.approvers(list), ['ana']);
  assert.deepStrictEqual(rel.approvers(undefined), []);
});

test('buildRecord has the section 28 fields; prs and repos are listed once', () => {
  const items = [rel.itemOf(issue(1, [], { prs: ['acme/shop#3', 'acme/api#4'] }), FACTORY), rel.itemOf(issue(2, [], { prs: ['acme/shop#3'] }), FACTORY)];
  const record = rel.buildRecord({ version: 'release-1', app: 'shop', items, notes: '# n', approvedBy: ['ana'], createdAt: 't', runUrl: 'u', target: { method: 'tag' } });
  assert.deepStrictEqual(Object.keys(record), ['version', 'app', 'items', 'prs', 'notes', 'approved_by', 'created_at', 'run_url', 'target']);
  assert.deepStrictEqual(record.items, [1, 2]);
  assert.deepStrictEqual(record.prs, ['acme/shop#3', 'acme/api#4']);
  assert.deepStrictEqual(rel.changedRepos(items), ['acme/shop', 'acme/api']);
  assert.strictEqual(rel.recordPath('shop', 'release-1'), 'releases/shop/release-1.json');
});

// ---- step functions against a fake GitHub ----

function fakeGitHub({ issues, comments = {}, approvals = [], tagExists = false, approvalsFail = false }) {
  const calls = [];
  const notFound = () => Object.assign(new Error('Not Found'), { status: 404 });
  const data = { blobs: {}, trees: {}, commits: {}, refs: {} };
  let n = 0;
  const id = (k) => `${k}${++n}`;
  const rest = {
    issues: {
      listForRepo: () => 'listForRepo',
      listComments: (p) => p,
      get: async (p) => ({ data: issues.find((i) => i.number === p.issue_number) }),
      getLabel: async () => ({}),
      createLabel: async () => ({}),
      addLabels: async (p) => { calls.push(['addLabels', p.issue_number, p.labels]); },
      removeLabel: async (p) => { calls.push(['removeLabel', p.issue_number, p.name]); },
      createComment: async (p) => { calls.push(['createComment', p.issue_number, p.body]); },
      updateComment: async (p) => { calls.push(['updateComment', p.comment_id, p.body]); },
      update: async (p) => { calls.push(['close', p.issue_number, p.state, p.state_reason]); },
    },
    repos: {
      get: async () => ({ data: { default_branch: 'main' } }),
      getContent: async ({ path: p, ref }) => {
        const blob = data.trees[data.commits[ref].tree][p];
        if (!blob) throw notFound();
        return { data: { encoding: 'base64', content: Buffer.from(data.blobs[blob]).toString('base64') } };
      },
    },
    actions: { createWorkflowDispatch: async (p) => { calls.push(['dispatch', p.owner + '/' + p.repo, p.workflow_id, p.ref, p.inputs]); } },
    git: {
      getRef: async ({ ref }) => {
        if (ref === 'heads/main') return { data: { object: { sha: 'a'.repeat(40) } } };
        if (!data.refs[ref]) throw notFound();
        return { data: { object: { sha: data.refs[ref] } } };
      },
      createRef: async ({ ref, sha }) => {
        if (tagExists && ref.startsWith('refs/tags/')) throw Object.assign(new Error('Reference already exists'), { status: 422 });
        calls.push(['createRef', ref, sha]);
        data.refs[ref.replace('refs/', '')] = sha;
      },
      updateRef: async ({ ref, sha }) => { data.refs[ref] = sha; },
      getCommit: async ({ commit_sha }) => ({ data: { tree: { sha: data.commits[commit_sha].tree } } }),
      createBlob: async ({ content }) => { const s = id('b'); data.blobs[s] = Buffer.from(content, 'base64').toString('utf8'); return { data: { sha: s } }; },
      createTree: async ({ base_tree, tree }) => {
        const s = id('t');
        data.trees[s] = { ...(base_tree ? data.trees[base_tree] : {}) };
        for (const e of tree) data.trees[s][e.path] = e.sha;
        return { data: { sha: s } };
      },
      createCommit: async ({ tree, parents }) => { const s = id('c'); data.commits[s] = { tree, parents }; return { data: { sha: s } }; },
    },
  };
  const github = {
    rest,
    paginate: async (fn, p) => {
      if (fn === rest.issues.listForRepo) return issues.filter((i) => (i.labels || []).some((l) => (l.name || l) === p.labels)).map((i) => i);
      return comments[p.issue_number] || [];
    },
    request: async () => { if (approvalsFail) throw new Error('no access'); return { data: approvals }; },
  };
  const fileAt = (p) => {
    const tree = data.trees[data.commits[data.refs['heads/factory-data']].tree];
    return tree[p] ? data.blobs[tree[p]] : null;
  };
  return { github, calls, fileAt, data };
}

const raw = (number, labels, body = '') => ({ number, title: `Item ${number}`, html_url: `https://github.com/${FACTORY}/issues/${number}`, state: 'open', body, user: { type: 'Bot', login: 'github-actions[bot]' },
  labels: labels.map((name) => ({ name })) });
const statusComment = (meta) => ({ id: 9, user: { type: 'Bot', login: 'github-actions[bot]' }, body: `<!-- factory:status -->\n| | |\n\n<!-- factory:meta ${JSON.stringify(meta)} -->` });
const core = () => {
  const out = {}; const warnings = [];
  return { out, warnings, setOutput: (k, v) => { out[k] = v; }, warning: (m) => warnings.push(m), info: () => {} };
};
const context = { repo: { owner: 'acme', repo: 'factory' }, serverUrl: 'https://github.com', runId: 77, actor: 'ana' };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'release-test-'));

async function collected(gh, cfg = config(), extra = {}) {
  const dir = tmp();
  const c = core();
  await rel.collect({ github: gh.github, context, core: c, now: NOW, env: { APP: 'shop', ISSUES: '', CONFIG_JSON: JSON.stringify(cfg), PLAN_DIR: dir, ...extra } });
  return { dir, c };
}

const twoReady = () => fakeGitHub({
  issues: [raw(1, ['stage:ready-to-release', 'app:shop', 'type:feature']), raw(2, ['stage:ready-to-release', 'app:shop', 'type:bug']), raw(3, ['stage:building', 'app:shop'])],
  comments: { 1: [statusComment({ prs: ['acme/shop#3'], proof: { checks_passed: 4, checks_total: 4 } })], 2: [statusComment({ prs: ['acme/api#5'] })] },
  approvals: [{ state: 'approved', user: { login: 'ana' } }],
});

test('collect writes the plan and the bundle input and outputs the environment and version', async () => {
  const { dir, c } = await collected(twoReady(), config({ method: 'tag', environment: 'prod' }));
  assert.strictEqual(c.out.has_items, 'true');
  assert.strictEqual(c.out.environment, 'prod');
  assert.strictEqual(c.out.version, 'release-20261208-1030');
  const plan = JSON.parse(fs.readFileSync(path.join(dir, 'plan.json')));
  assert.deepStrictEqual(plan.items.map((i) => i.number), [1, 2]);
  assert.strictEqual(plan.items[0].type, 'feature');
  const input = JSON.parse(fs.readFileSync(path.join(dir, 'bundle-input.json')));
  assert.deepStrictEqual(Object.keys(input).sort(), ['app', 'config', 'items', 'run_url', 'version']);
  assert.strictEqual(input.run_url, 'https://github.com/acme/factory/actions/runs/77');
});

test('collect with nothing ready says so; a paused factory or an app without release config stops', async () => {
  const none = fakeGitHub({ issues: [raw(3, ['stage:building', 'app:shop'])] });
  const { c } = await collected(none);
  assert.strictEqual(c.out.has_items, 'false');
  assert.match(c.warnings.join(), /nothing to release/);
  await assert.rejects(collected(twoReady(), config({ method: 'tag' }, { policies: { mode: 'paused' } })), /paused/);
  const noRelease = config();
  delete noRelease.apps[0].release;
  await assert.rejects(collected(twoReady(), noRelease), /no release config/);
  await assert.rejects(collected(twoReady(), config(), { APP: 'nope' }), /not in factory.yml/);
});

test('collect honours the asked-for issue list and warns about the rest', async () => {
  const { c, dir } = await collected(twoReady(), config(), { ISSUES: '2, 3' });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'))).items.map((i) => i.number), [2]);
  assert.match(c.warnings.join(), /#3 is not an open ready-to-release/);
});

test('perform with method tag creates a lightweight tag at the head of the default branch', async () => {
  const gh = twoReady();
  const { dir } = await collected(gh);
  const c = core();
  await rel.perform({ github: gh.github, context, core: c, env: { PLAN_DIR: dir, CLIENT_IDENTITY: 'true' } });
  assert.deepStrictEqual(gh.calls.find((x) => x[0] === 'createRef'), ['createRef', 'refs/tags/release-20261208-1030', 'a'.repeat(40)]);
  assert.strictEqual(c.out.sha, 'a'.repeat(40));
});

test('perform with method dispatch sends only version and notes_url', async () => {
  const gh = twoReady();
  const { dir } = await collected(gh, config({ method: 'dispatch', workflow: 'deploy.yml', ref: 'release', repo: 'acme/api' }));
  await rel.perform({ github: gh.github, context, core: core(), env: { PLAN_DIR: dir, CLIENT_IDENTITY: 'true' } });
  const d = gh.calls.find((x) => x[0] === 'dispatch');
  assert.deepStrictEqual(d.slice(1, 4), ['acme/api', 'deploy.yml', 'release']);
  assert.deepStrictEqual(d[4], { version: 'release-20261208-1030', notes_url: 'https://github.com/acme/factory/blob/factory-data/releases/shop/release-20261208-1030.json' });
});

test('perform: another repo without the App is refused, an existing tag fails clearly', async () => {
  const gh = twoReady();
  const { dir } = await collected(gh);
  await assert.rejects(rel.perform({ github: gh.github, context, core: core(), env: { PLAN_DIR: dir, CLIENT_IDENTITY: 'false' } }), /No client identity/);
  const exists = fakeGitHub({ issues: [], tagExists: true });
  await assert.rejects(rel.perform({ github: exists.github, context, core: core(), env: { PLAN_DIR: dir, CLIENT_IDENTITY: 'true' } }), /already exists/);
});

async function finished(gh, { cfg, sha = 'a'.repeat(40) } = {}) {
  const { dir } = await collected(gh, cfg);
  fs.writeFileSync(path.join(dir, 'notes.md'), '# shop notes\n');
  const c = core();
  await rel.finish({ github: gh.github, context, core: c, now: NOW, env: { PLAN_DIR: dir, SHA: sha } });
  return c;
}

test('finish writes the release record and activity, releases and closes the items, and starts the scan', async () => {
  const gh = twoReady();
  const c = await finished(gh);
  const record = JSON.parse(gh.fileAt('releases/shop/release-20261208-1030.json'));
  assert.strictEqual(record.version, 'release-20261208-1030');
  assert.deepStrictEqual(record.items, [1, 2]);
  assert.deepStrictEqual(record.prs, ['acme/shop#3', 'acme/api#5']);
  assert.deepStrictEqual(record.approved_by, ['ana']);
  assert.strictEqual(record.notes, '# shop notes\n');
  assert.strictEqual(record.run_url, 'https://github.com/acme/factory/actions/runs/77');
  assert.strictEqual(record.target.sha, 'a'.repeat(40));
  const lines = gh.fileAt('activity/2026-12.jsonl').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(lines.map((l) => [l.issue, l.event, l.stage_from, l.stage_to, l.actor]), [[1, 'released', 'ready-to-release', 'released', 'ana'], [2, 'released', 'ready-to-release', 'released', 'ana']]);
  assert.deepStrictEqual(gh.calls.filter((x) => x[0] === 'close').map((x) => x.slice(1)), [[1, 'closed', 'completed'], [2, 'closed', 'completed']]);
  assert.ok(gh.calls.some((x) => x[0] === 'addLabels' && x[1] === 1 && x[2].includes('stage:released')));
  const scan = gh.calls.filter((x) => x[0] === 'dispatch');
  assert.deepStrictEqual(scan.map((x) => [x[2], x[3], x[4]]), [['factory-scan.yml', 'main', { repo: 'acme/shop,acme/api' }]]);
  assert.strictEqual(c.out.released, '2');
});

test('finish leaves out items that moved since collect, and reruns a released pen-test PoC', async () => {
  const fp = 'ab12cd34ef56ab12';
  const gh = fakeGitHub({
    issues: [raw(1, ['stage:ready-to-release', 'app:shop', 'type:pentest'], `<!-- factory:meta {"fingerprint":"${fp}"} -->`), raw(2, ['stage:ready-to-release', 'app:shop'])],
    comments: { 1: [statusComment({ prs: ['acme/shop#3'] })], 2: [statusComment({ prs: ['acme/shop#4'] })] },
  });
  const { dir } = await collected(gh);
  fs.writeFileSync(path.join(dir, 'notes.md'), 'n');
  gh.github.rest.issues.get = async (p) => ({ data: p.issue_number === 2 ? { ...raw(2, ['stage:building', 'app:shop']) } : raw(1, ['stage:ready-to-release', 'app:shop', 'type:pentest'], `<!-- factory:meta {"fingerprint":"${fp}"} -->`) });
  const c = core();
  await rel.finish({ github: gh.github, context, core: c, now: NOW, env: { PLAN_DIR: dir } });
  assert.deepStrictEqual(JSON.parse(gh.fileAt('releases/shop/release-20261208-1030.json')).items, [1]);
  assert.match(c.warnings.join(), /#2 is no longer/);
  assert.deepStrictEqual(gh.calls.filter((x) => x[0] === 'close').map((x) => x[1]), [1]);
  const rerun = gh.calls.find((x) => x[0] === 'dispatch' && x[2] === 'factory-pentest.yml');
  assert.deepStrictEqual(rerun[4], { mode: 'rerun', finding: fp });
});

test('finish: unreadable approvals and a failed dispatch only warn; a failing item is reported after the record is written', async () => {
  const gh = twoReady();
  gh.github.request = async () => { throw new Error('no access'); };
  gh.github.rest.actions.createWorkflowDispatch = async () => { throw new Error('boom'); };
  const c = await finished(gh);
  assert.match(c.warnings.join(), /who approved/);
  assert.match(c.warnings.join(), /Could not dispatch factory-scan.yml: boom/);
  assert.deepStrictEqual(JSON.parse(gh.fileAt('releases/shop/release-20261208-1030.json')).approved_by, []);

  const bad = twoReady();
  const real = bad.github.rest.issues.update;
  bad.github.rest.issues.update = async (p) => { if (p.issue_number === 1) throw new Error('locked'); return real(p); };
  await assert.rejects(finished(bad), /recorded, but 1 item\(s\) were not moved.*#1: locked/);
  assert.ok(bad.fileAt('releases/shop/release-20261208-1030.json'));
  assert.deepStrictEqual(bad.calls.filter((x) => x[0] === 'close').map((x) => x[1]), [2]);
});

test('recheck keeps only items that are still ready and fails when none is left', async () => {
  const gh = twoReady();
  const { dir } = await collected(gh);
  const real = gh.github.rest.issues.get;
  gh.github.rest.issues.get = async (p) => (p.issue_number === 2 ? { data: { ...raw(2, ['stage:released', 'app:shop']), state: 'closed' } } : real(p));
  const c = core();
  await rel.recheck({ github: gh.github, context, core: c, env: { PLAN_DIR: dir } });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'))).items.map((i) => i.number), [1]);
  assert.strictEqual(c.out.count, '1');
  assert.match(c.warnings.join(), /#2 is no longer/);
  gh.github.rest.issues.get = async () => ({ data: raw(1, ['stage:building']) });
  await assert.rejects(rel.recheck({ github: gh.github, context, core: core(), env: { PLAN_DIR: dir } }), /nothing was released/);
});
