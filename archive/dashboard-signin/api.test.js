import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi, GitHubError, parseLinkNext } from '../src/api.js';

function res(status, body, headers = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => (map.has(k.toLowerCase()) ? map.get(k.toLowerCase()) : null) },
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

test('parseLinkNext', () => {
  const h = '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=9>; rel="last"';
  assert.equal(parseLinkNext(h), 'https://api.github.com/x?page=2');
  assert.equal(parseLinkNext('<https://api.github.com/x?page=1>; rel="prev"'), null);
  assert.equal(parseLinkNext(null), null);
});

test('sends the auth, accept and version headers to api.github.com', async () => {
  let seen;
  const api = createApi({ token: 'tok', fetchImpl: async (url, init) => { seen = { url, init }; return res(200, { ok: 1 }); } });
  assert.deepEqual(await api.get('/repos/a/b/issues/1'), { ok: 1 });
  assert.equal(seen.url, 'https://api.github.com/repos/a/b/issues/1');
  assert.equal(seen.init.headers.Authorization, 'Bearer tok');
  assert.equal(seen.init.headers.Accept, 'application/vnd.github+json');
  assert.ok(seen.init.headers['X-GitHub-Api-Version']);
});

test('getText asks for the raw media type', async () => {
  let accept;
  const api = createApi({ token: 't', fetchImpl: async (url, init) => { accept = init.headers.Accept; return res(200, '# spec'); } });
  assert.equal(await api.getText('/repos/a/b/contents/specs/x/spec.md'), '# spec');
  assert.equal(accept, 'application/vnd.github.raw+json');
});

test('getAll follows Link headers and stops at maxPages', async () => {
  const calls = [];
  const api = createApi({
    token: 't',
    fetchImpl: async (url) => {
      calls.push(url);
      const page = Number(/page=(\d+)/.exec(url)[1]);
      return res(200, [page], { link: `<https://api.github.com/x?page=${page + 1}>; rel="next"` });
    },
  });
  assert.deepEqual(await api.getAll('/x?page=1', { maxPages: 3 }), [1, 2, 3]);
  assert.equal(calls.length, 3);
});

test('never sends the token to another host, even if a Link header points there', async () => {
  const urls = [];
  const api = createApi({
    token: 'secret',
    fetchImpl: async (url) => { urls.push(url); return res(200, [1], { link: '<https://evil.example/steal>; rel="next"' }); },
  });
  await assert.rejects(api.getAll('/x'), (e) => e instanceof GitHubError && !e.message.includes('secret'));
  assert.deepEqual(urls, ['https://api.github.com/x']);
  await assert.rejects(api.get('https://evil.example/x'), GitHubError);
});

test('ETag: sends If-None-Match and serves the cached body on 304', async () => {
  const sent = [];
  const api = createApi({
    token: 't',
    fetchImpl: async (url, init) => {
      sent.push(init.headers['If-None-Match']);
      return sent.length === 1 ? res(200, { n: 1 }, { etag: '"abc"' }) : res(304, null);
    },
  });
  assert.deepEqual(await api.get('/x'), { n: 1 });
  assert.deepEqual(await api.get('/x'), { n: 1 });
  assert.deepEqual(sent, [undefined, '"abc"']);
});

test('clear errors for 401, 403, 404 and rate limit', async () => {
  const make = (r) => createApi({ token: 'secret-token', fetchImpl: async () => r }); // slop-guard: allow hard-coded-secrets
  await assert.rejects(make(res(401, {})).get('/x'), (e) => e.status === 401 && /token/i.test(e.message));
  await assert.rejects(make(res(403, {})).get('/repos/a/b'), (e) => e.status === 403 && /permission/i.test(e.message));
  await assert.rejects(make(res(404, {})).get('/repos/a/b'), (e) => e.status === 404 && /not found/i.test(e.message));
  await assert.rejects(
    make(res(403, {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' })).get('/x'),
    (e) => e.status === 403 && /rate limit/i.test(e.message),
  );
  await assert.rejects(make(res(429, {})).get('/x'), (e) => /rate limit/i.test(e.message));
});

test('errors never contain the token; network failures are reported', async () => {
  const api = createApi({ token: 'secret-token', fetchImpl: async () => { throw new TypeError('boom secret-token'); } }); // slop-guard: allow hard-coded-secrets
  await assert.rejects(api.get('/x'), (e) => e.status === 0 && !e.message.includes('secret-token'));
});

test('records the rate limit headers', async () => {
  const api = createApi({ token: 't', fetchImpl: async () => res(200, {}, { 'x-ratelimit-remaining': '42', 'x-ratelimit-reset': '1800000000' }) });
  await api.get('/x');
  assert.equal(api.rateLimit.remaining, 42);
});

// ---------- writes (Phase 3) ----------

// A fake fetch that records calls and answers from a queue.
function recorder(...answers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: init && init.body ? JSON.parse(init.body) : undefined });
    return answers.length > 1 ? answers.shift() : answers[0];
  };
  return { calls, fetchImpl };
}

test('createIssue posts title, body and labels', async () => {
  const r = recorder(res(201, { number: 9 }));
  const api = createApi({ token: 'tok', fetchImpl: r.fetchImpl });
  const issue = await api.createIssue('o/f', { title: 'T', body: 'B', labels: ['type:bug'] });
  assert.equal(issue.number, 9);
  assert.equal(r.calls[0].url, 'https://api.github.com/repos/o/f/issues');
  assert.equal(r.calls[0].init.method, 'POST');
  assert.equal(r.calls[0].init.headers.Authorization, 'Bearer tok');
  assert.deepEqual(r.calls[0].body, { title: 'T', body: 'B', labels: ['type:bug'] });
});

test('comment posts to the issues comments endpoint (works for PRs too)', async () => {
  const r = recorder(res(201, { id: 1 }));
  const api = createApi({ token: 't', fetchImpl: r.fetchImpl });
  await api.comment('acme/shop', 12, '/factory spec');
  assert.equal(r.calls[0].url, 'https://api.github.com/repos/acme/shop/issues/12/comments');
  assert.deepEqual(r.calls[0].body, { body: '/factory spec' });
});

test('closeIssue PATCHes the issue with state closed', async () => {
  const r = recorder(res(200, { number: 12 }));
  const api = createApi({ token: 't', fetchImpl: r.fetchImpl });
  await api.closeIssue('acme/shop', 12);
  assert.equal(r.calls[0].init.method, 'PATCH');
  assert.equal(r.calls[0].url, 'https://api.github.com/repos/acme/shop/issues/12');
  assert.deepEqual(r.calls[0].body, { state: 'closed' });
});

test('reviewPr sends the event, only known events are allowed', async () => {
  const r = recorder(res(200, { id: 1 }));
  const api = createApi({ token: 't', fetchImpl: r.fetchImpl });
  await api.reviewPr('o/f', 3, 'APPROVE');
  await api.reviewPr('o/f', 3, 'REQUEST_CHANGES', 'fix the tests');
  assert.equal(r.calls[0].url, 'https://api.github.com/repos/o/f/pulls/3/reviews');
  assert.deepEqual(r.calls[0].body, { event: 'APPROVE' });
  assert.deepEqual(r.calls[1].body, { event: 'REQUEST_CHANGES', body: 'fix the tests' });
  await assert.rejects(api.reviewPr('o/f', 3, 'DISMISS'), GitHubError);
  assert.equal(r.calls.length, 2);
});

test('mergePr uses PUT .../merge', async () => {
  const r = recorder(res(200, { merged: true }));
  const api = createApi({ token: 't', fetchImpl: r.fetchImpl });
  assert.deepEqual(await api.mergePr('o/app', 5), { merged: true });
  assert.equal(r.calls[0].init.method, 'PUT');
  assert.equal(r.calls[0].url, 'https://api.github.com/repos/o/app/pulls/5/merge');
  await api.mergePr('o/app', 5, { method: 'squash' });
  assert.deepEqual(r.calls[1].body, { merge_method: 'squash' });
});

test('updateFile sends base64 UTF-8 content, branch and sha; path segments are encoded', async () => {
  const r = recorder(res(200, { commit: { sha: 'abc' } }));
  const api = createApi({ token: 't', fetchImpl: r.fetchImpl });
  await api.updateFile('o/f', 'specs/0042-x y/spec.md', { branch: 'factory/42-x', sha: 'blob1', content: 'héllo ✓', message: 'Edit' });
  const c = r.calls[0];
  assert.equal(c.init.method, 'PUT');
  assert.equal(c.url, 'https://api.github.com/repos/o/f/contents/specs/0042-x%20y/spec.md');
  assert.equal(c.body.branch, 'factory/42-x');
  assert.equal(c.body.sha, 'blob1');
  assert.equal(c.body.message, 'Edit');
  assert.equal(Buffer.from(c.body.content, 'base64').toString('utf8'), 'héllo ✓');
});

test('dispatchWorkflow posts ref and inputs and accepts 204', async () => {
  const r = recorder(res(204, null));
  const api = createApi({ token: 't', fetchImpl: r.fetchImpl });
  assert.equal(await api.dispatchWorkflow('o/f', 'factory-reconcile.yml', 'main'), null);
  assert.equal(r.calls[0].url, 'https://api.github.com/repos/o/f/actions/workflows/factory-reconcile.yml/dispatches');
  assert.deepEqual(r.calls[0].body, { ref: 'main' });
  await api.dispatchWorkflow('o/f', 'factory-spec.yml', 'main', { issue_number: '4' });
  assert.deepEqual(r.calls[1].body, { ref: 'main', inputs: { issue_number: '4' } });
  await assert.rejects(api.dispatchWorkflow('o/f', '../x.yml', 'main'), GitHubError);
});

test('write errors carry GitHub message text and never the token', async () => {
  const secret = 'tok-should-not-appear'; // slop-guard: allow hard-coded-secrets
  const r = recorder(res(403, { message: 'Resource not accessible by personal access token', documentation_url: 'x' }));
  const api = createApi({ token: secret, fetchImpl: r.fetchImpl });
  await assert.rejects(api.comment('o/f', 1, 'hi'), (e) => e instanceof GitHubError && e.status === 403
    && e.message.includes('Resource not accessible by personal access token') && !e.message.includes(secret));
  const r2 = recorder(res(422, { message: 'Validation Failed', errors: [{ message: 'Title is too long' }, 'bad label'] }));
  await assert.rejects(createApi({ token: secret, fetchImpl: r2.fetchImpl }).createIssue('o/f', { title: 'x' }),
    (e) => e.status === 422 && e.message.includes('Validation Failed') && e.message.includes('Title is too long') && e.message.includes('bad label'));
  const r3 = recorder(res(404, { message: 'Not Found' }));
  await assert.rejects(createApi({ token: 't', fetchImpl: r3.fetchImpl }).mergePr('o/f', 2), (e) => e.status === 404 && /Not Found/.test(e.message));
  const r4 = recorder(res(405, { message: 'Pull Request is not mergeable' }));
  await assert.rejects(createApi({ token: 't', fetchImpl: r4.fetchImpl }).mergePr('o/f', 2), (e) => /not mergeable/.test(e.message));
});

test('write errors: network failure, non-JSON error body, rate limit', async () => {
  const net = createApi({ token: 'secret-token', fetchImpl: async () => { throw new TypeError('boom secret-token'); } }); // slop-guard: allow hard-coded-secrets
  await assert.rejects(net.comment('o/f', 1, 'x'), (e) => e.status === 0 && !e.message.includes('secret-token'));
  const html = { ...res(502, ''), text: async () => '<html>bad gateway</html>' };
  await assert.rejects(createApi({ token: 't', fetchImpl: async () => html }).comment('o/f', 1, 'x'), (e) => e.status === 502);
  const limited = res(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' });
  await assert.rejects(createApi({ token: 't', fetchImpl: async () => limited }).comment('o/f', 1, 'x'), (e) => /rate limit/i.test(e.message));
});

test('writes refuse bad repo names and numbers before any request', async () => {
  const r = recorder(res(200, {}));
  const api = createApi({ token: 't', fetchImpl: r.fetchImpl });
  await assert.rejects(api.comment('o/f/../../x', 1, 'x'), GitHubError);
  await assert.rejects(api.comment('../x', 1, 'x'), GitHubError);
  await assert.rejects(api.comment('o/f', 0, 'x'), GitHubError);
  await assert.rejects(api.mergePr('o/f', '1; drop'), GitHubError);
  assert.equal(r.calls.length, 0);
});

test('writes are never served from the ETag cache and send no If-None-Match', async () => {
  const r = recorder(res(200, {}, { etag: '"e"' }));
  const api = createApi({ token: 't', fetchImpl: r.fetchImpl });
  await api.get('/repos/o/f/issues/1');
  await api.comment('o/f', 1, 'x');
  assert.equal(r.calls[1].init.headers['If-None-Match'], undefined);
});

test('readFile returns the text, or null when the file or branch is missing', async () => {
  const ok = recorder(res(200, '{"a":1}\n'));
  assert.equal(await createApi({ token: 't', fetchImpl: ok.fetchImpl }).readFile('o/f', 'activity/2026-12.jsonl', 'factory-data'), '{"a":1}\n');
  assert.equal(ok.calls[0].url, 'https://api.github.com/repos/o/f/contents/activity/2026-12.jsonl?ref=factory-data');
  const missing = recorder(res(404, { message: 'No commit found for the ref factory-data' }));
  assert.equal(await createApi({ token: 't', fetchImpl: missing.fetchImpl }).readFile('o/f', 'activity/x.jsonl', 'factory-data'), null);
  const denied = recorder(res(401, {}));
  await assert.rejects(createApi({ token: 't', fetchImpl: denied.fetchImpl }).readFile('o/f', 'a', 'factory-data'), (e) => e.status === 401);
});

test('listRuns keeps only factory-*.yml workflow runs', async () => {
  const runs = [
    { id: 1, path: '.github/workflows/factory-spec.yml' },
    { id: 2, path: '.github/workflows/ci.yml' },
    { id: 3, path: '.github/workflows/factory-build.yml@refs/heads/main' },
    { id: 4, path: 'dynamic/copilot' },
  ];
  const r = recorder(res(200, { workflow_runs: runs }));
  const out = await createApi({ token: 't', fetchImpl: r.fetchImpl }).listRuns('o/f');
  assert.deepEqual(out.map((x) => x.id), [1, 3]);
  assert.match(r.calls[0].url, /\/repos\/o\/f\/actions\/runs\?per_page=100$/);
});

test('fileSha and defaultBranch read the sha and the default branch', async () => {
  const r = recorder(res(200, { sha: 'abc123' }), res(200, { default_branch: 'trunk' }));
  const api = createApi({ token: 't', fetchImpl: r.fetchImpl });
  assert.equal(await api.fileSha('o/f', 'specs/x/spec.md', 'factory/1-x'), 'abc123');
  assert.equal(r.calls[0].url, 'https://api.github.com/repos/o/f/contents/specs/x/spec.md?ref=factory%2F1-x');
  assert.equal(await api.defaultBranch('o/f'), 'trunk');
});

test('markReady marks a draft ready through GraphQL and skips a non-draft', async () => {
  const calls = [];
  const replies = [{ draft: true, node_id: 'PR_1' }, { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }, { draft: false, node_id: 'PR_2' }];
  const fetchImpl = async (url, init) => { calls.push([init.method, url]); const body = replies.shift(); return { ok: true, status: 200, headers: new Map(), text: async () => JSON.stringify(body) }; };
  const api = createApi({ token: 't', fetchImpl }); // slop-guard: allow hard-coded-secrets
  assert.equal(await api.markReady('o/f', 2), true);
  assert.equal(await api.markReady('o/f', 3), false);
  assert.deepEqual(calls.map((c) => c[0]), ['GET', 'POST', 'GET']);
  assert.ok(calls[1][1].endsWith('/graphql'));
});
