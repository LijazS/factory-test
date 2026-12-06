'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const p = require(path.join(__dirname, '..', 'actions', 'publish', 'publish.js'));

const GOOD = { status: 'success', summary: 'Spec done.', outputs: { spec_dir: 'specs/0042-coupons' } };

test('validateResult returns the spec dir', () => {
  assert.strictEqual(p.validateResult(GOOD), 'specs/0042-coupons');
});

test('validateResult rejects bad results', () => {
  assert.throws(() => p.validateResult(null), /JSON object/);
  assert.throws(() => p.validateResult({ ...GOOD, status: 'needs_human' }), /needs_human/);
  assert.throws(() => p.validateResult({ status: 'success', summary: 'x' }), /spec_dir/);
  for (const dir of ['specs/42-x', 'specs/0042-', 'specs/0042-Up', 'specs/0042-a/b', '../specs/0042-a', 'specs/0042-a/../b', '/specs/0042-a', 5]) {
    assert.throws(() => p.validateResult({ status: 'success', summary: 'x', outputs: { spec_dir: dir } }), /spec_dir/, String(dir));
  }
});

test('branchFor uses the part after the 4-digit prefix', () => {
  assert.strictEqual(p.branchFor(12, 'specs/0042-coupons'), 'spec/12-coupons');
  assert.strictEqual(p.branchFor('7', 'specs/0001-multi-word-slug'), 'spec/7-multi-word-slug');
  assert.throws(() => p.branchFor(1, 'specs/bad'), /Invalid/);
});

test('prBody has issue, summary, files and the gate note', () => {
  const body = p.prBody({ issue: 12, summary: 'Spec done.', files: ['specs/0042-coupons/spec.md', 'specs/0042-coupons/plan.md'] });
  assert.match(body, /Spec for #12/);
  assert.match(body, /Spec done\./);
  assert.match(body, /- `specs\/0042-coupons\/spec\.md`/);
  assert.match(body, /- `specs\/0042-coupons\/plan\.md`/);
  assert.match(body, /Merging this PR approves the spec \(gate 1\)/);
});

function tempWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-test-'));
  fs.mkdirSync(path.join(root, 'specs', '0042-coupons', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(root, 'specs', '0042-coupons', 'spec.md'), '# Spec\n');
  fs.writeFileSync(path.join(root, 'specs', '0042-coupons', 'sub', 'notes.md'), 'notes');
  // Files outside the spec dir must be ignored.
  fs.mkdirSync(path.join(root, 'specs', '0043-other'), { recursive: true });
  fs.writeFileSync(path.join(root, 'specs', '0043-other', 'spec.md'), 'other');
  fs.writeFileSync(path.join(root, 'README.md'), 'readme');
  return root;
}

test('listSpecFiles lists files under the spec dir only, sorted', () => {
  const root = tempWorkspace();
  const files = p.listSpecFiles(root, 'specs/0042-coupons');
  assert.deepStrictEqual(files.map((f) => f.path), ['specs/0042-coupons/spec.md', 'specs/0042-coupons/sub/notes.md']);
  assert.strictEqual(fs.readFileSync(files[0].abs, 'utf8'), '# Spec\n');
});

test('listSpecFiles rejects symlinks, missing dirs, empty dirs and limits', () => {
  const root = tempWorkspace();
  fs.symlinkSync(path.join(root, 'README.md'), path.join(root, 'specs', '0042-coupons', 'link.md'));
  assert.throws(() => p.listSpecFiles(root, 'specs/0042-coupons'), /Symlinks/);

  assert.throws(() => p.listSpecFiles(root, 'specs/0099-missing'), /does not exist/);

  fs.mkdirSync(path.join(root, 'specs', '0050-empty'));
  assert.throws(() => p.listSpecFiles(root, 'specs/0050-empty'), /No files/);

  fs.mkdirSync(path.join(root, 'specs', '0051-many'));
  for (let i = 0; i < 51; i++) fs.writeFileSync(path.join(root, 'specs', '0051-many', `f${i}.md`), 'x');
  assert.throws(() => p.listSpecFiles(root, 'specs/0051-many'), /More than 50/);

  fs.mkdirSync(path.join(root, 'specs', '0052-big'));
  fs.writeFileSync(path.join(root, 'specs', '0052-big', 'big.bin'), Buffer.alloc(1024 * 1024 + 1));
  assert.throws(() => p.listSpecFiles(root, 'specs/0052-big'), /1 MB/);
});

test('listSpecFiles rejects a spec dir that is a symlink', () => {
  const root = tempWorkspace();
  fs.symlinkSync(path.join(root, 'specs', '0043-other'), path.join(root, 'specs', '0060-link'));
  assert.throws(() => p.listSpecFiles(root, 'specs/0060-link'), /real folder/);
});

// ---- main() with a fake github object ----

function fake({ branchExists = false, openPrs = [], defaultBranch = 'main' } = {}) {
  const calls = [];
  const rec = (name, fn) => async (args) => {
    calls.push([name, args]);
    return fn ? fn(args) : {};
  };
  const github = {
    rest: {
      repos: { get: rec('repos.get', () => ({ data: { default_branch: defaultBranch } })) },
      git: {
        getRef: rec('getRef', ({ ref }) => {
          if (ref.startsWith('heads/spec/') && !branchExists) throw Object.assign(new Error('Not Found'), { status: 404 });
          return { data: { object: { sha: ref.startsWith('heads/spec/') ? 'old-branch-sha' : 'base-sha' } } };
        }),
        getCommit: rec('getCommit', () => ({ data: { tree: { sha: 'base-tree' } } })),
        createBlob: rec('createBlob', () => ({ data: { sha: `blob-${calls.length}` } })),
        createTree: rec('createTree', () => ({ data: { sha: 'new-tree' } })),
        createCommit: rec('createCommit', () => ({ data: { sha: 'new-commit' } })),
        createRef: rec('createRef'),
        updateRef: rec('updateRef'),
      },
      pulls: {
        list: rec('pulls.list', () => ({ data: openPrs })),
        update: rec('pulls.update'),
        create: rec('pulls.create', () => ({ data: { number: 77, html_url: 'https://github.com/o/r/pull/77' } })),
      },
    },
  };
  const failures = [];
  const outputs = {};
  const core = { info() {}, setFailed: (m) => failures.push(m), setOutput: (k, v) => (outputs[k] = v) };
  const context = { repo: { owner: 'o', repo: 'r' } };
  return { github, core, context, calls, failures, outputs };
}

const named = (calls, name) => calls.filter((c) => c[0] === name).map((c) => c[1]);

async function run(f, { result = GOOD, env = {} } = {}) {
  const root = tempWorkspace();
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(result));
  const keys = ['RESULT', 'KIND', 'ISSUE', 'TITLE', 'BASE', 'DRAFT', 'GITHUB_WORKSPACE'];
  const old = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, { RESULT: 'result.json', KIND: 'spec-pr', ISSUE: '12', GITHUB_WORKSPACE: root, ...env });
  try {
    await p.main(f);
  } finally {
    for (const k of keys) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  }
}

test('main creates the commit, the ref and a new PR', async () => {
  const f = fake();
  await run(f, { result: { ...GOOD, outputs: { ...GOOD.outputs, title: 'Coupons' } }, env: { DRAFT: 'true' } });
  assert.deepStrictEqual(f.failures, []);

  assert.strictEqual(named(f.calls, 'createBlob').length, 2);
  assert.strictEqual(named(f.calls, 'createBlob')[0].encoding, 'base64');
  assert.strictEqual(Buffer.from(named(f.calls, 'createBlob')[0].content, 'base64').toString(), '# Spec\n');
  const [tree] = named(f.calls, 'createTree');
  assert.strictEqual(tree.base_tree, 'base-tree');
  assert.deepStrictEqual(tree.tree.map((t) => t.path), ['specs/0042-coupons/spec.md', 'specs/0042-coupons/sub/notes.md']);
  assert.ok(tree.tree.every((t) => t.mode === '100644' && t.type === 'blob'));
  const [commit] = named(f.calls, 'createCommit');
  assert.strictEqual(commit.message, 'Spec for #12: Coupons');
  assert.deepStrictEqual(commit.parents, ['base-sha']);
  assert.strictEqual(commit.tree, 'new-tree');

  assert.strictEqual(named(f.calls, 'updateRef').length, 0);
  assert.deepStrictEqual(named(f.calls, 'createRef'), [{ owner: 'o', repo: 'r', ref: 'refs/heads/spec/12-coupons', sha: 'new-commit' }]);

  const [list] = named(f.calls, 'pulls.list');
  assert.strictEqual(list.head, 'o:spec/12-coupons');
  assert.strictEqual(list.state, 'open');
  const [pr] = named(f.calls, 'pulls.create');
  assert.strictEqual(pr.title, 'Spec: Coupons (#12)');
  assert.strictEqual(pr.head, 'spec/12-coupons');
  assert.strictEqual(pr.base, 'main');
  assert.strictEqual(pr.draft, true);
  assert.match(pr.body, /Spec for #12/);
  assert.match(pr.body, /Spec done\./);
  assert.match(pr.body, /gate 1/);
  assert.deepStrictEqual(f.outputs, { pr_number: '77', pr_url: 'https://github.com/o/r/pull/77', branch: 'spec/12-coupons' });
});

test('main uses the base input and the TITLE env, with a fallback title', async () => {
  const f = fake();
  await run(f, { env: { BASE: 'develop', TITLE: 'From env' } });
  assert.deepStrictEqual(f.failures, []);
  assert.strictEqual(named(f.calls, 'repos.get').length, 0);
  assert.strictEqual(named(f.calls, 'getRef')[0].ref, 'heads/develop');
  assert.strictEqual(named(f.calls, 'pulls.create')[0].title, 'Spec: From env (#12)');
  assert.strictEqual(named(f.calls, 'pulls.create')[0].base, 'develop');
  assert.strictEqual(named(f.calls, 'pulls.create')[0].draft, false);

  const g = fake();
  await run(g);
  assert.strictEqual(named(g.calls, 'pulls.create')[0].title, 'Spec: work item (#12)');
});

test('main is idempotent: existing ref is force-updated and the open PR body is updated', async () => {
  const f = fake({ branchExists: true, openPrs: [{ number: 5, html_url: 'https://github.com/o/r/pull/5' }] });
  await run(f);
  assert.deepStrictEqual(f.failures, []);
  assert.strictEqual(named(f.calls, 'createRef').length, 0);
  assert.deepStrictEqual(named(f.calls, 'updateRef'), [{ owner: 'o', repo: 'r', ref: 'heads/spec/12-coupons', sha: 'new-commit', force: true }]);
  assert.strictEqual(named(f.calls, 'pulls.create').length, 0);
  const [upd] = named(f.calls, 'pulls.update');
  assert.strictEqual(upd.pull_number, 5);
  assert.match(upd.body, /Spec for #12/);
  assert.strictEqual(f.outputs.pr_number, '5');
  assert.strictEqual(f.outputs.pr_url, 'https://github.com/o/r/pull/5');
  assert.strictEqual(f.outputs.branch, 'spec/12-coupons');
});

test('main fails cleanly on bad input and writes nothing', async () => {
  const cases = [
    { env: { ISSUE: 'abc' } },
    { env: { KIND: 'nope' } },
    { env: { DRAFT: 'maybe' } },
    { env: { RESULT: 'missing.json' } },
    { result: { ...GOOD, status: 'failed' } },
    { result: { status: 'success', summary: 'x', outputs: { spec_dir: 'specs/bad' } } },
    { result: { status: 'success', summary: 'x', outputs: { spec_dir: 'specs/0099-absent' } } },
  ];
  for (const c of cases) {
    const f = fake();
    await run(f, c);
    assert.strictEqual(f.failures.length, 1, JSON.stringify(c));
    assert.strictEqual(named(f.calls, 'createBlob').length, 0);
    assert.strictEqual(named(f.calls, 'createRef').length, 0);
    assert.strictEqual(named(f.calls, 'pulls.create').length, 0);
  }
});
