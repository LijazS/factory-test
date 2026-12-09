'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const id = require(path.join(__dirname, '..', 'actions', 'identity', 'identity.js'));

const okFetch = (login, calls = []) => async (url, opts) => {
  calls.push({ url, opts });
  return { ok: true, status: 200, json: async () => ({ login }) };
};

test('github-token is the default when mode is empty or unset', async () => {
  for (const mode of ['', undefined, '  ']) {
    const r = await id.pick({ mode, fallbackToken: 'ghs_builtin' });
    assert.deepStrictEqual(r, { token: 'ghs_builtin', botLogin: 'github-actions[bot]' });
  }
});

test('github-token ignores app and client tokens', async () => {
  const r = await id.pick({ mode: 'github-token', appToken: 'a', appSlug: 's', clientToken: 'c', fallbackToken: 'b' });
  assert.strictEqual(r.token, 'b');
});

test('github-token without a built-in token fails', async () => {
  await assert.rejects(id.pick({ mode: 'github-token' }), /No built-in token/);
});

test('client-app uses the app token and slug[bot]', async () => {
  const r = await id.pick({ mode: 'client-app', appToken: 'ghs_app', appSlug: 'acme-factory', fallbackToken: 'b' });
  assert.deepStrictEqual(r, { token: 'ghs_app', botLogin: 'acme-factory[bot]' });
});

test('client-app without an app token names the missing secrets', async () => {
  await assert.rejects(id.pick({ mode: 'client-app', fallbackToken: 'b' }), /FACTORY_APP_ID and FACTORY_APP_PRIVATE_KEY/);
});

test('client-app without a slug fails', async () => {
  await assert.rejects(id.pick({ mode: 'client-app', appToken: 'a' }), /slug/);
});

test('client-token uses the token and the login from GET /user', async () => {
  const calls = [];
  const r = await id.pick({ mode: 'client-token', clientToken: 'pat_x', fetchFn: okFetch('svc-factory', calls), apiUrl: 'https://ghe.example/api/v3' });
  assert.deepStrictEqual(r, { token: 'pat_x', botLogin: 'svc-factory' });
  assert.strictEqual(calls[0].url, 'https://ghe.example/api/v3/user');
  assert.strictEqual(calls[0].opts.headers.Authorization, 'Bearer pat_x');
});

test('client-token without the secret names FACTORY_CLIENT_TOKEN', async () => {
  await assert.rejects(id.pick({ mode: 'client-token', fetchFn: okFetch('x') }), /FACTORY_CLIENT_TOKEN/);
});

test('client-token fails clearly when GET /user fails, errors, or has no login', async () => {
  await assert.rejects(id.pick({ mode: 'client-token', clientToken: 't', fetchFn: async () => ({ ok: false, status: 401 }) }), /GET \/user returned 401/);
  await assert.rejects(id.pick({ mode: 'client-token', clientToken: 't', fetchFn: async () => { throw new Error('boom'); } }), /GET \/user failed: boom/);
  await assert.rejects(id.pick({ mode: 'client-token', clientToken: 't', fetchFn: async () => ({ ok: true, status: 200, json: async () => ({}) }) }), /no login/);
});

test('unknown mode and unknown need fail', async () => {
  await assert.rejects(id.pick({ mode: 'app', fallbackToken: 'b' }), /Unknown FACTORY_IDENTITY/);
  await assert.rejects(id.pick({ mode: 'github-token', fallbackToken: 'b', needs: 'cross-repos' }), /Unknown identity need/);
});

test('every need fails in github-token mode with the Person mode hint', async () => {
  for (const need of Object.keys(id.NEEDS)) {
    await assert.rejects(
      id.pick({ mode: 'github-token', fallbackToken: 'b', needs: need }),
      (e) => e.message.startsWith(`This step needs a client identity (${id.NEEDS[need]}).`) && /FACTORY_IDENTITY variable to client-app or client-token/.test(e.message) && /Person mode/.test(e.message),
      need,
    );
  }
});

test('several needs are all named; empty parts are ignored', async () => {
  await assert.rejects(id.pick({ mode: 'github-token', fallbackToken: 'b', needs: 'cross-repo, workflow-files,' }), /cross-repo access, workflow-file changes/);
  assert.deepStrictEqual(id.parseNeeds(' , '), []);
});

test('needs do not block client modes', async () => {
  const all = Object.keys(id.NEEDS).join(',');
  assert.strictEqual((await id.pick({ mode: 'client-app', appToken: 'a', appSlug: 's', needs: all })).token, 'a');
  assert.strictEqual((await id.pick({ mode: 'client-token', clientToken: 'c', needs: all, fetchFn: okFetch('u') })).token, 'c');
});

function runMain(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-'));
  const out = path.join(dir, 'out');
  const genv = path.join(dir, 'env');
  fs.writeFileSync(out, '');
  fs.writeFileSync(genv, '');
  let stdout = '';
  const w = process.stdout.write;
  process.stdout.write = (s) => { stdout += s; return true; };
  const code = process.exitCode;
  return id.main({ GITHUB_OUTPUT: out, GITHUB_ENV: genv, ...env }).then(() => {
    process.stdout.write = w;
    const failed = process.exitCode === 1;
    process.exitCode = code;
    return { stdout, failed, output: fs.readFileSync(out, 'utf8'), env: fs.readFileSync(genv, 'utf8') };
  });
}

test('main masks tokens before anything else, writes outputs and FACTORY_BOT_LOGIN, never echoes the token elsewhere', async () => {
  const r = await runMain({ IDENTITY_MODE: 'client-app', IDENTITY_APP_TOKEN: 'ghs_secret', IDENTITY_APP_SLUG: 'acme', IDENTITY_FALLBACK_TOKEN: 'ghs_builtin' });
  assert.ok(!r.failed);
  assert.ok(r.stdout.startsWith('::add-mask::ghs_secret'));
  assert.ok(r.stdout.includes('::add-mask::ghs_builtin'));
  assert.strictEqual(r.stdout.replace(/::add-mask::.*\n/g, '').includes('ghs_secret'), false);
  assert.strictEqual(r.output, 'token=ghs_secret\nbot-login=acme[bot]\n');
  assert.strictEqual(r.env, 'FACTORY_BOT_LOGIN=acme[bot]\n');
});

test('main in github-token mode exports github-actions[bot]', async () => {
  const r = await runMain({ IDENTITY_MODE: '', IDENTITY_FALLBACK_TOKEN: 'ghs_builtin' });
  assert.strictEqual(r.output, 'token=ghs_builtin\nbot-login=github-actions[bot]\n');
  assert.strictEqual(r.env, 'FACTORY_BOT_LOGIN=github-actions[bot]\n');
});

test('main fails with an error annotation, no outputs, and does not leak the token', async () => {
  const r = await runMain({ IDENTITY_MODE: 'github-token', IDENTITY_FALLBACK_TOKEN: 'ghs_builtin', IDENTITY_NEEDS: 'cross-repo' });
  assert.ok(r.failed);
  assert.match(r.stdout, /::error title=Factory identity::This step needs a client identity \(cross-repo access\)/);
  assert.strictEqual(r.output, '');
  assert.strictEqual(r.env, '');
  assert.strictEqual(r.stdout.replace(/::add-mask::.*\n/g, '').includes('ghs_builtin'), false);
});
