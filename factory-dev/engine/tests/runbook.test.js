'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const rb = require(path.join(__dirname, '..', 'actions', 'runbook', 'runbook.js'));

const cfg = (runbooks) => ({ ops: { runbooks } });
const restart = { name: 'restart-api', description: 'Restart the API', repo: 'acme/infra', workflow: 'restart.yml', inputs: { service: 'api', graceful: true, wait: 30 } };

test('a configured runbook is returned with string inputs and the default environment', () => {
  const res = rb.validateRunbook(cfg([restart]), 'restart-api');
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(res.runbook.inputs, { service: 'api', graceful: 'true', wait: '30' });
  assert.strictEqual(res.runbook.environment, 'production-ops');
  assert.strictEqual(res.runbook.repo, 'acme/infra');
});

test('the environment comes from the runbook when set', () => {
  const res = rb.validateRunbook(cfg([{ ...restart, environment: 'prod-db-ops' }]), 'restart-api');
  assert.strictEqual(res.runbook.environment, 'prod-db-ops');
});

test('a runbook without inputs sends none', () => {
  const { inputs, ...bare } = restart;
  assert.deepStrictEqual(rb.validateRunbook(cfg([bare]), 'restart-api').runbook.inputs, {});
});

test('unknown, malformed and missing names are refused', () => {
  assert.match(rb.validateRunbook(cfg([restart]), 'drop-database').error, /No runbook named "drop-database".*restart-api/);
  assert.match(rb.validateRunbook(cfg([restart]), 'Restart API; rm').error, /not a runbook name/);
  assert.strictEqual(rb.validateRunbook(cfg([restart]), '').ok, false);
  assert.strictEqual(rb.validateRunbook({}, 'restart-api').ok, false);
  assert.match(rb.validateRunbook({}, 'restart-api').error, /known: none/);
});

test('a name defined twice is refused', () => {
  assert.match(rb.validateRunbook(cfg([restart, restart]), 'restart-api').error, /more than once/);
});

test('bad repo, workflow path or input type is refused', () => {
  assert.match(rb.validateRunbook(cfg([{ ...restart, repo: 'infra' }]), 'restart-api').error, /repo/);
  assert.match(rb.validateRunbook(cfg([{ ...restart, workflow: '../x.yml' }]), 'restart-api').error, /workflow/);
  assert.match(rb.validateRunbook(cfg([{ ...restart, workflow: '.github/workflows/x.yml' }]), 'restart-api').error, /workflow/);
  assert.match(rb.validateRunbook(cfg([{ ...restart, inputs: { a: { b: 1 } } }]), 'restart-api').error, /input "a"/);
});

test('suggestionProblems: existing names, at most 3, no repeats', () => {
  const c = cfg([restart, { ...restart, name: 'a' }, { ...restart, name: 'b' }, { ...restart, name: 'c' }]);
  assert.deepStrictEqual(rb.suggestionProblems(c, []), []);
  assert.deepStrictEqual(rb.suggestionProblems(c, ['restart-api', 'a', 'b']), []);
  assert.match(rb.suggestionProblems(c, ['restart-api', 'a', 'b', 'c']).join(), /at most 3/);
  assert.match(rb.suggestionProblems(c, ['a', 'a']).join(), /twice/);
  assert.match(rb.suggestionProblems(c, ['wipe-db']).join(), /"wipe-db" does not exist/);
  assert.match(rb.suggestionProblems(c, 'a').join(), /list/);
});

test('main sets outputs, and valid=false with the error for a bad name', () => {
  const out = {};
  const core = { setOutput: (k, v) => { out[k] = v; } };
  process.env.CONFIG_JSON = JSON.stringify(cfg([restart]));
  process.env.RUNBOOK = 'restart-api';
  rb.main({ core });
  assert.strictEqual(out.valid, 'true');
  assert.strictEqual(out.workflow, 'restart.yml');
  assert.deepStrictEqual(JSON.parse(out.inputs), { service: 'api', graceful: 'true', wait: '30' });
  const bad = {};
  process.env.RUNBOOK = 'nope';
  rb.main({ core: { setOutput: (k, v) => { bad[k] = v; } } });
  assert.strictEqual(bad.valid, 'false');
  assert.match(bad.error, /No runbook/);
  assert.strictEqual(bad.workflow, undefined);
});
