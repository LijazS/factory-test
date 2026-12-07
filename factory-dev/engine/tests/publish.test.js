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
  const keys = ['RESULT', 'KIND', 'ISSUE', 'TITLE', 'BASE', 'DRAFT', 'GITHUB_WORKSPACE', 'WORKSPACE', 'REPO'];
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

// ---- code-pr ----

const { execFileSync } = require('child_process');

test('parsePorcelain reads added, modified, deleted, untracked and renamed entries', () => {
  const out = [
    '?? new.txt',
    ' M mod.txt',
    ' D gone.txt',
    'D  staged-gone.txt',
    'R  new-name.txt',
    'old-name.txt',
    'A  added.txt',
    'MM both.txt',
    '?? dir/inner file.txt',
    '',
  ].join('\0');
  assert.deepStrictEqual(p.parsePorcelain(out), [
    { path: 'added.txt', deleted: false },
    { path: 'both.txt', deleted: false },
    { path: 'dir/inner file.txt', deleted: false },
    { path: 'gone.txt', deleted: true },
    { path: 'mod.txt', deleted: false },
    { path: 'new-name.txt', deleted: false },
    { path: 'new.txt', deleted: false },
    { path: 'old-name.txt', deleted: true },
    { path: 'staged-gone.txt', deleted: true },
  ]);
  assert.deepStrictEqual(p.parsePorcelain(''), []);
});

test('parsePorcelain keeps the original of a copy and skips ignored entries', () => {
  const out = ['C  copy.txt', 'orig.txt', '!! ignored.log', ''].join('\0');
  assert.deepStrictEqual(p.parsePorcelain(out), [{ path: 'copy.txt', deleted: false }]);
});

test('isPublishablePath skips .claude, .git and anything outside the workspace', () => {
  for (const ok of ['a.txt', 'src/a.js', '.github/workflows/x.yml', '.claudefile', 'x/.claude/y', 'sub/.mcp.json', 'sub/.factory-spec/a.md', '.factory-spec.txt']) {
    assert.ok(p.isPublishablePath(ok), ok);
  }
  for (const bad of ['.claude/agents/a.md', '.claude', '.mcp.json', '.factory-spec', '.factory-spec/spec.md', '.git/config', '../x', 'a/../../x', '/etc/passwd', '', 'a//b', 'a\\b']) {
    assert.ok(!p.isPublishablePath(bad), bad);
  }
});

test('slug, branch, title and body helpers', () => {
  assert.strictEqual(p.slugify('Add Coupon codes!'), 'add-coupon-codes');
  assert.strictEqual(p.slugify('!!!'), 'change');
  assert.ok(p.slugify('x'.repeat(100)).length <= 40);
  assert.strictEqual(p.pickSlug('from-env', 'from-out', 'T'), 'from-env');
  assert.strictEqual(p.pickSlug('', 'from-out', 'T'), 'from-out');
  assert.strictEqual(p.pickSlug('', undefined, 'My Title'), 'my-title');
  assert.throws(() => p.pickSlug('Bad Slug', undefined, 'T'), /Invalid slug/);
  assert.throws(() => p.pickSlug('a/../b', undefined, 'T'), /Invalid slug/);
  assert.strictEqual(p.codeBranch(12, 'coupons'), 'factory/12-coupons');
  assert.strictEqual(p.codePrTitle('bug', 'Fix it', 3), 'bug: Fix it (#3)');
  assert.strictEqual(p.codePrTitle('', 'Fix it', 3), 'feature: Fix it (#3)');
  assert.strictEqual(p.codePrTitle('Bad Type', 'Fix it', 3), 'feature: Fix it (#3)');
  const body = p.codePrBody({ issue: 12, prBody: '## What changed\n- x', summary: 'Done.' });
  assert.match(body, /## What changed/);
  assert.match(body, /Done\./);
  assert.match(body, /Part of #12\n$/);
  assert.strictEqual(p.codePrBody({ issue: 4, prBody: undefined, summary: '' }), 'Part of #4\n');
});

const PARENT_TREE = 'parent-tree';

function sh(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
}

// A git repo with one commit: a.txt, b.txt, dir/c.sh (executable).
function tempRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-code-'));
  sh(root, 'init', '-q');
  fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(root, 'b.txt'), 'b\n');
  fs.mkdirSync(path.join(root, 'dir'));
  fs.writeFileSync(path.join(root, 'dir', 'c.sh'), '#!/bin/sh\n', { mode: 0o755 });
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'init');
  return { root, sha: sh(root, 'rev-parse', 'HEAD') };
}

function fakeCode({ branchExists = false, refError = null, openPrs = [] } = {}) {
  const calls = [];
  const rec = (name, fn) => async (args) => {
    calls.push([name, args]);
    return fn ? fn(args) : {};
  };
  const github = {
    rest: {
      repos: { get: rec('repos.get', () => ({ data: { default_branch: 'main' } })) },
      git: {
        getRef: rec('getRef', () => {
          if (!branchExists) throw Object.assign(new Error('Not Found'), { status: 404 });
          return { data: { object: { sha: 'old-branch-sha' } } };
        }),
        getCommit: rec('getCommit', () => ({ data: { tree: { sha: PARENT_TREE } } })),
        createBlob: rec('createBlob', () => ({ data: { sha: `blob-${calls.length}` } })),
        createTree: rec('createTree', () => ({ data: { sha: 'new-tree' } })),
        createCommit: rec('createCommit', () => ({ data: { sha: 'new-commit' } })),
        createRef: rec('createRef', () => {
          if (refError) throw refError;
          return {};
        }),
        updateRef: rec('updateRef', () => {
          if (refError) throw refError;
          return {};
        }),
      },
      pulls: {
        list: rec('pulls.list', () => ({ data: openPrs })),
        update: rec('pulls.update'),
        create: rec('pulls.create', () => ({ data: { number: 88, html_url: 'https://github.com/o/r/pull/88' } })),
      },
    },
  };
  const failures = [];
  const outputs = {};
  const core = { info() {}, setFailed: (m) => failures.push(m), setOutput: (k, v) => (outputs[k] = v) };
  return { github, core, context: { repo: { owner: 'o', repo: 'r' }, runId: 77, serverUrl: 'https://github.com' }, calls, failures, outputs };
}

const CODE_RESULT = {
  status: 'success',
  summary: 'Built it.',
  outputs: { title: 'Coupons', pr_body: '## What changed\n- coupons' },
};

async function runCode(f, { root, sha, result = CODE_RESULT, env = {} }) {
  const resultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-code-result-'));
  fs.writeFileSync(path.join(resultDir, 'result.json'), JSON.stringify(result));
  const keys = ['RESULT', 'KIND', 'ISSUE', 'TITLE', 'BASE', 'DRAFT', 'GITHUB_WORKSPACE', 'WORKSPACE', 'PARENT_SHA', 'SLUG', 'TYPE', 'REPO', 'BRANCH_PREFIX'];
  const old = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, {
    RESULT: path.join(resultDir, 'result.json'),
    KIND: 'code-pr',
    ISSUE: '12',
    GITHUB_WORKSPACE: root,
    PARENT_SHA: sha,
    SLUG: 'coupons',
    TYPE: 'feature',
    ...env,
  });
  try {
    await p.main(f);
  } finally {
    for (const k of keys) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  }
}

test('code-pr: new branch with modified, added, deleted and skipped files', async () => {
  const { root, sha } = tempRepo();
  fs.writeFileSync(path.join(root, 'a.txt'), 'a changed\n');
  fs.rmSync(path.join(root, 'b.txt'));
  fs.mkdirSync(path.join(root, 'src', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'deep', 'new.js'), 'console.log(1);\n');
  fs.writeFileSync(path.join(root, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 });
  fs.mkdirSync(path.join(root, '.claude', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'agents', 'x.md'), 'scratch');

  const f = fakeCode();
  await runCode(f, { root, sha, env: { DRAFT: 'true' } });
  assert.deepStrictEqual(f.failures, []);

  const [tree] = named(f.calls, 'createTree');
  assert.strictEqual(tree.base_tree, PARENT_TREE);
  assert.deepStrictEqual(named(f.calls, 'getCommit'), [{ owner: 'o', repo: 'r', commit_sha: sha }]);
  const byPath = Object.fromEntries(tree.tree.map((t) => [t.path, t]));
  assert.deepStrictEqual(Object.keys(byPath).sort(), ['a.txt', 'b.txt', 'run.sh', 'src/deep/new.js']);
  assert.strictEqual(byPath['b.txt'].sha, null);
  assert.strictEqual(byPath['a.txt'].mode, '100644');
  assert.strictEqual(byPath['run.sh'].mode, '100755');
  assert.ok(byPath['a.txt'].sha && byPath['src/deep/new.js'].sha);
  const blobs = named(f.calls, 'createBlob').map((b) => Buffer.from(b.content, 'base64').toString());
  assert.deepStrictEqual(blobs.sort(), ['#!/bin/sh\n', 'a changed\n', 'console.log(1);\n']);

  const [commit] = named(f.calls, 'createCommit');
  assert.deepStrictEqual(commit.parents, [sha]);
  assert.strictEqual(commit.tree, 'new-tree');
  assert.strictEqual(commit.message, 'feature: Coupons (#12)');

  assert.strictEqual(named(f.calls, 'updateRef').length, 0);
  assert.deepStrictEqual(named(f.calls, 'createRef'), [{ owner: 'o', repo: 'r', ref: 'refs/heads/factory/12-coupons', sha: 'new-commit' }]);
  const [pr] = named(f.calls, 'pulls.create');
  assert.strictEqual(pr.title, 'feature: Coupons (#12)');
  assert.strictEqual(pr.head, 'factory/12-coupons');
  assert.strictEqual(pr.base, 'main');
  assert.strictEqual(pr.draft, true);
  assert.match(pr.body, /## What changed/);
  assert.match(pr.body, /Built it\./);
  assert.match(pr.body, /Part of #12/);
  assert.deepStrictEqual(f.outputs, { pr_number: '88', pr_url: 'https://github.com/o/r/pull/88', branch: 'factory/12-coupons' });
});

test('code-pr: the PR body carries the proof block built from the checks, and a second publish rewrites it', async () => {
  const { root, sha } = tempRepo();
  fs.writeFileSync(path.join(root, 'a.txt'), 'proof\n');
  const checks = [
    { name: 'repro_check', passed: true, detail: 'x', summary: 'repro test t.test.js fails without the fix and passes with it' },
    { name: 'slop_guard', passed: true, detail: 'slop-guard: 0 blocking, 0 warning(s)' },
  ];
  const f = fakeCode();
  await runCode(f, { root, sha, result: { ...CODE_RESULT, checks } });
  assert.deepStrictEqual(f.failures, []);
  const [pr] = named(f.calls, 'pulls.create');
  const block = pr.body.slice(pr.body.indexOf('<!-- factory:proof -->'), pr.body.indexOf('<!-- /factory:proof -->'));
  assert.match(block, /## Proof/);
  assert.match(block, /2 of 2 checks passed\./);
  assert.match(block, /`repro_check`: \*\*passed\*\*\. repro test t\.test\.js fails without the fix/);
  assert.match(block, /`slop_guard`: \*\*passed\*\*\. slop-guard: 0 blocking, 0 warning\(s\)/);
  assert.match(block, /\[workflow run\]\(https:\/\/github\.com\/o\/r\/actions\/runs\/77\)/);
  assert.match(block, /receipts\/12\/77\.json/);
  assert.ok(pr.body.indexOf('<!-- /factory:proof -->') < pr.body.indexOf('Part of #12'), 'proof comes before the Part of line');

  const again = fakeCode({ branchExists: true, openPrs: [{ number: 9, html_url: 'https://github.com/o/r/pull/9' }] });
  await runCode(again, { root, sha, result: { ...CODE_RESULT, checks: [{ name: 'only', passed: false, detail: 'd' }] } });
  const [updated] = named(again.calls, 'pulls.update');
  assert.strictEqual(updated.body.split('<!-- factory:proof -->').length, 2);
  assert.match(updated.body, /0 of 1 checks passed\./);
  assert.ok(!updated.body.includes('repro_check'));
});

test('code-pr: BRANCH_PREFIX moves the branch, for example qa/<issue>-<slug> in the holdout repo', async () => {
  const { root, sha } = tempRepo();
  fs.writeFileSync(path.join(root, 'a.txt'), 'qa\n');
  const f = fakeCode();
  await runCode(f, { root, sha, env: { BRANCH_PREFIX: 'qa', TYPE: 'qa' } });
  assert.deepStrictEqual(f.failures, []);
  assert.strictEqual(named(f.calls, 'createRef')[0].ref, 'refs/heads/qa/12-coupons');
  assert.strictEqual(f.outputs.branch, 'qa/12-coupons');
  assert.strictEqual(p.codeBranch(3, 'x', 'qa'), 'qa/3-x');
  assert.throws(() => p.codeBranch(3, 'x', 'Bad/../'), /Invalid branch prefix/);
});

test('code-pr: fast-forwards an existing branch without force and updates the open PR', async () => {
  const { root, sha } = tempRepo();
  fs.writeFileSync(path.join(root, 'a.txt'), 'again\n');
  const f = fakeCode({ branchExists: true, openPrs: [{ number: 9, html_url: 'https://github.com/o/r/pull/9' }] });
  await runCode(f, { root, sha, env: { SLUG: '', TITLE: 'From env' }, result: { status: 'success', summary: 's', outputs: { slug: 'out-slug' } } });
  assert.deepStrictEqual(f.failures, []);
  assert.strictEqual(named(f.calls, 'createRef').length, 0);
  assert.deepStrictEqual(named(f.calls, 'updateRef'), [{ owner: 'o', repo: 'r', ref: 'heads/factory/12-out-slug', sha: 'new-commit', force: false }]);
  assert.strictEqual(named(f.calls, 'pulls.create').length, 0);
  assert.strictEqual(named(f.calls, 'pulls.update')[0].pull_number, 9);
  assert.strictEqual(f.outputs.pr_number, '9');
  assert.strictEqual(f.outputs.branch, 'factory/12-out-slug');
});

test('code-pr: a branch that moved fails with a clear message', async () => {
  for (const branchExists of [true, false]) {
    const { root, sha } = tempRepo();
    fs.writeFileSync(path.join(root, 'a.txt'), 'x\n');
    const f = fakeCode({ branchExists, refError: Object.assign(new Error('Update is not a fast forward'), { status: 422 }) });
    await runCode(f, { root, sha });
    assert.deepStrictEqual(f.failures, ['branch moved; re-run revise from the latest branch head']);
    assert.strictEqual(named(f.calls, 'pulls.create').length, 0);
  }
});

test('code-pr: other ref errors are passed through', async () => {
  const { root, sha } = tempRepo();
  fs.writeFileSync(path.join(root, 'a.txt'), 'x\n');
  const f = fakeCode({ refError: Object.assign(new Error('Server Error'), { status: 500 }) });
  await runCode(f, { root, sha });
  assert.deepStrictEqual(f.failures, ['Server Error']);
});

test('code-pr: no changes fails and writes nothing (.claude alone does not count)', async () => {
  const { root, sha } = tempRepo();
  fs.mkdirSync(path.join(root, '.claude'));
  fs.writeFileSync(path.join(root, '.claude', 'x.md'), 'scratch');
  const f = fakeCode();
  await runCode(f, { root, sha });
  assert.deepStrictEqual(f.failures, ['bundle produced no changes']);
  assert.strictEqual(f.calls.length, 0);
});

test('code-pr: a deletion alone is a change and becomes a null-sha tree entry', async () => {
  const { root, sha } = tempRepo();
  fs.rmSync(path.join(root, 'dir', 'c.sh'));
  const f = fakeCode();
  await runCode(f, { root, sha });
  assert.deepStrictEqual(f.failures, []);
  assert.strictEqual(named(f.calls, 'createBlob').length, 0);
  assert.deepStrictEqual(named(f.calls, 'createTree')[0].tree, [{ path: 'dir/c.sh', mode: '100644', type: 'blob', sha: null }]);
});

test('code-pr: a rename becomes a delete plus an add', async () => {
  const { root, sha } = tempRepo();
  sh(root, 'mv', 'a.txt', 'renamed.txt');
  const f = fakeCode();
  await runCode(f, { root, sha });
  assert.deepStrictEqual(f.failures, []);
  const tree = named(f.calls, 'createTree')[0].tree;
  assert.deepStrictEqual(tree.map((t) => [t.path, t.sha === null]), [['a.txt', true], ['renamed.txt', false]]);
});

test('code-pr: bad input fails before any GitHub write', async () => {
  const cases = [
    { env: { PARENT_SHA: '' } },
    { env: { PARENT_SHA: 'abc123' } },
    { env: { SLUG: 'Bad Slug' } },
    { result: { ...CODE_RESULT, status: 'needs_human' } },
    { mutate: (root) => { sh(root, 'commit', '-q', '--allow-empty', '-m', 'agent committed'); } },
  ];
  for (const c of cases) {
    const { root, sha } = tempRepo();
    fs.writeFileSync(path.join(root, 'a.txt'), 'x\n');
    if (c.mutate) c.mutate(root);
    const f = fakeCode();
    await runCode(f, { root, sha, env: c.env, result: c.result });
    assert.strictEqual(f.failures.length, 1, JSON.stringify(c));
    assert.strictEqual(named(f.calls, 'createBlob').length, 0);
    assert.strictEqual(named(f.calls, 'createRef').length, 0);
    assert.strictEqual(named(f.calls, 'updateRef').length, 0);
  }
});

// ---- repo input (CONTRACTS.md section 8: publish to another repository) ----

test('targetRepo defaults to the current repo and rejects bad names', () => {
  const context = { repo: { owner: 'o', repo: 'r' } };
  assert.deepStrictEqual(p.targetRepo(context, ''), { owner: 'o', repo: 'r' });
  assert.deepStrictEqual(p.targetRepo(context, 'acme/shop-orders'), { owner: 'acme', repo: 'shop-orders' });
  for (const bad of ['shop', 'a/b/c', '../x', 'acme/', '/shop', 'a b/c']) {
    assert.throws(() => p.targetRepo(context, bad), /owner\/name/, bad);
  }
});

test('codePrTitle and codePrBody can name the work item in another repo', () => {
  assert.strictEqual(p.codePrTitle('feature', 'Coupons', 12, 'o/factory#12'), 'feature: Coupons (o/factory#12)');
  assert.match(p.codePrBody({ issue: 12, prBody: '', summary: '', ref: 'o/factory#12' }), /Part of o\/factory#12\n$/);
});

test('code-pr with repo: every call goes to that repo and the work item is written in full', async () => {
  const { root, sha } = tempRepo();
  fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n');
  const f = fakeCode();
  await runCode(f, { root, sha, env: { REPO: 'acme/shop' } });
  assert.deepStrictEqual(f.failures, []);
  const repoArgs = f.calls.map((c) => [c[1].owner, c[1].repo]);
  assert.ok(repoArgs.length > 5);
  for (const [owner, repo] of repoArgs) assert.deepStrictEqual([owner, repo], ['acme', 'shop']);
  const [pr] = named(f.calls, 'pulls.create');
  assert.strictEqual(pr.title, 'feature: Coupons (o/r#12)');
  assert.match(pr.body, /Part of o\/r#12/);
  assert.strictEqual(named(f.calls, 'pulls.list')[0].head, 'acme:factory/12-coupons');
  assert.strictEqual(f.outputs.branch, 'factory/12-coupons');
});

test('code-pr with the current repo as repo keeps the plain #issue wording', async () => {
  const { root, sha } = tempRepo();
  fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n');
  const f = fakeCode();
  await runCode(f, { root, sha, env: { REPO: 'O/R' } });
  assert.deepStrictEqual(f.failures, []);
  assert.strictEqual(named(f.calls, 'pulls.create')[0].title, 'feature: Coupons (#12)');
});

test('code-pr reads the changes from WORKSPACE when it is set', async () => {
  const { root, sha } = tempRepo();
  fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n');
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-other-'));
  const f = fakeCode();
  await runCode(f, { root: elsewhere, sha, env: { WORKSPACE: root } });
  assert.deepStrictEqual(f.failures, []);
  assert.strictEqual(named(f.calls, 'pulls.create').length, 1);
});

test('a bad repo fails before any GitHub write', async () => {
  const { root, sha } = tempRepo();
  fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n');
  const f = fakeCode();
  await runCode(f, { root, sha, env: { REPO: 'not-a-repo' } });
  assert.match(f.failures[0], /owner\/name/);
  assert.strictEqual(f.calls.length, 0);
});

test('spec-pr with repo writes to that repo', async () => {
  const f = fake();
  await run(f, { env: { REPO: 'acme/shop' } });
  assert.deepStrictEqual(f.failures, []);
  assert.deepStrictEqual(named(f.calls, 'createRef').map((c) => [c.owner, c.repo]), [['acme', 'shop']]);
  assert.strictEqual(named(f.calls, 'pulls.list')[0].head, 'acme:spec/12-coupons');
});
