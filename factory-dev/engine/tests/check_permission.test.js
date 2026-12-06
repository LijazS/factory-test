'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const c = require(path.join(__dirname, '..', 'actions', 'check-permission', 'check_permission.js'));

function fake(permissionOrError) {
  const calls = [];
  const github = {
    rest: {
      repos: {
        getCollaboratorPermissionLevel: async (args) => {
          calls.push(args);
          if (permissionOrError instanceof Error) throw permissionOrError;
          return { data: { permission: permissionOrError } };
        },
      },
    },
  };
  const failures = [];
  const core = { info() {}, setFailed: (m) => failures.push(m) };
  const context = { repo: { owner: 'o', repo: 'r' } };
  return { github, core, context, calls, failures };
}

async function run(f, actor) {
  const old = process.env.ACTOR;
  if (actor === undefined) delete process.env.ACTOR;
  else process.env.ACTOR = actor;
  try {
    await c.main(f);
  } finally {
    if (old === undefined) delete process.env.ACTOR;
    else process.env.ACTOR = old;
  }
}

test('isAllowed accepts admin, maintain and write only', () => {
  for (const p of ['admin', 'maintain', 'write']) assert.strictEqual(c.isAllowed(p), true, p);
  for (const p of ['triage', 'read', 'none', undefined]) assert.strictEqual(c.isAllowed(p), false, String(p));
});

test('main passes for allowed permissions', async () => {
  for (const p of ['admin', 'maintain', 'write']) {
    const f = fake(p);
    await run(f, 'alice');
    assert.deepStrictEqual(f.failures, [], p);
    assert.deepStrictEqual(f.calls, [{ owner: 'o', repo: 'r', username: 'alice' }]);
  }
});

test('main fails for read and triage', async () => {
  for (const p of ['read', 'triage', 'none']) {
    const f = fake(p);
    await run(f, 'bob');
    assert.strictEqual(f.failures.length, 1, p);
    assert.match(f.failures[0], /bob/);
    assert.match(f.failures[0], new RegExp(p));
  }
});

test('main treats 404 as not allowed', async () => {
  const f = fake(Object.assign(new Error('Not Found'), { status: 404 }));
  await run(f, 'stranger');
  assert.strictEqual(f.failures.length, 1);
  assert.match(f.failures[0], /stranger/);
});

test('main fails on other API errors and on a missing actor', async () => {
  const f = fake(Object.assign(new Error('boom'), { status: 500 }));
  await run(f, 'alice');
  assert.deepStrictEqual(f.failures, ['boom']);
  const g = fake('admin');
  await run(g, undefined);
  assert.strictEqual(g.failures.length, 1);
  assert.strictEqual(g.calls.length, 0);
});
