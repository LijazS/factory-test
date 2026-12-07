'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const p = require(path.join(__dirname, '..', 'actions', 'publish', 'publish.js'));
const r = require(path.join(__dirname, '..', 'actions', 'publish', 'review.js'));

const PATCH = ['@@ -1,3 +1,4 @@', ' one', '-two', '+two changed', '+two b', ' three', '@@ -10,2 +11,2 @@', ' ten', '-eleven', '+eleven new', '\\ No newline at end of file'].join('\n');

const finding = (over = {}) => ({ path: 'a.py', line: 2, severity: 'medium', message: 'Check this.', ...over });
const GOOD = (over = {}, findings = [finding()]) => ({
  status: 'success',
  summary: 'x',
  outputs: { verdict: 'comment', review_body: 'Looks mostly fine.', findings, ...over },
});

test('parsePatchLines lists added and unchanged new-side lines, not removed ones', () => {
  assert.deepStrictEqual([...r.parsePatchLines(PATCH)], [1, 2, 3, 4, 11, 12]);
  assert.deepStrictEqual([...r.parsePatchLines('')], []);
  assert.deepStrictEqual([...r.parsePatchLines('@@ -1,2 +0,0 @@\n-a\n-b\n')], []);
  assert.deepStrictEqual([...r.parsePatchLines('@@ -0,0 +1,2 @@\n+a\n+b\n')], [1, 2]);
});

test('diffLinesFromFiles skips files without a patch', () => {
  const map = r.diffLinesFromFiles([{ filename: 'a.py', patch: PATCH }, { filename: 'big.bin' }]);
  assert.deepStrictEqual([...map.keys()], ['a.py']);
});

test('validateReviewResult accepts a good result and normalises findings', () => {
  const out = r.validateReviewResult(GOOD({}, [finding({ line: null, severity: 'weird' }), { message: 'general' }]));
  assert.strictEqual(out.verdict, 'comment');
  assert.deepStrictEqual(out.findings[0], { path: 'a.py', line: null, severity: 'medium', message: 'Check this.' });
  assert.deepStrictEqual(out.findings[1], { path: '', line: null, severity: 'medium', message: 'general' });
});

test('validateReviewResult rejects bad results', () => {
  assert.throws(() => r.validateReviewResult(null), /JSON object/);
  assert.throws(() => r.validateReviewResult({ status: 'needs_human', summary: 'x' }), /needs_human/);
  assert.throws(() => r.validateReviewResult(GOOD({ verdict: 'approved' })), /verdict/);
  assert.throws(() => r.validateReviewResult(GOOD({ review_body: ' ' })), /review_body/);
  assert.throws(() => r.validateReviewResult(GOOD({ findings: 'x' })), /findings must be a list/);
  assert.throws(() => r.validateReviewResult(GOOD({}, [{ path: 'a' }])), /findings\[0\]/);
});

test('needsHuman only for request_changes with a high finding', () => {
  const high = [finding({ severity: 'high' })];
  assert.strictEqual(r.needsHuman('request_changes', high), true);
  assert.strictEqual(r.needsHuman('request_changes', [finding()]), false);
  assert.strictEqual(r.needsHuman('comment', high), false);
  assert.strictEqual(r.needsHuman('approve', []), false);
});

test('buildReview: inline comments for lines in the diff, the rest in the body, event is always COMMENT', () => {
  const diffLines = r.diffLinesFromFiles([{ filename: 'a.py', patch: PATCH }]);
  const findings = [
    finding({ line: 2 }),
    finding({ line: 7, message: 'Outside the diff.' }),
    finding({ path: 'other.py', line: 1, message: 'File not in the diff.' }),
    finding({ path: 'a.py', line: null, severity: 'low', message: 'Whole change.' }),
  ];
  for (const verdict of ['approve', 'comment', 'request_changes']) {
    const review = r.buildReview({ verdict, reviewBody: 'Body text.', findings, diffLines, runUrl: 'https://x/run' });
    assert.strictEqual(review.event, 'COMMENT');
    assert.deepStrictEqual(review.comments, [{ path: 'a.py', line: 2, side: 'RIGHT', body: '**medium**: Check this.' }]);
    assert.match(review.body, /Body text\./);
    assert.match(review.body, /`a\.py:7`: Outside the diff\./);
    assert.match(review.body, /`other\.py:1`: File not in the diff\./);
    assert.match(review.body, /\*\*low\*\* `a\.py`: Whole change\./);
    assert.match(review.body, /1 more finding\(s\) are inline/);
    assert.match(review.body, /\[Run details\]\(https:\/\/x\/run\)/);
  }
  const approve = r.buildReview({ verdict: 'approve', reviewBody: 'b', findings: [], diffLines, runUrl: '' });
  assert.match(approve.body, /A person still has to approve/);
  assert.doesNotMatch(approve.body, /Findings/);
});

test('buildReview caps inline comments and the body length', () => {
  const diffLines = new Map([['a.py', new Set([1])]]);
  const many = Array.from({ length: 60 }, () => finding({ line: 1 }));
  const review = r.buildReview({ verdict: 'comment', reviewBody: 'x'.repeat(70000), findings: many, diffLines, runUrl: '' });
  assert.strictEqual(review.comments.length, 50);
  assert.ok(review.body.length <= 60000);
  assert.match(review.body, /\(truncated\)$/);
});

test('resolveRepo', () => {
  assert.deepStrictEqual(r.resolveRepo('', { owner: 'o', repo: 'r' }), { owner: 'o', repo: 'r' });
  assert.deepStrictEqual(r.resolveRepo('acme/shop', { owner: 'o', repo: 'r' }), { owner: 'acme', repo: 'shop' });
  assert.throws(() => r.resolveRepo('acme', { owner: 'o', repo: 'r' }), /owner\/name/);
});

// ---- through publish.main with a fake github ----

function fake({ state = 'open', files = [{ filename: 'a.py', patch: PATCH }], reviewError = null, body = 'PR text' } = {}) {
  const calls = [];
  const pr = { body };
  const github = {
    paginate: async (fn, args) => {
      calls.push(['paginate', args]);
      return files;
    },
    rest: {
      pulls: {
        listFiles: () => {},
        get: async (args) => {
          calls.push(['pulls.get', args]);
          return { data: { state, number: args.pull_number, body: pr.body, html_url: 'https://github.com/o/r/pull/9', head: { sha: 'head-sha', ref: 'factory/12-coupons' } } };
        },
        update: async (args) => {
          calls.push(['pulls.update', args]);
          pr.body = args.body;
          return {};
        },
        createReview: async (args) => {
          calls.push(['createReview', args]);
          if (reviewError && args.comments.length > 0) throw reviewError;
          return { data: { id: 555 } };
        },
      },
    },
  };
  const failures = [];
  const outputs = {};
  const warnings = [];
  const core = { info() {}, warning: (m) => warnings.push(m), setFailed: (m) => failures.push(m), setOutput: (k, v) => (outputs[k] = v) };
  return { github, core, context: { repo: { owner: 'o', repo: 'r' }, runId: 42, serverUrl: 'https://github.com' }, calls, failures, outputs, warnings, pr };
}

async function run(f, { result = GOOD(), env = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-review-'));
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(result));
  const keys = ['RESULT', 'KIND', 'ISSUE', 'PR', 'REPO', 'GITHUB_WORKSPACE', 'WORKSPACE'];
  const old = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, { RESULT: 'result.json', KIND: 'review', ISSUE: '12', PR: '9', GITHUB_WORKSPACE: root, ...env });
  try {
    await p.main(f);
  } finally {
    for (const k of keys) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  }
}

const named = (calls, name) => calls.filter((c) => c[0] === name).map((c) => c[1]);

test('main posts one COMMENT review on the head commit with inline comments', async () => {
  const f = fake();
  await run(f, { result: GOOD({ verdict: 'request_changes' }, [finding({ line: 2, severity: 'high' }), finding({ line: 99 })]) });
  assert.deepStrictEqual(f.failures, []);
  const [review] = named(f.calls, 'createReview');
  assert.strictEqual(named(f.calls, 'createReview').length, 1);
  assert.deepStrictEqual({ owner: review.owner, repo: review.repo, pull_number: review.pull_number }, { owner: 'o', repo: 'r', pull_number: 9 });
  assert.strictEqual(review.event, 'COMMENT');
  assert.strictEqual(review.commit_id, 'head-sha');
  assert.strictEqual(review.comments.length, 1);
  assert.strictEqual(review.comments[0].line, 2);
  assert.match(review.body, /a\.py:99/);
  assert.match(review.body, /actions\/runs\/42/);
  assert.deepStrictEqual(f.outputs, {
    pr_number: '9',
    pr_url: 'https://github.com/o/r/pull/9',
    branch: 'factory/12-coupons',
    review_id: '555',
    verdict: 'request_changes',
    needs_human: 'true',
  });
});

test('main adds the verdict to the proof block of the PR body, and a second review replaces that line', async () => {
  const f = fake({ body: 'Intro\n\n<!-- factory:proof -->\n## Proof\n\n- `x`: **passed**\n<!-- /factory:proof -->\n' });
  await run(f, { result: GOOD({ verdict: 'comment' }, [finding()]) });
  assert.deepStrictEqual(f.failures, []);
  assert.match(f.pr.body, /- <!-- proof:review -->Factory review: comment, 1 finding \(\[run\]\(https:\/\/github\.com\/o\/r\/actions\/runs\/42\)\)\n<!-- \/factory:proof -->/);
  await run(f, { result: GOOD({ verdict: 'approve' }, []) });
  assert.strictEqual(f.pr.body.split('proof:review').length, 2);
  assert.match(f.pr.body, /Factory review: approve, 0 findings/);
  assert.ok(f.pr.body.startsWith('Intro'));
});

test('a proof block that cannot be updated only warns; the review is still posted', async () => {
  const f = fake();
  f.github.rest.pulls.update = async () => { throw new Error('Resource not accessible'); };
  await run(f);
  assert.deepStrictEqual(f.failures, []);
  assert.strictEqual(f.outputs.review_id, '555');
  assert.match(f.warnings[0], /proof block.*Resource not accessible/);
});

test('main never sends APPROVE, whatever the verdict', async () => {
  for (const verdict of ['approve', 'comment', 'request_changes']) {
    const f = fake();
    await run(f, { result: GOOD({ verdict }, verdict === 'request_changes' ? [finding()] : []) });
    assert.strictEqual(named(f.calls, 'createReview')[0].event, 'COMMENT', verdict);
    assert.strictEqual(f.outputs.needs_human, 'false');
  }
});

test('main uses the repo input for another repository', async () => {
  const f = fake();
  await run(f, { env: { REPO: 'acme/shop' } });
  assert.strictEqual(named(f.calls, 'createReview')[0].owner, 'acme');
  assert.strictEqual(named(f.calls, 'createReview')[0].repo, 'shop');
});

test('a 422 on inline comments retries once with everything in the body', async () => {
  const f = fake({ reviewError: Object.assign(new Error('Line could not be resolved'), { status: 422 }) });
  await run(f);
  const reviews = named(f.calls, 'createReview');
  assert.strictEqual(reviews.length, 2);
  assert.strictEqual(reviews[1].comments.length, 0);
  assert.match(reviews[1].body, /a\.py:2/);
  assert.deepStrictEqual(f.failures, []);
  assert.strictEqual(f.outputs.review_id, '555');
});

test('other errors fail the step', async () => {
  const f = fake({ reviewError: Object.assign(new Error('Server error'), { status: 500 }) });
  await run(f);
  assert.deepStrictEqual(f.failures, ['Server error']);
});

test('main fails cleanly and posts nothing on bad input', async () => {
  for (const [name, opts, pattern] of [
    ['closed PR', { }, /is closed/],
    ['bad result', { result: { status: 'needs_human', summary: 'x' } }, /needs_human/],
    ['bad verdict', { result: GOOD({ verdict: 'lgtm' }) }, /verdict/],
    ['no pr', { env: { PR: '' } }, /pr must be/],
    ['bad repo', { env: { REPO: 'nope' } }, /owner\/name/],
  ]) {
    const f = fake(name === 'closed PR' ? { state: 'closed' } : {});
    await run(f, opts);
    assert.strictEqual(f.failures.length, 1, name);
    assert.match(f.failures[0], pattern, name);
    assert.strictEqual(named(f.calls, 'createReview').length, 0, name);
  }
});
