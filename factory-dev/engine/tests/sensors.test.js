'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const s = require(path.join(__dirname, '..', 'actions', 'sensors', 'sensors.js'));
const { parseMeta } = require(path.join(__dirname, '..', 'actions', 'set-status', 'set_status.js'));

const NOW = new Date().toISOString(); // main() reads the clock itself, so the fixtures follow it
const mins = (n) => new Date(Date.parse(NOW) - n * 60000).toISOString();
const REPO = 'acme/web';
const FACTORY = { owner: 'acme', repo: 'factory' };

let nextId = 1000;
const run = (file, conclusion, o = {}) => {
  const id = o.id || nextId++;
  return {
    id, path: `.github/workflows/${file}`, conclusion, status: 'completed', event: 'push', head_branch: 'main', head_sha: o.sha || `sha${id}`,
    head_commit: { message: 'Fix the thing\n\nlong text' }, html_url: `https://example.test/runs/${id}`, created_at: mins(30), updated_at: mins(o.ago || 20), ...o,
  };
};
const issue = (number, meta, o = {}) => ({ number, user: { type: 'Bot', login: 'github-actions[bot]' }, body: `body\n<!-- factory:meta ${JSON.stringify({ sensor: 'failed-runs', repo: REPO, workflow: 'ci.yml', run_id: 1, head_sha: 'old', ...meta })} -->`, labels: ['type:bug', 'source:sensor', 'stage:intake'], ...o });
const withMeta = (i) => ({ ...i, meta: parseMeta(i.body) });
const plan = (runs, issues = []) => s.planFailedRuns({ runs, issues: issues.map(withMeta), now: NOW });
const kinds = (actions) => actions.map((a) => `${a.type}:${a.workflow}`);

// ---- targets and runner ----

const cfg = (apps, extra = {}) => ({ apps, ...extra });
const app = (name, sensors, repos) => ({ name, sensors, repos: repos.map((r) => ({ name: r })) });

test('planTargets: sensors are opt-in per app and per kind', () => {
  const t = s.planTargets(cfg([app('a', ['alerts'], ['acme/web']), app('b', ['failed-runs'], ['acme/api']), app('c', undefined, ['acme/off']), app('d', [], ['acme/off2'])]), { factory: 'acme/factory', hasClient: true });
  assert.deepStrictEqual(t.alerts, [{ app: 'a', repo: 'acme/web' }]);
  assert.deepStrictEqual(t.failedRuns, [{ app: 'b', repo: 'acme/api' }]);
  assert.deepStrictEqual(t.skipped, []);
});

test('planTargets: both sensors on one repo, and a repo shared by two apps is polled once', () => {
  const t = s.planTargets(cfg([app('a', ['alerts', 'failed-runs'], ['acme/web']), app('b', ['alerts'], ['acme/web'])]), { factory: 'acme/factory', hasClient: true });
  assert.deepStrictEqual(t.alerts, [{ app: 'a', repo: 'acme/web' }]);
  assert.deepStrictEqual(t.failedRuns, [{ app: 'a', repo: 'acme/web' }]);
});

test('planTargets: without the App only the factory repo is polled; other owners are skipped', () => {
  const apps = [app('a', ['alerts'], ['acme/factory', 'acme/web', 'other/lib'])];
  const noApp = s.planTargets(cfg(apps), { factory: 'acme/factory', hasClient: false });
  assert.deepStrictEqual(noApp.alerts.map((x) => x.repo), ['acme/factory']);
  assert.deepStrictEqual(noApp.skipped.map((x) => x.repo), ['acme/web', 'other/lib']);
  const withApp = s.planTargets(cfg(apps), { factory: 'acme/factory', hasClient: true });
  assert.deepStrictEqual(withApp.alerts.map((x) => x.repo), ['acme/factory', 'acme/web']);
  assert.deepStrictEqual(withApp.skipped, [{ repo: 'other/lib', why: 'not in the factory repo owner' }]);
});

test('runnerFor: runners.verify, default ubuntu-latest, CodeBuild gets the run id', () => {
  assert.strictEqual(s.runnerFor({}), 'ubuntu-latest');
  assert.strictEqual(s.runnerFor({ runners: { verify: 'factory-verify' } }), 'factory-verify');
  assert.strictEqual(s.runnerFor({ runners: { verify: 'codebuild-proj' } }, { GITHUB_RUN_ID: '9', GITHUB_RUN_ATTEMPT: '2' }), 'codebuild-proj-9-2');
});

// ---- failed-runs decisions ----

test('a new failure opens one issue per workflow file, using the newest failing run', () => {
  const a = run('ci.yml', 'failure', { id: 10 });
  const b = run('ci.yml', 'failure', { id: 12 });
  const c = run('deploy.yml', 'failure', { id: 11 });
  const actions = plan([a, b, c]);
  assert.deepStrictEqual(kinds(actions), ['open:ci.yml', 'open:deploy.yml']);
  assert.strictEqual(actions[0].run.id, 12);
});

test('the factory\'s own factory-* and engine-* workflows are ignored', () => {
  assert.deepStrictEqual(plan([run('factory-build.yml', 'failure'), run('engine-scan.yml', 'failure'), run('factory-ci.yml', 'failure')]), []);
  assert.deepStrictEqual(kinds(plan([run('my-factory-tests.yml', 'failure')])), ['open:my-factory-tests.yml']);
});

test('only runs completed in the last 2 hours count; other conclusions and pull_request runs are ignored', () => {
  assert.deepStrictEqual(plan([run('ci.yml', 'failure', { ago: 121 })]), []);
  assert.deepStrictEqual(kinds(plan([run('ci.yml', 'failure', { ago: 119 })])), ['open:ci.yml']);
  assert.deepStrictEqual(plan([run('ci.yml', 'cancelled'), run('ci.yml', 'timed_out'), run('ci.yml', 'skipped')]), []);
  assert.deepStrictEqual(plan([run('ci.yml', 'failure', { event: 'pull_request' })]), []);
});

test('the workflow path may carry a ref suffix', () => {
  assert.strictEqual(s.workflowFile({ path: '.github/workflows/ci.yml@refs/heads/main' }), 'ci.yml');
  assert.deepStrictEqual(kinds(plan([run('ci.yml', 'failure', { path: '.github/workflows/ci.yml@refs/heads/main' })])), ['open:ci.yml']);
});

test('an open issue gets a comment only when head_sha changed', () => {
  const open = issue(5, { head_sha: 'abc' });
  assert.deepStrictEqual(plan([run('ci.yml', 'failure', { id: 20, sha: 'abc' })], [open]), []);
  const actions = plan([run('ci.yml', 'failure', { id: 21, sha: 'def' })], [open]);
  assert.deepStrictEqual(kinds(actions), ['comment:ci.yml']);
  assert.strictEqual(actions[0].issue.number, 5);
});

test('one issue per repo and workflow: another workflow still opens its own', () => {
  const actions = plan([run('ci.yml', 'failure', { sha: 'old' }), run('lint.yml', 'failure')], [issue(5, { head_sha: 'old' })]);
  assert.deepStrictEqual(kinds(actions), ['open:lint.yml']);
});

test('a later successful run is a pass for the open issue', () => {
  const actions = plan([run('ci.yml', 'success', { id: 30 }), run('ci.yml', 'failure', { id: 25 })], [issue(5, { run_id: 24 })]);
  assert.deepStrictEqual(kinds(actions), ['pass:ci.yml']);
  assert.strictEqual(actions[0].run.id, 30);
});

test('a success older than the recorded failure, or with no open issue, does nothing', () => {
  assert.deepStrictEqual(plan([run('ci.yml', 'success', { id: 3 })], [issue(5, { run_id: 4 })]), []);
  assert.deepStrictEqual(plan([run('ci.yml', 'success')]), []);
});

test('the newest run decides: a failure after a success is not a pass', () => {
  const actions = plan([run('ci.yml', 'success', { id: 30 }), run('ci.yml', 'failure', { id: 31, sha: 'new' })], [issue(5, { run_id: 24 })]);
  assert.deepStrictEqual(kinds(actions), ['comment:ci.yml']);
});

test('passing is commented once; again only after a newer failure', () => {
  const done = issue(5, { run_id: 24, passed_run_id: 30 });
  assert.deepStrictEqual(plan([run('ci.yml', 'success', { id: 32 })], [done]), []);
  const again = plan([run('ci.yml', 'success', { id: 40 }), run('ci.yml', 'failure', { id: 35, sha: 'x' })], [done]);
  assert.deepStrictEqual(kinds(again), ['pass:ci.yml']);
});

test('canClose: stage intake or fixing with no factory PR', () => {
  assert.strictEqual(s.canClose({ labels: ['stage:intake'], prs: [] }), true);
  assert.strictEqual(s.canClose({ labels: ['type:bug'], prs: [] }), true, 'no stage label yet counts as intake');
  assert.strictEqual(s.canClose({ labels: ['stage:fixing'], prs: undefined }), true);
  assert.strictEqual(s.canClose({ labels: ['stage:fixing', 'stage:needs-human'], prs: [] }), true, 'overlays are not stages');
  assert.strictEqual(s.canClose({ labels: ['stage:fixing'], prs: ['acme/web#4'] }), false);
  for (const stage of ['spec-drafting', 'building', 'code-review', 'deploying', 'released']) {
    assert.strictEqual(s.canClose({ labels: [`stage:${stage}`], prs: [] }), false, stage);
  }
});

test('issue title, body and meta', () => {
  const r = run('ci.yml', 'failure', { id: 77, sha: '1234567890abc' });
  assert.strictEqual(s.failedRunTitle({ workflow: 'ci.yml', branch: 'main', repo: REPO }), '[ci] ci.yml failing on main in acme/web');
  const body = s.failedRunBody({ run: r, repo: REPO, workflow: 'ci.yml', jobs: ['build', 'test (node 22)'] });
  assert.ok(body.includes('https://example.test/runs/77'));
  assert.ok(body.includes('`build`, `test (node 22)`'));
  assert.ok(body.includes('`1234567` Fix the thing'));
  assert.deepStrictEqual(parseMeta(body), { sensor: 'failed-runs', repo: REPO, workflow: 'ci.yml', run_id: 77, head_sha: '1234567890abc' });
  assert.ok(s.failedRunBody({ run: r, repo: REPO, workflow: 'ci.yml', jobs: [] }).includes('not available'));
});

test('replaceMeta swaps the hidden meta line and keeps the text', () => {
  const body = s.failedRunBody({ run: run('ci.yml', 'failure', { id: 1 }), repo: REPO, workflow: 'ci.yml', jobs: [] });
  const next = s.replaceMeta(body, { sensor: 'failed-runs', run_id: 2 });
  assert.deepStrictEqual(parseMeta(next), { sensor: 'failed-runs', run_id: 2 });
  assert.ok(next.startsWith('The workflow `ci.yml` failed'));
  assert.deepStrictEqual(parseMeta(s.replaceMeta('no meta', { a: 1 })), { a: 1 });
});

// ---- failed-runs shell against fakes ----

const logger = () => {
  const lines = [];
  return { lines, info: (m) => lines.push(m), warning: (m) => lines.push(`warning: ${m}`), setFailed: (m) => lines.push(`failed: ${m}`) };
};

function fakeGitHub({ issues = [], comments = [] } = {}) {
  const calls = [];
  const labels = new Set();
  const rest = {
    repos: { get: async () => ({ data: { default_branch: 'main' } }) },
    actions: { createWorkflowDispatch: async (p) => { calls.push(['dispatch', p]); } },
    issues: {
      listForRepo: Symbol('listForRepo'),
      listComments: Symbol('listComments'),
      getLabel: async ({ name }) => { if (!labels.has(name)) throw Object.assign(new Error('Not Found'), { status: 404 }); return {}; },
      createLabel: async (p) => { calls.push(['createLabel', p]); labels.add(p.name); },
      create: async (p) => { calls.push(['create', p]); return { data: { number: 200 } }; },
      createComment: async (p) => { calls.push(['comment', p]); return {}; },
      update: async (p) => { calls.push(['update', p]); return {}; },
    },
  };
  const github = { rest, paginate: async (fn) => (fn === rest.issues.listForRepo ? issues : fn === rest.issues.listComments ? comments : []) };
  return { github, calls };
}

// Fetch fake: GET <api>/repos/<repo>, .../actions/runs?...status=failure|success, .../jobs.
function fakeFetch({ branch = 'main', failure = [], success = [], jobs = [], status = {} } = {}) {
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    const reply = (data, code = 200) => ({ status: status[code] || code, json: async () => data });
    if (url.includes('/contents/')) return status.contents ? reply(null, status.contents) : reply({ name: 'ci.yml' });
    if (url.includes('/jobs')) return reply({ jobs });
    if (url.includes('status=failure')) return status.runs ? reply(null, status.runs) : reply({ workflow_runs: failure });
    if (url.includes('status=success')) return reply({ workflow_runs: success });
    return status.repo ? reply(null, status.repo) : reply({ default_branch: branch });
  };
  return { fetchFn, urls };
}

const issueFromGitHub = (i) => ({ number: i.number, body: i.body, labels: i.labels });
const base = { repo: FACTORY, config: {}, targets: [{ app: 'shop', repo: REPO }], readToken: 't', now: NOW };

test('runFailedRuns opens an issue with source:sensor, type:bug and app labels, and returns it for intake', async () => {
  const gh = fakeGitHub();
  const f = fakeFetch({ failure: [run('ci.yml', 'failure', { id: 50, sha: 'cafe123456' })], jobs: [{ name: 'build', conclusion: 'failure' }, { name: 'lint', conclusion: 'success' }] });
  const res = await s.runFailedRuns({ ...base, github: gh.github, core: logger(), paused: false, deps: { fetch: f.fetchFn } });
  assert.deepStrictEqual([res.opened, res.created], [1, [200]]);
  const create = gh.calls.find((c) => c[0] === 'create')[1];
  assert.deepStrictEqual(create.labels, ['type:bug', 'source:sensor', 'app:shop']);
  assert.strictEqual(create.title, '[ci] ci.yml failing on main in acme/web');
  assert.ok(create.body.includes('`build`') && !create.body.includes('`lint`'));
  assert.strictEqual(parseMeta(create.body).head_sha, 'cafe123456');
  const made = gh.calls.filter((c) => c[0] === 'createLabel').map((c) => c[1].name);
  assert.deepStrictEqual(made, ['type:bug', 'source:sensor', 'app:shop']);
  assert.ok(f.urls.some((u) => u.includes('branch=main')));
});

test('runFailedRuns: a new commit comments and moves the meta; the same commit does nothing', async () => {
  const open = issue(5, { head_sha: 'abc', run_id: 10 });
  const gh = fakeGitHub({ issues: [open] });
  const f = fakeFetch({ failure: [run('ci.yml', 'failure', { id: 51, sha: 'def4567' })] });
  const res = await s.runFailedRuns({ ...base, github: gh.github, core: logger(), paused: false, deps: { fetch: f.fetchFn } });
  assert.strictEqual(res.commented, 1);
  const comment = gh.calls.find((c) => c[0] === 'comment')[1];
  assert.strictEqual(comment.issue_number, 5);
  assert.ok(comment.body.includes('https://example.test/runs/51'));
  const update = gh.calls.find((c) => c[0] === 'update')[1];
  assert.deepStrictEqual([parseMeta(update.body).head_sha, parseMeta(update.body).run_id], ['def4567', 51]);

  const same = fakeGitHub({ issues: [issue(5, { head_sha: 'def4567', run_id: 51 })] });
  await s.runFailedRuns({ ...base, github: same.github, core: logger(), paused: false, deps: { fetch: f.fetchFn } });
  assert.deepStrictEqual(same.calls, []);
});

test('runFailedRuns: passing again comments and closes an issue still in intake without a factory PR', async () => {
  const gh = fakeGitHub({ issues: [issue(5, { run_id: 10 })] });
  const f = fakeFetch({ success: [run('ci.yml', 'success', { id: 60 })] });
  const statuses = [];
  const res = await s.runFailedRuns({ ...base, github: gh.github, core: logger(), paused: false, deps: { fetch: f.fetchFn, applyStatus: async (a) => { statuses.push(a); } } });
  assert.deepStrictEqual([res.passed, res.closed], [1, 1]);
  assert.ok(gh.calls.find((c) => c[0] === 'comment')[1].body.startsWith('Passing again in https://example.test/runs/60'));
  assert.deepStrictEqual([statuses[0].issue, statuses[0].stage], [5, 'intake']); // the stage is kept, never "released"
  assert.ok(statuses[0].message.includes('Closed by the sensor'));
  assert.ok(!statuses[0].message.includes('Passing again in')); // the comment says that once
  assert.deepStrictEqual(gh.calls.find((c) => c[0] === 'update')[1], { ...FACTORY, issue_number: 5, state: 'closed', state_reason: 'completed' });
});

test('runFailedRuns: closing keeps the needs-human explanation in the status text', async () => {
  const statusComment = { user: { type: 'Bot', login: 'github-actions[bot]' }, body: '<!-- factory:status -->\n| | |\n|---|---|\n| Stage | `fixing` |\n\nNeeds a person: check(s) failed: repo_commands.\n\n<!-- factory:meta {} -->' };
  const gh = fakeGitHub({ issues: [issue(5, { run_id: 10 }, { labels: ['type:bug', 'source:sensor', 'stage:fixing', 'stage:needs-human'] })], comments: [statusComment] });
  const f = fakeFetch({ success: [run('ci.yml', 'success', { id: 60 })] });
  const statuses = [];
  await s.runFailedRuns({ ...base, github: gh.github, core: logger(), paused: false, deps: { fetch: f.fetchFn, applyStatus: async (a) => { statuses.push(a); } } });
  assert.strictEqual(statuses[0].stage, 'fixing');
  assert.ok(statuses[0].message.startsWith('Needs a person: check(s) failed: repo_commands.'));
  assert.ok(statuses[0].message.endsWith('Closed by the sensor: the workflow is passing again.'));
});

test('runFailedRuns: an open issue whose workflow file is gone gets "workflow removed" and is closed', async () => {
  const gh = fakeGitHub({ issues: [issue(5, { run_id: 10 })] });
  const f = fakeFetch({ status: { contents: 404 } });
  const statuses = [];
  const res = await s.runFailedRuns({ ...base, github: gh.github, core: logger(), paused: false, deps: { fetch: f.fetchFn, applyStatus: async (a) => { statuses.push(a); } } });
  assert.deepStrictEqual([res.removed, res.closed], [1, 1]);
  assert.ok(gh.calls.find((c) => c[0] === 'comment')[1].body.startsWith('Workflow removed'));
  assert.strictEqual(gh.calls.find((c) => c[0] === 'update')[1].state_reason, 'not_planned');
  assert.ok(f.urls.some((u) => u.includes('/contents/.github/workflows/ci.yml?ref=main')));
});

test('runFailedRuns: a workflow file that exists, or an API error, leaves the issue alone', async () => {
  for (const code of [200, 500]) {
    const gh = fakeGitHub({ issues: [issue(5, { head_sha: 'same', run_id: 10 })] });
    const f = fakeFetch({ failure: [run('ci.yml', 'failure', { id: 51, sha: 'same' })], status: code === 500 ? { contents: 500 } : {} });
    await s.runFailedRuns({ ...base, github: gh.github, core: logger(), paused: false, deps: { fetch: f.fetchFn } });
    assert.deepStrictEqual(gh.calls, []);
  }
});

test('runFailedRuns: passing again leaves an issue open when a factory PR exists, and says so once', async () => {
  const statusComment = { user: { type: 'Bot', login: 'github-actions[bot]' }, body: `<!-- factory:status -->\n| Stage | \`code-review\` |\n<!-- factory:meta ${JSON.stringify({ prs: ['acme/web#9'] })} -->` };
  const gh = fakeGitHub({ issues: [issue(5, { run_id: 10 }, { labels: ['type:bug', 'source:sensor', 'stage:code-review'] })], comments: [statusComment] });
  const f = fakeFetch({ success: [run('ci.yml', 'success', { id: 60 })] });
  const res = await s.runFailedRuns({ ...base, github: gh.github, core: logger(), paused: false, deps: { fetch: f.fetchFn, applyStatus: async () => { throw new Error('must not close'); } } });
  assert.deepStrictEqual([res.passed, res.closed], [1, 0]);
  assert.ok(gh.calls.some((c) => c[0] === 'comment'));
  assert.ok(!gh.calls.some((c) => c[0] === 'update' && c[1].state));
  assert.strictEqual(parseMeta(gh.calls.find((c) => c[0] === 'update')[1].body).passed_run_id, 60);

  // Next hour, same state: nothing more is posted.
  const again = fakeGitHub({ issues: [{ ...issue(5, { run_id: 10, passed_run_id: 60 }), labels: ['stage:code-review'] }], comments: [statusComment] });
  await s.runFailedRuns({ ...base, github: again.github, core: logger(), paused: false, deps: { fetch: f.fetchFn } });
  assert.deepStrictEqual(again.calls, []);
});

test('runFailedRuns: paused mode only logs; it still reads', async () => {
  const gh = fakeGitHub();
  const core = logger();
  const f = fakeFetch({ failure: [run('ci.yml', 'failure')] });
  const res = await s.runFailedRuns({ ...base, github: gh.github, core, paused: true, deps: { fetch: f.fetchFn } });
  assert.deepStrictEqual(gh.calls, []);
  assert.strictEqual(res.opened, 0);
  assert.ok(core.lines.some((l) => l.includes('would open ci.yml')));
});

test('runFailedRuns: a 403 or 404 logs "The token lacks permission" once and skips the repo', async () => {
  const gh = fakeGitHub();
  const core = logger();
  const targets = [{ app: 'shop', repo: 'acme/a' }, { app: 'shop', repo: 'acme/b' }];
  for (const code of [403, 404]) {
    core.lines.length = 0;
    const f = fakeFetch({ status: { runs: code } });
    const res = await s.runFailedRuns({ ...base, targets, github: gh.github, core, paused: false, deps: { fetch: f.fetchFn } });
    assert.strictEqual(res.opened, 0);
    assert.strictEqual(core.lines.filter((l) => l.includes('The token lacks permission for workflow runs')).length, 1);
  }
  assert.deepStrictEqual(gh.calls, []);
});

// ---- alerts shell against fakes ----

test('runAlerts hands each repo to sync.run with source:sensor, and keeps the created issues', async () => {
  const calls = [];
  const deps = {
    normalise: ({ repo }) => ({ scan: { repo, tools_ok: ['dependabot'], findings: [] }, missing: [] }),
    sync: async (a) => { calls.push(a); return { opened: 1, closed: 0, failures: 0, created: [a.scan.repo === REPO ? 7 : 8] }; },
  };
  const targets = [{ app: 'shop', repo: REPO }, { app: 'shop', repo: 'acme/api' }];
  const res = await s.runAlerts({ github: {}, repo: FACTORY, config: { policies: { mode: 'paused' } }, targets, readToken: 't', runUrl: 'u', tmp: '/tmp/x', core: logger(), deps });
  assert.deepStrictEqual(calls.map((c) => c.extraLabels), [['source:sensor'], ['source:sensor']]);
  assert.deepStrictEqual(calls[0].config, { policies: { mode: 'paused' } }, 'sync.js itself handles paused mode');
  assert.deepStrictEqual([res.opened, res.created], [2, [7, 8]]);
});

test('runAlerts: an unreadable kind is logged once; a repo with no readable source is not synced', async () => {
  const core = logger();
  let synced = 0;
  const deps = {
    normalise: ({ repo }) => ({ scan: { repo, tools_ok: repo === REPO ? ['code-scanning'] : [], findings: [] }, missing: ['Dependabot alerts'] }),
    sync: async () => { synced++; return { opened: 0, closed: 0, failures: 0, created: [] }; },
  };
  const targets = [{ app: 'shop', repo: REPO }, { app: 'shop', repo: 'acme/api' }];
  await s.runAlerts({ github: {}, repo: FACTORY, config: {}, targets, readToken: 't', runUrl: 'u', tmp: '/tmp/x', core, deps });
  assert.strictEqual(synced, 1);
  assert.strictEqual(core.lines.filter((l) => l.includes('The token lacks permission for Dependabot alerts')).length, 1);
});

test('runAlerts: a failing repo is counted and the next one still runs', async () => {
  const deps = {
    normalise: ({ repo }) => { if (repo === REPO) throw new Error('boom'); return { scan: { repo, tools_ok: ['dependabot'], findings: [] }, missing: [] }; },
    sync: async () => ({ opened: 0, closed: 0, failures: 0, created: [] }),
  };
  const targets = [{ app: 'shop', repo: REPO }, { app: 'shop', repo: 'acme/api' }];
  const res = await s.runAlerts({ github: {}, repo: FACTORY, config: {}, targets, readToken: 't', runUrl: 'u', tmp: '/tmp/x', core: logger(), deps });
  assert.strictEqual(res.failures, 1);
});

test('normaliseAlerts runs import_alerts.py then main.py and reads scan.json and the null sources', () => {
  const fs = require('fs');
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sensors-'));
  const spawned = [];
  const spawn = (cmd, args, opts) => {
    spawned.push([cmd, path.basename(args[0]), opts.env.GH_TOKEN, opts.env.INPUT_JSON && path.basename(opts.env.INPUT_JSON)]);
    if (args[0].endsWith('import_alerts.py')) fs.writeFileSync(args[2], JSON.stringify({ dependabot: [], code_scanning: null }));
    else {
      fs.mkdirSync(opts.env.OUTPUT_DIR, { recursive: true });
      fs.writeFileSync(path.join(opts.env.OUTPUT_DIR, 'scan.json'), JSON.stringify({ repo: REPO, tools_ok: ['dependabot'], findings: [] }));
    }
    return { status: 0, stdout: 'dependabot: 0 open alert(s)', stderr: '' };
  };
  const out = s.normaliseAlerts({ repo: REPO, dir, token: 'tok', runUrl: 'u', core: logger(), spawn });
  assert.deepStrictEqual(spawned, [['python3', 'import_alerts.py', 'tok', undefined], ['python3', 'main.py', undefined, 'input.json']]);
  assert.deepStrictEqual(out.scan.tools_ok, ['dependabot']);
  assert.deepStrictEqual(out.missing, ['code-scanning alerts']);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- main ----

async function runMain(config, { hasClient = true, gh = fakeGitHub(), fetchFn, normalise, sync } = {}) {
  const saved = { ...process.env };
  Object.assign(process.env, { CONFIG_JSON: JSON.stringify(config), HAS_CLIENT_IDENTITY: String(hasClient), READ_TOKEN: 't', RUNNER_TEMP: '/tmp', INTAKE_WORKFLOW: 'factory-intake.yml' });
  const core = logger();
  try {
    await s.main({ github: gh.github, context: { repo: FACTORY, serverUrl: 'https://example.test', runId: 1 }, core, deps: { fetch: fetchFn, normalise, sync } });
  } finally {
    process.env = saved;
  }
  return { gh, core };
}

const sensorConfig = (mode) => ({
  apps: [{ name: 'shop', sensors: ['alerts', 'failed-runs'], repos: [{ name: REPO }] }],
  policies: { mode },
});

test('main: starts intake for every issue the sensors opened (bots do not trigger it)', async () => {
  const f = fakeFetch({ failure: [run('ci.yml', 'failure')] });
  const { gh, core } = await runMain(sensorConfig('live'), {
    fetchFn: f.fetchFn,
    normalise: ({ repo }) => ({ scan: { repo, tools_ok: ['dependabot'], findings: [] }, missing: [] }),
    sync: async () => ({ opened: 1, closed: 0, failures: 0, created: [300] }),
  });
  const dispatched = gh.calls.filter((c) => c[0] === 'dispatch').map((c) => [c[1].workflow_id, c[1].ref, c[1].inputs.issue_number]);
  assert.deepStrictEqual(dispatched, [['factory-intake.yml', 'main', '300'], ['factory-intake.yml', 'main', '200']]);
  assert.deepStrictEqual(core.lines.filter((l) => l.startsWith('failed:')), []);
});

test('main: alerts are read with ALERTS_TOKEN, failed runs with READ_TOKEN', async () => {
  const f = fakeFetch({ failure: [run('ci.yml', 'failure')] });
  const seen = [];
  process.env.ALERTS_TOKEN = 'alerts-token';
  try {
    await runMain(sensorConfig('live'), {
      fetchFn: f.fetchFn,
      normalise: ({ repo, token }) => { seen.push(token); return { scan: { repo, tools_ok: ['dependabot'], findings: [] }, missing: [] }; },
      sync: async () => ({ opened: 0, closed: 0, failures: 0, created: [] }),
    });
  } finally {
    delete process.env.ALERTS_TOKEN;
  }
  assert.deepStrictEqual(seen, ['alerts-token']);
});

test('main: without ALERTS_TOKEN alerts use the read token', async () => {
  const f = fakeFetch({ failure: [] });
  const seen = [];
  await runMain(sensorConfig('live'), {
    fetchFn: f.fetchFn,
    normalise: ({ repo, token }) => { seen.push(token); return { scan: { repo, tools_ok: [], findings: [] }, missing: [] }; },
    sync: async () => ({ opened: 0, closed: 0, failures: 0, created: [] }),
  });
  assert.deepStrictEqual(seen, ['t']);
});

test('main: paused mode creates and dispatches nothing', async () => {
  const f = fakeFetch({ failure: [run('ci.yml', 'failure')] });
  const { gh, core } = await runMain(sensorConfig('paused'), {
    fetchFn: f.fetchFn,
    normalise: ({ repo }) => ({ scan: { repo, tools_ok: ['dependabot'], findings: [] }, missing: [] }),
    sync: async () => ({ opened: 0, closed: 0, failures: 0, created: [] }),
  });
  assert.deepStrictEqual(gh.calls, []);
  assert.ok(core.lines.some((l) => l.includes('paused')));
});

test('main: FACTORY_STOP reads like paused mode and writes nothing, even in live mode', async () => {
  const f = fakeFetch({ failure: [run('ci.yml', 'failure')] });
  let synced = null;
  process.env.FACTORY_STOP = '1';
  let out;
  try {
    out = await runMain(sensorConfig('live'), {
      fetchFn: f.fetchFn,
      normalise: ({ repo }) => ({ scan: { repo, tools_ok: ['dependabot'], findings: [] }, missing: [] }),
      sync: async (args) => { synced = args.config.policies.mode; return { opened: 0, closed: 0, failures: 0, created: [] }; },
    });
  } finally {
    delete process.env.FACTORY_STOP;
  }
  assert.deepStrictEqual(out.gh.calls, []);
  assert.ok(f.urls.length > 0, 'it still reads');
  assert.ok(out.core.lines.some((l) => l.includes('FACTORY_STOP')));
  assert.strictEqual(synced, 'paused', 'sync.js gets a paused config');
});

test('isStopped: any non-empty FACTORY_STOP stops the line', () => {
  assert.ok(s.isStopped({ FACTORY_STOP: 'x' }));
  assert.ok(!s.isStopped({ FACTORY_STOP: '' }));
  assert.ok(!s.isStopped({}));
});

test('main: an app without sensors is never polled', async () => {
  const f = fakeFetch({});
  const { gh } = await runMain({ apps: [{ name: 'shop', repos: [{ name: REPO }] }], policies: { mode: 'live' } }, { fetchFn: f.fetchFn });
  assert.deepStrictEqual(f.urls, []);
  assert.deepStrictEqual(gh.calls, []);
});

test('main: without the App only the factory repo is polled', async () => {
  const f = fakeFetch({});
  const config = { apps: [{ name: 'shop', sensors: ['failed-runs'], repos: [{ name: REPO }, { name: 'acme/factory' }] }], policies: { mode: 'live' } };
  await runMain(config, { hasClient: false, fetchFn: f.fetchFn });
  assert.ok(f.urls.every((u) => u.includes('/repos/acme/factory')), f.urls.join(' '));
  assert.ok(f.urls.length > 0);
});

test('resolve writes active, runs_on and the repo short names for the token scope', () => {
  const fs = require('fs');
  const os = require('os');
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sensors-out-')), 'output');
  const lines = s.resolve({ CONFIG_JSON: JSON.stringify({ ...sensorConfig('live'), runners: { verify: 'factory-verify' } }), GITHUB_REPOSITORY: 'acme/factory', HAS_CLIENT_IDENTITY: 'true', GITHUB_OUTPUT: out });
  assert.deepStrictEqual(lines, ['active=true', 'runs_on="factory-verify"', 'repos=web']);
  assert.strictEqual(fs.readFileSync(out, 'utf8'), lines.join('\n') + '\n');
  const none = s.resolve({ CONFIG_JSON: JSON.stringify({ apps: [{ name: 'a', repos: [{ name: REPO }] }] }), GITHUB_REPOSITORY: 'acme/factory', HAS_CLIENT_IDENTITY: 'true' });
  assert.strictEqual(none[0], 'active=false');
});
