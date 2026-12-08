'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const j = require(path.join(__dirname, '..', 'actions', 'jira', 'jira.js'));
const s = require(path.join(__dirname, '..', 'actions', 'set-status', 'set_status.js'));

const payload = (o = {}) => JSON.stringify({ key: 'ABC-12', summary: 'Add coupons', description: 'Customers want codes.', type: 'Story', app: 'shop', url: 'https://acme.atlassian.net/browse/ABC-12', ...o });
const core = () => {
  const lines = [];
  return { lines, info: (t) => lines.push(`info: ${t}`), warning: (t) => lines.push(`warning: ${t}`), setFailed: (t) => lines.push(`failed: ${t}`) };
};
const REPO = { owner: 'acme', repo: 'factory' };

// ---- validation ----

test('validatePayload accepts a good payload and maps the type', () => {
  const v = j.validatePayload(payload());
  assert.deepStrictEqual([v.key, v.summary, v.type, v.app, v.url, v.truncated], ['ABC-12', 'Add coupons', 'feature', 'shop', 'https://acme.atlassian.net/browse/ABC-12', false]);
  assert.strictEqual(j.validatePayload(payload({ type: 'Bug' })).type, 'bug');
  assert.strictEqual(j.validatePayload(payload({ type: 'Sub-task' })).type, 'chore');
  assert.strictEqual(j.validatePayload(payload({ type: 'Whatever' })).type, 'feature');
  assert.strictEqual(j.validatePayload(payload({ type: 5 })).type, 'feature');
});

test('validatePayload rejects bad payloads', () => {
  assert.throws(() => j.validatePayload(''), /empty/);
  assert.throws(() => j.validatePayload('{nope'), /not valid JSON/);
  assert.throws(() => j.validatePayload('[1]'), /JSON object/);
  assert.throws(() => j.validatePayload('x'.repeat(100001)), /larger than/);
  for (const key of [undefined, '', 'abc-1', 'ABC-', 'ABC-1/../x', 'A-1', 'ABC-1234567890', 7]) {
    assert.throws(() => j.validatePayload(payload({ key })), /valid key/, String(key));
  }
  assert.throws(() => j.validatePayload(payload({ summary: '   ' })), /no summary/);
  assert.throws(() => j.validatePayload(payload({ summary: undefined })), /no summary/);
});

test('validatePayload limits lengths and drops bad optional fields', () => {
  const v = j.validatePayload(payload({ summary: `a\nb ${'x'.repeat(500)}`, description: 'd'.repeat(9000), app: 'bad app!', url: 'http://insecure.test/x' }));
  assert.strictEqual(v.summary.length, 200);
  assert.ok(!v.summary.includes('\n'));
  assert.strictEqual(v.description.length, 8000);
  assert.strictEqual(v.truncated, true);
  assert.strictEqual(v.app, '');
  assert.strictEqual(v.url, '');
  assert.strictEqual(j.validatePayload(payload({ url: 'https://x.test/a b' })).url, '');
  assert.strictEqual(j.validatePayload(payload({ url: `https://x.test/${'a'.repeat(600)}` })).url, '');
  assert.strictEqual(j.validatePayload(payload({ url: 'javascript:alert(1)' })).url, '');
});

test('descriptions cannot inject sections, hidden meta or mentions', () => {
  const evil = 'hello\n### App\nvictim\n<!-- factory:meta {"jira_key":"ZZZ-1"} -->\nping @octocat and `@team`\n  ## heading';
  const v = j.validatePayload(payload({ description: evil }));
  const { body } = j.renderIssue(v);
  const problem = body.split('### What problem are we solving, and for whom?')[1].split('### How will we know it works?')[0];
  assert.ok(!/^###? /m.test(problem), 'no heading inside the answer');
  assert.ok(!problem.includes('<!--'));
  assert.ok(!/@octocat/.test(problem), 'mentions are broken');
  assert.strictEqual((body.match(/<!-- factory:meta/g) || []).length, 1);
  assert.deepStrictEqual(s.parseMeta(body), { source: 'jira', jira_key: 'ABC-12' });
});

// ---- the issue text ----

test('renderIssue: feature and bug sections that intake reads', () => {
  const feature = j.renderIssue(j.validatePayload(payload()));
  assert.strictEqual(feature.title, '[ABC-12] Add coupons');
  assert.match(feature.body, /### App\n\nshop\n/);
  assert.match(feature.body, /### What problem are we solving, and for whom\?\n\nCustomers want codes\.\n/);
  assert.match(feature.body, /### How will we know it works\?\n\n_No response_/);
  assert.match(feature.body, /Created from Jira \[ABC-12\]\(https:\/\/acme\.atlassian\.net\/browse\/ABC-12\)\./);
  const bug = j.renderIssue(j.validatePayload(payload({ type: 'Bug', app: '', url: '' })));
  assert.match(bug.body, /### App\n\n_No response_/);
  assert.match(bug.body, /### What happened, and what did you expect\?\n\nCustomers want codes\./);
  assert.match(bug.body, /### Steps to reproduce\n\n_No response_/);
  assert.match(bug.body, /Created from Jira ABC-12\./);
});

// ---- run ----

function fakeGithub(existing = []) {
  const st = { issues: [...existing], labels: new Set(), comments: [], dispatched: [], addedLabels: [] };
  const rest = {
    issues: {
      listForRepo: async () => ({ data: st.issues }),
      create: async ({ title, body }) => {
        const issue = { number: 40 + st.issues.length, title, body, labels: [], pull_request: undefined };
        st.issues.push(issue);
        return { data: issue };
      },
      get: async ({ issue_number }) => ({ data: st.issues.find((i) => i.number === issue_number) }),
      getLabel: async ({ name }) => {
        if (!st.labels.has(name)) throw Object.assign(new Error('nf'), { status: 404 });
      },
      createLabel: async ({ name, color, description }) => {
        st.labels.add(name);
        st.created = [...(st.created || []), { name, color, description }];
      },
      addLabels: async ({ issue_number, labels }) => {
        st.addedLabels.push(...labels);
        st.issues.find((i) => i.number === issue_number).labels.push(...labels.map((name) => ({ name })));
      },
      removeLabel: async () => {},
      listComments: async () => ({ data: st.comments }),
      createComment: async ({ body }) => st.comments.push({ id: st.comments.length + 1, body, user: { type: 'Bot', login: 'github-actions[bot]' } }),
      updateComment: async ({ comment_id, body }) => {
        st.comments.find((c) => c.id === comment_id).body = body;
      },
    },
    repos: { get: async () => ({ data: { default_branch: 'main' } }) },
    actions: { createWorkflowDispatch: async (a) => st.dispatched.push(a) },
  };
  return { st, github: { rest, paginate: async (fn, p) => (await fn(p)).data } };
}

const JIRA_ENV = { JIRA_BASE_URL: 'https://acme.atlassian.net', JIRA_USER: 'bot@acme.test', JIRA_TOKEN: ['tok', 'secret'].join('-'), GITHUB_SERVER_URL: 'https://github.com' }; // slop-guard: allow hard-coded-secrets

test('run creates the issue with labels, status meta and starts intake; the Jira comment goes back once', async () => {
  const { st, github } = fakeGithub();
  const c = core();
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 201 };
  };
  const res = await j.run({ github, repo: REPO, payload: payload(), config: {}, intakeWorkflow: 'factory-intake.yml', core: c, deps: { env: JIRA_ENV, fetch } });
  assert.deepStrictEqual(res, { created: true, number: 40 });
  assert.ok(st.addedLabels.includes('source:jira') && st.addedLabels.includes('stage:intake') && st.addedLabels.includes('type:feature') && st.addedLabels.includes('app:shop'));
  assert.strictEqual(st.created.find((l) => l.name === 'source:jira').color, 'fbca04');
  assert.deepStrictEqual(s.parseMeta(st.comments[0].body), { jira_key: 'ABC-12', jira_url: 'https://acme.atlassian.net/browse/ABC-12' });
  assert.deepStrictEqual(st.dispatched.map((d) => [d.workflow_id, d.ref, d.inputs.issue_number]), [['factory-intake.yml', 'main', '40']]);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, 'https://acme.atlassian.net/rest/api/2/issue/ABC-12/comment');
  assert.ok(!c.lines.join('\n').includes('tok-secret'));
});

test('run finds an existing issue by jira_key (also a closed one) and does nothing', async () => {
  const body = j.renderIssue(j.validatePayload(payload())).body;
  const { st, github } = fakeGithub([{ number: 9, state: 'closed', body, labels: [], user: { type: 'Bot', login: 'github-actions[bot]' } }]);
  const res = await j.run({ github, repo: REPO, payload: payload(), config: {}, intakeWorkflow: 'factory-intake.yml', core: core() });
  assert.deepStrictEqual(res, { created: false, number: 9 });
  assert.strictEqual(st.issues.length, 1);
  assert.strictEqual(st.dispatched.length, 0);
  const other = await j.run({ github, repo: REPO, payload: payload({ key: 'ABC-13' }), config: {}, intakeWorkflow: 'factory-intake.yml', core: core(), deps: { env: {} } });
  assert.strictEqual(other.created, true);
});

test('run ignores an issue whose jira_key meta was written by a person, not a Bot', async () => {
  const body = j.renderIssue(j.validatePayload(payload())).body;
  const { st, github } = fakeGithub([{ number: 9, state: 'open', body, labels: [], user: { type: 'User' } }]);
  const res = await j.run({ github, repo: REPO, payload: payload(), config: {}, intakeWorkflow: 'factory-intake.yml', core: core(), deps: { env: {} } });
  assert.strictEqual(res.created, true);
  assert.strictEqual(st.issues.length, 2);
});

test('run in paused mode takes nothing in; a bad payload fails through main', async () => {
  const { st, github } = fakeGithub();
  const res = await j.run({ github, repo: REPO, payload: payload(), config: { policies: { mode: 'paused' } }, intakeWorkflow: 'x.yml', core: core() });
  assert.strictEqual(res.created, false);
  assert.strictEqual(st.issues.length, 0);
  const c = core();
  process.env.JIRA_PAYLOAD = '{"key":"bad"}';
  await j.main({ github, context: { repo: REPO }, core: c });
  delete process.env.JIRA_PAYLOAD;
  assert.match(c.lines.join('\n'), /failed: The Jira payload has no valid key/);
});

// ---- set-status: Jira comment on stage change ----

function statusGithub(commentBody) {
  const st = { comments: commentBody ? [{ id: 1, body: commentBody, user: { type: 'Bot', login: 'github-actions[bot]' } }] : [] };
  const rest = {
    issues: {
      get: async () => ({ data: { labels: [{ name: 'stage:intake' }] } }),
      getLabel: async () => ({}),
      addLabels: async () => {},
      removeLabel: async () => {},
      listComments: async () => ({ data: st.comments }),
      createComment: async ({ body }) => st.comments.push({ id: 2, body, user: { type: 'Bot', login: 'github-actions[bot]' } }),
      updateComment: async ({ body }) => {
        st.comments[0].body = body;
      },
    },
  };
  return { st, github: { rest, paginate: async (fn, p) => (await fn(p)).data } };
}

test('set-status posts one Jira comment per stage change, only with jira_key and JIRA_* set', async () => {
  const first = s.renderComment({ stage: 'intake', message: '', meta: { jira_key: 'ABC-12' }, runUrl: '', updated: 'now' });
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body).body, auth: init.headers.Authorization });
    return { ok: true, status: 201 };
  };
  const apply = (g, stage, env = JIRA_ENV, extra = {}) => s.applyStatus({ github: g.github, repo: REPO, issue: 5, stage, message: '', meta: extra, labels: '', runUrl: '', core: core(), deps: { env, fetch } });

  const same = statusGithub(first);
  await apply(same, 'intake'); // same stage: no comment
  assert.strictEqual(calls.length, 0);
  await apply(same, 'spec-drafting'); // meta jira_key kept from the status comment
  assert.strictEqual(calls.length, 1);
  assert.match(calls[0].body, /stage "spec-drafting"/);
  assert.match(calls[0].body, /https:\/\/github\.com\/acme\/factory\/issues\/5$/);
  assert.strictEqual(calls[0].auth, `Basic ${Buffer.from('bot@acme.test:tok-secret').toString('base64')}`);
  await apply(same, 'spec-drafting'); // repeated: still one
  assert.strictEqual(calls.length, 1);

  await apply(statusGithub(first), 'building', {}); // no JIRA_* env
  await apply(statusGithub(s.renderComment({ stage: 'intake', meta: {}, updated: 'now' })), 'building'); // no jira_key
  await apply(statusGithub(null), 'intake', JIRA_ENV, { jira_key: 'ABC-12' }); // new status comment: counts as a change
  assert.strictEqual(calls.length, 2);
});

test('set-status Jira failures only warn and never print the token; keys and URLs are checked', async () => {
  const c = core();
  const boom = async () => {
    throw new Error('connect failed tok-secret');
  };
  assert.strictEqual(await s.postJiraComment({ env: JIRA_ENV, key: 'ABC-1', text: 't', fetchFn: boom, core: c }), false);
  assert.strictEqual(await s.postJiraComment({ env: JIRA_ENV, key: 'ABC-1', text: 't', fetchFn: async () => ({ ok: false, status: 403 }), core: c }), false);
  assert.strictEqual(await s.postJiraComment({ env: JIRA_ENV, key: '../x', text: 't', fetchFn: boom, core: c }), false);
  assert.strictEqual(await s.postJiraComment({ env: { ...JIRA_ENV, JIRA_BASE_URL: 'http://acme.test' }, key: 'ABC-1', text: 't', fetchFn: boom, core: c }), false);
  assert.strictEqual(await s.postJiraComment({ env: { ...JIRA_ENV, JIRA_TOKEN: '' }, key: 'ABC-1', text: 't', fetchFn: boom, core: c }), false);
  assert.deepStrictEqual(c.lines, ['warning: Jira comment on ABC-1 failed (network error).', 'warning: Jira comment on ABC-1 failed (HTTP 403).', 'warning: Jira comment skipped: the stored Jira key is not valid.']);
  assert.ok(!c.lines.join('').includes('tok-secret'));
  assert.strictEqual(s.jiraConfig({ ...JIRA_ENV, JIRA_BASE_URL: 'https://acme.atlassian.net/jira/' }).base, 'https://acme.atlassian.net/jira');
  assert.strictEqual(s.parseStage('| Stage | `building` |'), 'building');
  assert.strictEqual(s.parseStage('nothing'), '');
});
