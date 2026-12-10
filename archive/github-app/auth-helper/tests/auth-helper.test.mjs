import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readConfig, corsHeaders, parseCodeBody, buildExchangeRequest, mapError, shapeResponse, handleRequest, GITHUB_TOKEN_URL } from '../core.mjs';
import worker from '../worker.mjs';
import { handler } from '../lambda.mjs';

const ORIGIN = 'https://acme.github.io';
const SECRET = 'sekret-value-123'; // slop-guard: allow hard-coded-secrets
const env = { CLIENT_ID: 'Iv1.abc', CLIENT_SECRET: SECRET, DASHBOARD_ORIGIN: ORIGIN };
const CODE = 'abcdef1234567890abcd';
const post = (over = {}) => ({ method: 'POST', origin: ORIGIN, contentType: 'application/json', body: JSON.stringify({ code: CODE }), ...over });
const github = (status, body) => async () => ({ status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

test('readConfig needs all three values and a bare https origin', () => {
  assert.deepEqual(readConfig(env), { config: { clientId: 'Iv1.abc', clientSecret: SECRET, origin: ORIGIN } });
  assert.equal(readConfig({ ...env, DASHBOARD_ORIGIN: `${ORIGIN}/` }).config.origin, ORIGIN);
  for (const bad of [{ CLIENT_ID: '' }, { CLIENT_SECRET: '' }, { DASHBOARD_ORIGIN: '' }, { DASHBOARD_ORIGIN: 'nope' },
    { DASHBOARD_ORIGIN: 'http://acme.github.io' }, { DASHBOARD_ORIGIN: `${ORIGIN}/factory` }]) {
    assert.equal(readConfig({ ...env, ...bad }).error, 'not_configured');
  }
  assert.equal(readConfig({ ...env, DASHBOARD_ORIGIN: 'http://localhost:8766' }).config.origin, 'http://localhost:8766');
  assert.equal(readConfig(undefined).error, 'not_configured');
});

test('corsHeaders names the one origin, never *', () => {
  const h = corsHeaders({ origin: ORIGIN });
  assert.equal(h['Access-Control-Allow-Origin'], ORIGIN);
  assert.equal(h['Access-Control-Allow-Methods'], 'POST, OPTIONS');
});

test('parseCodeBody accepts a JSON code and nothing else', () => {
  assert.deepEqual(parseCodeBody(JSON.stringify({ code: CODE })), { code: CODE });
  for (const bad of ['', 'not json', '[]', 'null', '{}', JSON.stringify({ code: 5 }), JSON.stringify({ code: 'a b' }), JSON.stringify({ code: 'short' }),
    JSON.stringify({ code: 'x'.repeat(300) }), 'x'.repeat(5000), undefined]) {
    assert.equal(parseCodeBody(bad).error, 'bad_request');
  }
});

test('buildExchangeRequest posts the secret to github.com only', () => {
  const { url, init } = buildExchangeRequest({ clientId: 'id', clientSecret: 's' }, CODE);
  assert.equal(url, GITHUB_TOKEN_URL);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Accept, 'application/json');
  assert.deepEqual(JSON.parse(init.body), { client_id: 'id', client_secret: 's', code: CODE });
});

test('mapError and shapeResponse', () => {
  assert.deepEqual(mapError('bad_verification_code'), { status: 400, error: 'invalid_code' });
  assert.equal(mapError('incorrect_client_credentials').error, 'helper_misconfigured');
  assert.equal(mapError('anything_else').status, 502);
  assert.deepEqual(shapeResponse(200, JSON.stringify({ access_token: 'ghu_x', expires_in: 28800, refresh_token: 'ghr_y', scope: '', token_type: 'bearer' })),
    { status: 200, body: { access_token: 'ghu_x', token_type: 'bearer', expires_in: 28800 } });
  assert.equal(shapeResponse(200, JSON.stringify({ error: 'bad_verification_code', error_description: 'text from github' })).body.error, 'invalid_code');
  assert.equal(JSON.stringify(shapeResponse(200, JSON.stringify({ error: 'x', error_description: 'text from github' }))).includes('text from github'), false);
  for (const [status, text] of [[200, 'html'], [200, '{}'], [200, 'null'], [500, JSON.stringify({ access_token: 'a' })], [200, JSON.stringify({ access_token: '' })]]) {
    assert.equal(shapeResponse(status, text).status, 502);
  }
});

test('handleRequest: the happy path calls GitHub once and returns only the token fields', async () => {
  const calls = [];
  const out = await handleRequest(post(), env, async (url, init) => { calls.push({ url, init }); return { status: 200, text: async () => JSON.stringify({ access_token: 'ghu_tok', refresh_token: 'ghr_no', expires_in: 28800 }) }; });
  assert.equal(out.status, 200);
  assert.deepEqual(JSON.parse(out.body), { access_token: 'ghu_tok', token_type: 'bearer', expires_in: 28800 });
  assert.equal(out.headers['Access-Control-Allow-Origin'], ORIGIN);
  assert.equal(out.headers['Cache-Control'], 'no-store');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, GITHUB_TOKEN_URL);
  assert.equal(JSON.parse(calls[0].init.body).client_secret, SECRET);
  assert.equal(out.body.includes(SECRET), false);
});

test('handleRequest: other origins, a missing origin and other methods never reach GitHub', async () => {
  let called = 0;
  const fetchImpl = async () => { called += 1; return github(200, {})(); };
  for (const req of [post({ origin: 'https://evil.example' }), post({ origin: undefined }), post({ origin: `${ORIGIN}.evil.example` }),
    post({ method: 'OPTIONS', origin: 'https://evil.example' })]) {
    const out = await handleRequest(req, env, fetchImpl);
    assert.equal(out.status, 403);
    assert.equal(out.headers['Access-Control-Allow-Origin'], undefined);
  }
  for (const method of ['GET', 'PUT', 'DELETE', 'HEAD']) {
    const out = await handleRequest(post({ method }), env, fetchImpl);
    assert.equal(out.status, 405);
    assert.equal(out.headers.Allow, 'POST, OPTIONS');
  }
  assert.equal((await handleRequest(post({ contentType: 'text/plain' }), env, fetchImpl)).status, 415);
  assert.equal((await handleRequest(post({ body: '{}' }), env, fetchImpl)).status, 400);
  assert.equal(called, 0);
});

test('handleRequest: preflight from the dashboard gets CORS headers and no body', async () => {
  const out = await handleRequest(post({ method: 'OPTIONS', body: '' }), env, async () => { throw new Error('no call'); });
  assert.equal(out.status, 204);
  assert.equal(out.headers['Access-Control-Allow-Origin'], ORIGIN);
  assert.equal(out.body, '');
});

test('handleRequest: error paths give short codes and never echo the code or the secret', async () => {
  const cases = [
    [github(200, { error: 'bad_verification_code', error_description: `The code ${CODE} is bad` }), 400, 'invalid_code'],
    [github(200, { error: 'incorrect_client_credentials' }), 500, 'helper_misconfigured'],
    [github(502, '<html>bad gateway</html>'), 502, 'github_bad_response'],
    [async () => { throw new Error(`network down for ${SECRET} ${CODE}`); }, 502, 'github_unreachable'],
  ];
  for (const [fetchImpl, status, error] of cases) {
    const out = await handleRequest(post(), env, fetchImpl);
    assert.equal(out.status, status);
    assert.deepEqual(JSON.parse(out.body), { error });
    assert.equal(out.body.includes(CODE) || out.body.includes(SECRET), false);
    assert.equal(out.headers['Access-Control-Allow-Origin'], ORIGIN);
  }
  const bad = await handleRequest(post(), { ...env, CLIENT_SECRET: '' }, async () => { throw new Error('no call'); });
  assert.deepEqual(JSON.parse(bad.body), { error: 'not_configured' });
  assert.equal(bad.headers['Access-Control-Allow-Origin'], undefined);
});

test('nothing is logged, even on failures', async () => {
  const seen = [];
  const saved = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) { saved[k] = console[k]; console[k] = (...a) => seen.push(a); }
  try {
    await handleRequest(post(), env, async () => { throw new Error(SECRET); });
    await handleRequest(post(), env, github(200, { access_token: 'ghu_tok' }));
  } finally {
    Object.assign(console, saved);
  }
  assert.deepEqual(seen, []);
});

test('worker entry passes method, origin, content type and body through', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ status: 200, text: async () => JSON.stringify({ access_token: 'ghu_w' }) });
  try {
    const ok = await worker.fetch(new Request('https://helper.example/', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ code: CODE }) }), env);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).access_token, 'ghu_w');
    assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN);
    const pre = await worker.fetch(new Request('https://helper.example/', { method: 'OPTIONS', headers: { Origin: ORIGIN } }), env);
    assert.equal(pre.status, 204);
    const no = await worker.fetch(new Request('https://helper.example/', { method: 'GET', headers: { Origin: 'https://evil.example' } }), env);
    assert.equal(no.status, 403);
    assert.equal(no.headers.get('access-control-allow-origin'), null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('lambda entry reads function-URL events, including base64 bodies', async () => {
  const realFetch = globalThis.fetch;
  const saved = { ...process.env };
  Object.assign(process.env, env);
  globalThis.fetch = async () => ({ status: 200, text: async () => JSON.stringify({ access_token: 'ghu_l' }) });
  try {
    const event = (over) => ({ requestContext: { http: { method: 'POST' } }, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ code: CODE }), ...over });
    const ok = await handler(event());
    assert.equal(ok.statusCode, 200);
    assert.equal(JSON.parse(ok.body).access_token, 'ghu_l');
    const b64 = await handler(event({ isBase64Encoded: true, body: Buffer.from(JSON.stringify({ code: CODE })).toString('base64') }));
    assert.equal(b64.statusCode, 200);
    assert.equal((await handler(event({ headers: { origin: 'https://evil.example' } }))).statusCode, 403);
    assert.equal((await handler({})).statusCode, 403);
  } finally {
    globalThis.fetch = realFetch;
    for (const k of Object.keys(env)) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; }
  }
});
