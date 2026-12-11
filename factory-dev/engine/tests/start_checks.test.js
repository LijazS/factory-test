'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const s = require(path.join(__dirname, '..', 'actions', 'publish', 'start-checks.js'));

test('plan: review and verify for each pull request of this repository, once', () => {
  assert.deepStrictEqual(s.plan(['acme/shop#12', 'acme/web#3', 'ACME/Shop#12', 'acme/shop#14'], 'acme/shop'), [
    { workflow: 'factory-review.yml', pr: '12' }, { workflow: 'factory-verify.yml', pr: '12' },
    { workflow: 'factory-review.yml', pr: '14' }, { workflow: 'factory-verify.yml', pr: '14' },
  ]);
});

test('plan: anything that is not owner/name#number is ignored', () => {
  assert.deepStrictEqual(s.plan(['acme/shop#0', 'acme/shop#1; echo', 'shop#2', 7, null], 'acme/shop'), []);
  assert.deepStrictEqual(s.plan('acme/shop#1', 'acme/shop'), []);
});

function fakeGithub({ failOn } = {}) {
  const calls = [];
  return {
    calls,
    rest: {
      repos: { get: async () => ({ data: { default_branch: 'main' } }) },
      actions: {
        createWorkflowDispatch: async (args) => {
          if (args.workflow_id === failOn) throw new Error('nope');
          calls.push(args);
        },
      },
    },
  };
}

function fakeCore() {
  const warnings = [];
  return { warnings, warning: (m) => warnings.push(m), info: () => {} };
}

test('main: dispatches on the default branch with the pr input; a failed dispatch only warns', async () => {
  process.env.GITHUB_REPOSITORY = 'acme/shop';
  process.env.PRS = JSON.stringify(['acme/shop#23']);
  const github = fakeGithub({ failOn: 'factory-review.yml' });
  const core = fakeCore();
  await s.main({ github, core });
  assert.deepStrictEqual(github.calls, [{ owner: 'acme', repo: 'shop', workflow_id: 'factory-verify.yml', ref: 'main', inputs: { pr: '23', repo: '' } }]);
  assert.strictEqual(core.warnings.length, 1);
  assert.match(core.warnings[0], /factory-review\.yml for #23/);
});

test('main: bad PRS warns and dispatches nothing', async () => {
  process.env.GITHUB_REPOSITORY = 'acme/shop';
  process.env.PRS = 'not json';
  const github = fakeGithub();
  const core = fakeCore();
  await s.main({ github, core });
  assert.strictEqual(github.calls.length, 0);
  assert.strictEqual(core.warnings.length, 1);
});
