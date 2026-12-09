'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const r = require(path.join(__dirname, '..', 'bundles', 'report', 'report.js'));

const NOW = '2026-12-07T12:00:00Z';
const SLACK_URL = 'https://hooks.example.test/services/T000/B000/secret-part';
const notFound = () => Object.assign(new Error('Not Found'), { status: 404 });
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const fromBase64 = (text) => Buffer.from(text, 'base64').toString('utf8');

function fakeCore() {
  const lines = [];
  return {
    lines,
    info: (t) => lines.push(`info: ${t}`),
    warning: (t) => lines.push(`warning: ${t}`),
    setFailed: (t) => lines.push(`failed: ${t}`),
  };
}

// An in-memory GitHub: PRs, issues and commits to read, and a factory-data branch behind the Git data API.
function fakeGithub({ prs = {}, issues = [], commits = {}, files = {} } = {}) {
  const st = { blobs: {}, trees: {}, commits: {}, refs: {}, n: 0, issues: [...issues], comments: [], pinned: [], created: [], writes: 0 };
  const sha = (p) => `${p}${++st.n}`;
  const writeFiles = (map) => {
    const t = sha('t');
    st.trees[t] = new Map(Object.entries(map).map(([p, text]) => {
      const b = sha('b');
      st.blobs[b] = text;
      return [p, b];
    }));
    const c = sha('c');
    st.commits[c] = { tree: t };
    st.refs['heads/factory-data'] = c;
  };
  if (Object.keys(files).length) writeFiles(files);
  const headTree = () => st.trees[st.commits[st.refs['heads/factory-data']].tree];
  const rest = {
    issues: {
      listForRepo: async ({ state }) => ({ data: st.issues.filter((i) => i.state === state) }),
      create: async ({ title, body }) => {
        const issue = { number: 900 + st.created.length, node_id: `node${st.created.length}`, title, body, state: 'open', labels: [], user: { type: 'Bot' } };
        st.issues.push(issue);
        st.created.push(issue);
        return { data: issue };
      },
      listComments: async () => ({ data: st.comments }),
      createComment: async ({ issue_number, body }) => st.comments.push({ id: st.comments.length + 1, issue_number, body, user: { type: 'Bot' } }),
      updateComment: async ({ comment_id, body }) => {
        st.comments.find((c) => c.id === comment_id).body = body;
      },
    },
    pulls: {
      list: async ({ owner, repo }) => ({ data: prs[`${owner}/${repo}`] || [] }),
      listCommits: async ({ pull_number }) => {
        if (!commits[pull_number]) throw notFound();
        return { data: commits[pull_number].map((c) => ({ sha: c.sha, author: c.author, parents: c.parents || [{}] })) };
      },
    },
    repos: {
      getCommit: async ({ ref }) => ({ data: { stats: Object.values(commits).flat().find((c) => c.sha === ref).stats } }),
      getContent: async ({ path: p }) => {
        const head = st.refs['heads/factory-data'];
        const map = head && st.trees[st.commits[head].tree];
        if (!map || !map.has(p)) throw notFound();
        return { data: { encoding: 'base64', content: b64(st.blobs[map.get(p)]) } };
      },
    },
    git: {
      getRef: async ({ ref }) => {
        if (!st.refs[ref]) throw notFound();
        return { data: { object: { sha: st.refs[ref] } } };
      },
      getCommit: async ({ commit_sha }) => ({ data: { tree: { sha: st.commits[commit_sha].tree } } }),
      getTree: async ({ tree_sha }) => ({ data: { tree: [...st.trees[tree_sha]].map(([p, s]) => ({ type: 'blob', path: p, sha: s })) } }),
      getBlob: async ({ file_sha }) => ({ data: { content: b64(st.blobs[file_sha]) } }),
      createBlob: async ({ content }) => {
        const s = sha('b');
        st.blobs[s] = fromBase64(content);
        return { data: { sha: s } };
      },
      createTree: async ({ base_tree, tree }) => {
        const s = sha('t');
        st.trees[s] = new Map(base_tree ? st.trees[base_tree] : []);
        for (const e of tree) st.trees[s].set(e.path, e.sha);
        return { data: { sha: s } };
      },
      createCommit: async ({ tree }) => {
        const s = sha('c');
        st.commits[s] = { tree };
        return { data: { sha: s } };
      },
      createRef: async ({ ref, sha: s }) => {
        st.writes++;
        st.refs[ref.replace('refs/', '')] = s;
      },
      updateRef: async ({ ref, sha: s }) => {
        st.writes++;
        st.refs[ref] = s;
      },
    },
  };
  const github = {
    rest,
    paginate: async (fn, params) => (await fn(params)).data,
    graphql: async (query, vars) => {
      if (!/pinIssue/.test(query)) throw new Error('unexpected query');
      st.pinned.push(vars.id);
    },
  };
  const readFile = (p) => {
    const text = st.refs['heads/factory-data'] && headTree().has(p) ? st.blobs[headTree().get(p)] : null;
    return text;
  };
  return { github, st, readFile };
}

const bot = { type: 'Bot', login: 'factory[bot]' };
const person = { type: 'User', login: 'sam' };
const pull = (o) => ({ number: 1, title: 'Thing', state: 'closed', head: { ref: 'factory/10-x' }, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-03T10:00:00Z', merged_at: '2026-12-02T10:00:00Z', closed_at: '2026-12-02T10:00:00Z', body: '', ...o });

const config = { apps: [{ name: 'shop', repos: [{ name: 'acme/web' }, { name: 'other/lib' }] }], policies: { mode: 'shadow' } };
const REPO = { owner: 'acme', repo: 'factory' };

function world() {
  return fakeGithub({
    prs: {
      'acme/web': [
        pull({ number: 1, body: '- slop-guard: 1 blocking finding(s), 1 warning(s) in 2 changed file(s), 100 changed line(s)' }),
        pull({ number: 2, head: { ref: 'spec/3-y' } }),
      ],
      'acme/factory': [],
    },
    commits: {
      1: [
        { sha: 'a1', author: bot, stats: { additions: 90, deletions: 10 } },
        { sha: 'a2', author: person, stats: { additions: 4, deletions: 1 } },
      ],
      2: [{ sha: 'a3', author: bot, stats: { additions: 30, deletions: 0 } }],
    },
    issues: [
      { number: 5, state: 'open', labels: [{ name: 'stage:building' }], user: { type: 'Bot' }, title: 'x', body: '' },
      { number: 6, state: 'open', labels: [{ name: 'stage:intake' }], pull_request: {}, user: { type: 'Bot' }, title: 'a PR', body: '' },
    ],
    files: {
      'receipts/10/500.json': JSON.stringify({ issue: 10, created_at: '2026-12-02T09:00:00Z', cost_usd: 2 }),
      'receipts/10/not-a-run.json': '{}',
      'activity/2026-12.jsonl': `${JSON.stringify({ ts: '2026-12-02T09:00:00Z', event: 'pr-opened' })}\nnot json\n`,
      'findings/index.json': JSON.stringify({ findings: { a: { severity: 'high', status: 'fixed', first_seen: '2026-11-28T12:00:00Z', fixed_at: '2026-12-01T12:00:00Z' } } }),
      'reports/2026-W49.json': JSON.stringify({ metrics: { rework_rate: { value: 0.5 } } }),
    },
  });
}

test('planRepos: the factory repo and app repos; other owners and no-App cases are skipped', () => {
  assert.deepStrictEqual(r.planRepos(config, { factory: 'acme/factory', hasClient: true }), {
    repos: ['acme/factory', 'acme/web'],
    skipped: [{ repo: 'other/lib', why: 'not in the factory repo owner' }],
  });
  assert.deepStrictEqual(r.planRepos(config, { factory: 'acme/factory', hasClient: false }).repos, ['acme/factory']);
  assert.deepStrictEqual(r.planRepos({}, { factory: 'acme/factory', hasClient: true }), { repos: ['acme/factory'], skipped: [] });
});

test('run: computes the metrics, writes reports/<week>.json, creates and pins the issue, comments, posts to Slack', async () => {
  const w = world();
  const core = fakeCore();
  const posted = [];
  const fetch = async (url, init) => {
    posted.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200 };
  };
  const report = await r.run({ github: w.github, read: w.github, repo: REPO, config, hasClient: true, slackUrl: SLACK_URL, core, deps: { now: NOW, fetch } });

  assert.strictEqual(report.week, '2026-W50');
  assert.strictEqual(report.metrics.rework_rate.numerator, 5); // human commit after the factory's last commit
  assert.strictEqual(report.metrics.rework_rate.denominator, 100);
  assert.strictEqual(report.metrics.rework_rate.previous, 0.5);
  assert.strictEqual(report.metrics.slop_per_1000_lines.value, 20);
  assert.strictEqual(report.metrics.spec_acceptance.value, 1); // spec PR merged with no human commits
  assert.strictEqual(report.metrics.median_fix_days.value, 3);
  assert.strictEqual(report.metrics.cost_per_merged_item.value, 2);
  assert.deepStrictEqual(report.stages, { building: 1 });
  assert.deepStrictEqual(report.activity, { 'pr-opened': 1 });

  const written = JSON.parse(w.readFile('reports/2026-W50.json'));
  assert.strictEqual(written.week, '2026-W50');
  assert.ok(w.readFile('activity/2026-12.jsonl'), 'the earlier files stay on the branch');

  assert.strictEqual(w.st.created.length, 1);
  assert.strictEqual(w.st.created[0].title, 'Factory weekly report');
  assert.deepStrictEqual(w.st.pinned, ['node0']);
  assert.strictEqual(w.st.comments.length, 1);
  assert.match(w.st.comments[0].body, /^<!-- factory:report week=2026-W50 -->\n## Factory weekly report 2026-W50/);

  assert.strictEqual(posted.length, 1);
  assert.strictEqual(posted[0].url, SLACK_URL);
  assert.match(posted[0].body.text, /^Factory weekly report 2026-W50/);
  assert.ok(!core.lines.some((l) => l.includes('secret-part') || l.includes('hooks.example.test')), 'the webhook is never logged');
  assert.ok(core.lines.some((l) => /other\/lib: not in the factory repo owner/.test(l)));
});

test('run twice in the same week: the file and the comment are updated, no second issue', async () => {
  const w = world();
  const core = fakeCore();
  const args = { github: w.github, read: w.github, repo: REPO, config, hasClient: true, slackUrl: '', core, deps: { now: NOW } };
  await r.run(args);
  await r.run(args);
  assert.strictEqual(w.st.created.length, 1);
  assert.strictEqual(w.st.comments.length, 1);
  assert.strictEqual(w.st.pinned.length, 1);
});

test('an issue with the right title written by a person is not the report issue', async () => {
  const w = world();
  w.st.issues.push({ number: 7, state: 'open', title: 'Factory weekly report', body: `${r.ISSUE_MARKER}\nfake`, labels: [], user: { type: 'User' } });
  const number = await r.ensureReportIssue(w.github, REPO, fakeCore());
  assert.strictEqual(number, 900);
});

test('paused mode computes and logs but writes nothing', async () => {
  const w = world();
  const writesBefore = w.st.writes;
  await r.run({ github: w.github, read: w.github, repo: REPO, config: { ...config, policies: { mode: 'paused' } }, hasClient: true, slackUrl: SLACK_URL, core: fakeCore(), deps: { now: NOW, fetch: async () => assert.fail('no Slack in paused mode') } });
  assert.strictEqual(w.readFile('reports/2026-W50.json'), null);
  assert.strictEqual(w.st.writes, writesBefore);
  assert.strictEqual(w.st.created.length, 0);
});

test('no factory-data branch yet: the report still runs and creates the branch with the report', async () => {
  const w = fakeGithub({ prs: { 'acme/factory': [] } });
  const report = await r.run({ github: w.github, read: w.github, repo: REPO, config: {}, hasClient: false, slackUrl: '', core: fakeCore(), deps: { now: NOW } });
  assert.strictEqual(report.metrics.cost_per_merged_item.value, null);
  assert.ok(w.readFile('reports/2026-W50.json'));
  assert.strictEqual(w.st.comments.length, 1);
});

test('Slack failures warn without the URL', async () => {
  const core = fakeCore();
  await r.postSlack(SLACK_URL, 'text', core, async () => ({ ok: false, status: 500 }));
  await r.postSlack(SLACK_URL, 'text', core, async () => {
    throw new Error(`connect failed for ${SLACK_URL}`);
  });
  assert.deepStrictEqual(core.lines, ['warning: Slack did not accept the report (HTTP 500).', 'warning: Could not reach Slack.']);
});

test('prLines: bots are told apart by type or [bot] login; unreadable and huge PRs give null', async () => {
  const w = fakeGithub({
    commits: {
      1: [
        { sha: 'x1', author: { type: 'User', login: 'app[bot]' }, stats: { additions: 5, deletions: 5 } },
        { sha: 'x2', author: null, stats: { additions: 3, deletions: 0 } }, // an author GitHub could not link: a person
        { sha: 'x3', author: person, parents: [{}, {}], stats: { additions: 99, deletions: 0 } }, // merge commit
      ],
    },
  });
  assert.deepStrictEqual(await r.prLines(w.github, REPO, 1), { factory_lines: 10, human_lines: 3 });
  assert.strictEqual(await r.prLines(w.github, REPO, 2), null);
});

test('run: the business numbers use factory.yml report settings, receipts and release records, and reach the file, the comment and Slack', async () => {
  const w = fakeGithub({
    prs: { 'acme/web': [pull({ number: 1 })], 'acme/factory': [] },
    commits: { 1: [{ sha: 'a1', author: bot, stats: { additions: 10, deletions: 0 } }] },
    issues: [{ number: 10, state: 'closed', title: 'x', body: '', labels: [{ name: 'type:bug' }], created_at: '2026-12-01T10:00:00Z', closed_at: '2026-12-03T10:00:00Z', user: { type: 'Bot' } }],
    files: {
      'receipts/10/501.json': JSON.stringify({
        issue: 10, repo: 'acme/web', pr: 1, bundle: 'bugfix', model: 'm1', created_at: '2026-12-02T09:00:00Z', input_tokens: 1000000, output_tokens: 0,
        controls: [{ id: 'SOC2-CC8.1', title: 'Change management' }],
      }),
      'releases/shop/v1.json': JSON.stringify({ version: 'v1', created_at: '2026-12-03T09:00:00Z' }),
    },
  });
  const settings = { baseline_minutes: { bug: 90 }, price: { m1: { input: 2, output: 10 } }, currency: 'USD' };
  const posted = [];
  const report = await r.run({
    github: w.github, read: w.github, repo: REPO, config: { ...config, report: settings }, hasClient: true, slackUrl: SLACK_URL, core: fakeCore(),
    deps: { now: NOW, fetch: async (url, init) => { posted.push(JSON.parse(init.body).text); return { ok: true, status: 200 }; } },
  });
  assert.strictEqual(report.business.hours_saved.value, 1.5); // one merged bug fix x 90 minutes
  assert.strictEqual(report.business.cost_per_change.value, 2); // 1,000,000 input tokens x 2 per million, one merged change
  assert.strictEqual(report.business.controls_coverage.value, 1);
  assert.strictEqual(report.business.dora.deployment_frequency.value, 1);
  assert.deepStrictEqual([report.business.backlog_burned.opened, report.business.backlog_burned.closed], [1, 1]);
  assert.strictEqual(JSON.parse(w.readFile('reports/2026-W50.json')).business.hours_saved.value, 1.5);
  assert.match(w.st.comments[0].body, /## Factory weekly report 2026-W50\n\nWindow: .*\n\n### Business view\n\n- \*\*Hours saved:\*\* 1\.5 h/);
  assert.match(posted[0], /Business view\nHours saved: 1\.5 h/);
});
