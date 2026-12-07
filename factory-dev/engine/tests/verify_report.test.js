'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const v = require(path.join(__dirname, '..', 'actions', 'verify', 'report.js'));

test('parseFailures reads FAIL lines only, in order, without duplicates', () => {
  const out = ['ok 1', 'FAIL: test_a', '  FAIL: indented is not a failure line', 'FAIL:test_b  ', 'FAIL: test_a', 'Traceback: FAIL: nope', 'FAIL: '].join('\r\n');
  assert.deepStrictEqual(v.parseFailures(out), ['test_a', 'test_b']);
  assert.deepStrictEqual(v.parseFailures(''), []);
  assert.deepStrictEqual(v.parseFailures(undefined), []);
});

test('parseFailures cleans names: control characters, backticks, length', () => {
  const [name] = v.parseFailures('FAIL: a`b\u001b[31mc\td' + 'x'.repeat(300));
  assert.ok(!/[`\u001b\t]/.test(name));
  assert.ok(name.length <= 120);
});

test('no holdout and no tests are neutral', () => {
  assert.strictEqual(v.summarize({ state: 'no_holdout' }).conclusion, 'neutral');
  assert.match(v.summarize({ state: 'no_holdout' }).title, /No hidden tests/);
  const r = v.summarize({ state: 'no_tests', app: 'shop', repoName: 'web' });
  assert.strictEqual(r.conclusion, 'neutral');
  assert.match(r.summary, /shop\/web\//);
});

test('a passing run is success and an error is failure', () => {
  assert.strictEqual(v.summarize({ state: 'ran', exitCode: '0', output: 'FAIL: x' }).conclusion, 'success');
  const r = v.summarize({ state: 'error', message: 'App not installed' });
  assert.strictEqual(r.conclusion, 'failure');
  assert.match(r.summary, /App not installed/);
});

test('a failing run lists failing test names and nothing else from the output', () => {
  const output = ['running tests', 'def test_secret_rule(): assert price(3) == 42', 'FAIL: test_price', 'AssertionError: expected 42', 'FAIL: test_total'].join('\n');
  const r = v.summarize({ state: 'ran', exitCode: '1', output, app: 'shop', repoName: 'web' });
  assert.strictEqual(r.conclusion, 'failure');
  assert.strictEqual(r.title, '2 hidden tests failed');
  assert.match(r.summary, /- `test_price`/);
  assert.match(r.summary, /- `test_total`/);
  for (const leaked of ['def test_secret_rule', 'assert price', 'AssertionError', 'running tests']) assert.ok(!r.summary.includes(leaked), leaked);
});

test('a failure without names, a timeout and a long list', () => {
  assert.match(v.summarize({ state: 'ran', exitCode: '2', output: 'boom' }).summary, /no failing test names/);
  assert.match(v.summarize({ state: 'ran', exitCode: '124', output: '' }).summary, /timed out/);
  const many = Array.from({ length: 60 }, (_, i) => `FAIL: t${i}`).join('\n');
  const r = v.summarize({ state: 'ran', exitCode: 1, output: many });
  assert.match(r.summary, /and 10 more/);
  assert.strictEqual(v.summarize({ state: 'ran', exitCode: 1, output: 'FAIL: one' }).title, '1 hidden test failed');
});

test('decide follows the step outcomes in order', () => {
  const ok = { PLAN_STATE: 'proceed', HOLDOUT_OUTCOME: 'success', FIND_STATE: 'found', APP_OUTCOME: 'success', RUN_EXIT: '1' };
  assert.deepStrictEqual(v.decide(ok), { state: 'ran' });
  assert.deepStrictEqual(v.decide({ ...ok, PLAN_STATE: 'no_holdout' }), { state: 'no_holdout' });
  assert.strictEqual(v.decide({ ...ok, PLAN_STATE: 'error', PLAN_MESSAGE: 'm' }).message, 'm');
  assert.strictEqual(v.decide({ ...ok, HOLDOUT_OUTCOME: 'failure', HOLDOUT_REPO: 'o/h' }).state, 'error');
  assert.strictEqual(v.decide({ ...ok, FIND_STATE: 'no_tests', FIND_MESSAGE: 'none' }).state, 'no_tests');
  assert.strictEqual(v.decide({ ...ok, APP_OUTCOME: 'failure' }).state, 'error');
  assert.strictEqual(v.decide({ ...ok, RUN_EXIT: '' }).state, 'error');
});

test('main creates one completed check run named factory/verify', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-'));
  const log = path.join(dir, 'verify.log');
  fs.writeFileSync(log, 'noise\nFAIL: test_price\n');
  const calls = [];
  const pr = { body: '<!-- factory:proof -->\n## Proof\n<!-- /factory:proof -->' };
  const github = { rest: {
    checks: { create: async (args) => { calls.push(args); return {}; } },
    pulls: { get: async () => ({ data: { body: pr.body } }), update: async (args) => { pr.body = args.body; return {}; } },
  } };
  const outputs = {};
  const core = { info() {}, warning() {}, setOutput: (k, val) => { outputs[k] = val; } };
  const context = { serverUrl: 'https://github.com', runId: 9, repo: { owner: 'o', repo: 'f' } };
  Object.assign(process.env, {
    TARGET_REPO: 'o/app', PR_NUMBER: '4', HEAD_SHA: 'a'.repeat(40), LOG_PATH: log, APP: 'shop', REPO_NAME: 'app',
    PLAN_STATE: 'proceed', HOLDOUT_OUTCOME: 'success', FIND_STATE: 'found', APP_OUTCOME: 'success', RUN_EXIT: '1',
  });
  await v.main({ github, core, context });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].name, 'factory/verify');
  assert.strictEqual(calls[0].owner, 'o');
  assert.strictEqual(calls[0].repo, 'app');
  assert.strictEqual(calls[0].conclusion, 'failure');
  assert.strictEqual(calls[0].status, 'completed');
  assert.match(calls[0].output.summary, /test_price/);
  assert.ok(!calls[0].output.summary.includes('noise'));
  assert.strictEqual(outputs.conclusion, 'failure');
  // The proof line has the conclusion and the title, never the failing test names.
  assert.match(pr.body, /- <!-- proof:verify -->factory\/verify: failure, 1 hidden test failed \(\[run\]\(https:\/\/github\.com\/o\/f\/actions\/runs\/9\)\)/);
  assert.ok(!pr.body.includes('test_price'));
  process.env.HEAD_SHA = 'x';
  await assert.rejects(() => v.main({ github, core, context }), /HEAD_SHA/);
});
