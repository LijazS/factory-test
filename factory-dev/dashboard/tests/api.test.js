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
