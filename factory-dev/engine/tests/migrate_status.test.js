'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { decide } = require(path.join(__dirname, '..', 'actions', 'publish', 'migrate_status.js'));

const PR = { ref: 'o/r#9', url: 'https://github.com/o/r/pull/9', branch: 'factory/12-migrate-ci' };
const RESULT = { status: 'success', summary: '2 mapped.', checks: [{ name: 'a', passed: true }, { name: 'b', passed: true }] };

test('a published migration moves the item to code review with the proof counts', () => {
  const out = decide({ state: 'done', status: 'success', result: RESULT, published: true, pr: PR });
  assert.strictEqual(out.stage, 'code-review');
  assert.strictEqual(out.labels, '');
  assert.match(out.message, /Pull request ready for review: https:\/\/github.com\/o\/r\/pull\/9/);
  assert.deepStrictEqual(out.meta, { prs: ['o/r#9'], branch: 'factory/12-migrate-ci', proof: { pr: 'o/r#9', checks_passed: 2, checks_total: 2 } });
});

test('a failed check asks for a person and names the check', () => {
  const result = { status: 'needs_human', summary: 'x', checks: [{ name: 'actions_pinned', passed: false }] };
  const out = decide({ state: 'done', status: 'needs_human', result, published: false });
  assert.strictEqual(out.stage, 'building');
  assert.strictEqual(out.labels, 'stage:needs-human');
  assert.match(out.message, /check\(s\) failed: actions_pinned/);
  assert.match(out.message, /local\.py migrate-ci/);
});

test('a publish failure, a clean stop and a crash each say what happened', () => {
  assert.match(decide({ state: 'done', status: 'success', result: RESULT, published: false }).message, /could not be published/);
  const stopped = decide({ state: 'stopped', stop: { stage: 'building', labels: 'stage:needs-human', message: 'The migration could not start: no .gitlab-ci.yml' } });
  assert.match(stopped.message, /could not start/);
  assert.strictEqual(stopped.labels, 'stage:needs-human');
  for (const state of ['crashed', 'missing', '']) assert.match(decide({ state }).message, /crashed/);
});
