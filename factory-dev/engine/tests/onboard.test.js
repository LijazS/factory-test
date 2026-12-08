'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const o = require(path.join(__dirname, '..', 'bundles', 'onboard', 'onboard.js'));

const REPO = { owner: 'acme', repo: 'web' };
const b64 = (s) => ({ encoding: 'base64', content: Buffer.from(s).toString('base64') });
const httpError = (status) => Object.assign(new Error('x'), { status });
const quiet = () => { const lines = []; return { lines, info: (m) => lines.push(m), setFailed: (m) => lines.push(`FAILED ${m}`) }; };

test('summariseRuns: counts success and failure, skips cancelled and skipped, remembers the newest', () => {
  const runs = [{ conclusion: 'cancelled' }, { conclusion: 'failure' }, { conclusion: 'success' }, { conclusion: 'timed_out' }, { conclusion: 'skipped' }, { conclusion: null }];
  assert.deepStrictEqual(o.summariseRuns(runs), { readable: true, success: 1, failure: 2, latest: 'failure' });
  assert.deepStrictEqual(o.summariseRuns([]), { readable: true, success: 0, failure: 0, latest: null });
});

test('appFilePath only accepts app names from factory.yml', () => {
  assert.strictEqual(o.appFilePath('shop-api'), 'onboarding/shop-api.json');
  for (const bad of ['../x', 'Shop', '', 'a/b', undefined]) assert.throws(() => o.appFilePath(bad), /app must match/, String(bad));
});

test('mergeAppFile: creates the file, replaces one repo, keeps the others, survives a broken file', () => {
  const r1 = { app: 'shop', repo: 'acme/web', status: 'ready' };
  const r2 = { app: 'shop', repo: 'acme/api', status: 'blocked' };
  const first = JSON.parse(o.mergeAppFile(null, r1, 'T1'));
  assert.deepStrictEqual(first, { version: 1, app: 'shop', updated_at: 'T1', repos: { 'acme/web': r1 } });
  const second = JSON.parse(o.mergeAppFile(JSON.stringify(first), r2, 'T2'));
  assert.deepStrictEqual(Object.keys(second.repos).sort(), ['acme/api', 'acme/web']);
  assert.strictEqual(second.updated_at, 'T2');
  const again = JSON.parse(o.mergeAppFile(JSON.stringify(second), { ...r1, status: 'attention' }, 'T3'));
  assert.strictEqual(again.repos['acme/web'].status, 'attention');
  assert.strictEqual(again.repos['acme/api'].status, 'blocked');
  assert.deepStrictEqual(Object.keys(JSON.parse(o.mergeAppFile('{not json', r1, 'T4')).repos), ['acme/web']);
  assert.ok(o.mergeAppFile(null, r1, 'T').endsWith('\n'));
});

function fakeGitHub(over = {}) {
  const s = {
    language: 'JavaScript', files: ['package.json', 'package-lock.json', '.github'], packageJson: '{"scripts":{"test":"jest"}}',
    runs: [{ conclusion: 'success' }, { conclusion: 'success' }, { conclusion: 'failure' }], runsError: 0,
    branchProtected: false, rules: [], rulesError: 0, branchError: 0, codeowners: null, ...over,
  };
  return {
    request: async () => { if (s.rulesError) throw httpError(s.rulesError); return { data: s.rules }; },
    rest: {
      repos: {
        get: async () => ({ data: { default_branch: 'main', private: true, archived: false, language: s.language } }),
        getContent: async ({ path: p }) => {
          if (p === '') return { data: s.files.map((name) => ({ name })) };
          if (p === 'package.json') return { data: b64(s.packageJson) };
          if (s.codeowners && p === s.codeowners.path) return { data: b64(s.codeowners.text) };
          throw httpError(404);
        },
        getBranch: async () => { if (s.branchError) throw httpError(s.branchError); return { data: { protected: s.branchProtected } }; },
      },
      actions: { listWorkflowRunsForRepo: async () => { if (s.runsError) throw httpError(s.runsError); return { data: { workflow_runs: s.runs } }; } },
    },
  };
}

test('gather: stack, CI history, protection and CODEOWNERS', async () => {
  const facts = await o.gather({ github: fakeGitHub({ codeowners: { path: '.github/CODEOWNERS', text: '* @acme/all' }, rules: [{ type: 'pull_request' }] }), repo: REPO, app: 'shop' });
  assert.deepStrictEqual(facts.stack, { stack: 'node', build: 'npm ci', test: 'npm test', lint: '' });
  assert.deepStrictEqual(facts.runs, { readable: true, success: 2, failure: 1, latest: 'success' });
  assert.deepStrictEqual(facts.protection, { readable: true, protected: true }, 'a ruleset counts');
  assert.deepStrictEqual(facts.codeowners, { found: true, path: '.github/CODEOWNERS' });
  assert.strictEqual(facts.app, 'shop');
  assert.strictEqual(facts.repo, 'acme/web');
});

test('gather: unreadable parts are marked, not guessed', async () => {
  const facts = await o.gather({ github: fakeGitHub({ runsError: 403, branchError: 403, rulesError: 403, files: [], language: null }), repo: REPO, app: 'shop' });
  assert.deepStrictEqual(facts.runs, { readable: false });
  assert.deepStrictEqual(facts.protection, { readable: false });
  assert.deepStrictEqual(facts.codeowners, { found: false });
  assert.strictEqual(facts.stack.stack, '');
});

test('gather: no rules access still reads the branch protected flag', async () => {
  const facts = await o.gather({ github: fakeGitHub({ rulesError: 403, branchProtected: true }), repo: REPO, app: 'shop' });
  assert.deepStrictEqual(facts.protection, { readable: true, protected: true });
});

// A tiny in-memory Git data API: enough for writeData.
function fakeGit(files = {}) {
  const state = { head: Object.keys(files).length ? 'h0' : null, files: { ...files }, commits: 0, blobs: {} };
  const github = {
    rest: {
      git: {
        getRef: async () => { if (!state.head) throw httpError(404); return { data: { object: { sha: state.head } } }; },
        getCommit: async () => ({ data: { tree: { sha: 't0' } } }),
        createBlob: async ({ content }) => { const id = `b${Object.keys(state.blobs).length}`; state.blobs[id] = Buffer.from(content, 'base64').toString(); return { data: { sha: id } }; },
        createTree: async ({ tree }) => { state.pending = tree.map((t) => [t.path, state.blobs[t.sha]]); return { data: { sha: 't1' } }; },
        createCommit: async () => ({ data: { sha: `c${++state.commits}` } }),
        updateRef: async ({ sha }) => { Object.assign(state.files, Object.fromEntries(state.pending)); state.head = sha; return { data: {} }; },
        createRef: async ({ sha }) => { Object.assign(state.files, Object.fromEntries(state.pending)); state.head = sha; return { data: {} }; },
      },
      repos: {
        getContent: async ({ path: p }) => { if (state.files[p] === undefined) throw httpError(404); return { data: b64(state.files[p]) }; },
      },
    },
  };
  return { github, state };
}

test('write: creates factory-data/onboarding/<app>.json, then merges the next repo into it', async () => {
  const git = fakeGit();
  const r1 = { app: 'shop', repo: 'acme/web', status: 'ready' };
  await o.write({ github: git.github, repo: { owner: 'acme', repo: 'factory' }, report: r1, now: 'T1', paused: false });
  assert.deepStrictEqual(Object.keys(JSON.parse(git.state.files['onboarding/shop.json']).repos), ['acme/web']);
  await o.write({ github: git.github, repo: { owner: 'acme', repo: 'factory' }, report: { ...r1, repo: 'acme/api' }, now: 'T2', paused: false });
  assert.deepStrictEqual(Object.keys(JSON.parse(git.state.files['onboarding/shop.json']).repos).sort(), ['acme/api', 'acme/web']);
  assert.strictEqual(git.state.commits, 2);
});

test('write: paused mode writes nothing', async () => {
  const git = fakeGit();
  await o.write({ github: git.github, repo: { owner: 'acme', repo: 'factory' }, report: { app: 'shop', repo: 'acme/web' }, now: 'T', paused: true });
  assert.strictEqual(git.state.commits, 0);
});

test('mainWrite: appends the summary, writes the file, and fails the run for a blocked repo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onboard-'));
  const report = { app: 'shop', repo: 'acme/web', status: 'blocked', secret_findings: [{ path: 'a.py' }] };
  fs.writeFileSync(path.join(dir, 'onboarding.json'), JSON.stringify(report));
  fs.writeFileSync(path.join(dir, 'summary.md'), '### Onboarding\n');
  const summaryFile = path.join(dir, 'step-summary.md');
  const git = fakeGit();
  const saved = { ...process.env };
  Object.assign(process.env, { OUTPUT_DIR: dir, GITHUB_STEP_SUMMARY: summaryFile, PAUSED: 'false' });
  const core = quiet();
  try {
    await o.mainWrite({ github: git.github, context: { repo: { owner: 'acme', repo: 'factory' } }, core });
  } finally {
    process.env = saved;
  }
  assert.match(fs.readFileSync(summaryFile, 'utf8'), /Onboarding/);
  assert.ok(git.state.files['onboarding/shop.json']);
  assert.ok(core.lines.some((l) => l.startsWith('FAILED') && l.includes('blocked')));
});

test('configRepoEntry and applyConfigStack: factory.yml wins field by field, the guess fills the rest', () => {
  const config = { apps: [{ name: 'shop', repos: [{ name: 'acme/api' }, { name: 'acme/web', stack: 'python', test: 'make test' }] }] };
  assert.strictEqual(o.configRepoEntry(config, 'acme/other'), null);
  assert.strictEqual(o.configRepoEntry(null, 'acme/web'), null);
  const guessed = { stack: 'javascript', build: 'npm ci', test: '', lint: 'npm run lint' };
  assert.deepStrictEqual(o.applyConfigStack(guessed, o.configRepoEntry(config, 'acme/web')), { stack: 'python', build: 'npm ci', test: 'make test', lint: 'npm run lint' });
  assert.deepStrictEqual(o.applyConfigStack(guessed, o.configRepoEntry(config, 'acme/api')), guessed);
  assert.deepStrictEqual(o.applyConfigStack(guessed, null), guessed);
});

test('parseConfig: unset or broken CONFIG_JSON means no config', () => {
  assert.strictEqual(o.parseConfig(undefined), null);
  assert.strictEqual(o.parseConfig('{nope'), null);
  assert.deepStrictEqual(o.parseConfig('{"apps":[]}'), { apps: [] });
});

test('gather: the repo entry in factory.yml sets stack and test; without config it guesses', async () => {
  const config = { apps: [{ name: 'shop', repos: [{ name: 'acme/web', stack: 'node', test: 'npm run test:ci' }] }] };
  const withConfig = await o.gather({ github: fakeGitHub({}), repo: REPO, app: 'shop', config });
  assert.strictEqual(withConfig.stack.stack, 'node');
  assert.strictEqual(withConfig.stack.test, 'npm run test:ci');
  const without = await o.gather({ github: fakeGitHub({ files: [], language: 'JavaScript' }), repo: REPO, app: 'shop' });
  assert.strictEqual(without.stack.test, '');
});
