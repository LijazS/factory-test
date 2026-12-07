'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const l = require(path.join(__dirname, '..', 'actions', 'publish', 'link-siblings.js'));

const A = { repo: 'acme/shop-orders', pr_number: 12, pr_url: 'https://github.com/acme/shop-orders/pull/12', branch: 'factory/7-coupons', spec_dir: 'specs/0007-coupons', summary: 'Done.' };
const B = { repo: 'acme/shop-frontend', pr_number: 5, pr_url: 'https://github.com/acme/shop-frontend/pull/5', branch: 'factory/7-coupons', spec_dir: 'specs/0007-coupons', summary: 'Also done.' };

function legsDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legs-'));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}

test('readLegs reads pr-<n>.json files in index order and ignores other files', () => {
  const dir = legsDir({ 'pr-1.json': B, 'pr-0.json': A, 'notes.txt': 'x', 'pr-x.json': '{}' });
  const legs = l.readLegs(dir);
  assert.deepStrictEqual(legs.map((x) => [x.index, x.repo]), [[0, 'acme/shop-orders'], [1, 'acme/shop-frontend']]);
});

test('readLegs: no folder means no legs, a broken file counts as blocked', () => {
  assert.deepStrictEqual(l.readLegs(path.join(os.tmpdir(), 'does-not-exist-legs')), []);
  assert.deepStrictEqual(l.readLegs(''), []);
  const dir = legsDir({ 'pr-0.json': '{not json', 'pr-1.json': '[1]' });
  assert.deepStrictEqual(l.readLegs(dir), [{ blocked: true, index: 0 }, { blocked: true, index: 1 }]);
});

test('refOf writes owner/repo#n', () => {
  assert.strictEqual(l.refOf(A), 'acme/shop-orders#12');
});

test('siblingsBlock lists the other pull requests only', () => {
  const block = l.siblingsBlock(A, [A, B]);
  assert.ok(block.startsWith(l.START) && block.endsWith(l.END));
  assert.match(block, /\[acme\/shop-frontend#5\]\(https:\/\/github\.com\/acme\/shop-frontend\/pull\/5\)/);
  assert.doesNotMatch(block, /shop-orders#12/);
  assert.strictEqual(l.siblingsBlock(A, [A]), '');
});

test('withSiblings appends the block when the body has none', () => {
  const block = l.siblingsBlock(A, [A, B]);
  const body = l.withSiblings('## What changed\n- x\n\nPart of o/factory#7\n', block);
  assert.ok(body.startsWith('## What changed'));
  assert.ok(body.includes(`Part of o/factory#7\n\n${l.START}`));
  assert.ok(body.endsWith(`${l.END}\n`));
  assert.strictEqual(l.withSiblings(null, block), `\n\n${block}\n`);
});

test('withSiblings replaces an existing block and keeps the text around it', () => {
  const old = `${l.START}\nold list\n${l.END}`;
  const block = l.siblingsBlock(A, [A, B]);
  const body = l.withSiblings(`Intro\n\n${old}\n\nFooter\n`, block);
  assert.strictEqual(body, `Intro\n\n${block}\n\nFooter\n`);
  assert.ok(!body.includes('old list'));
  // running it again changes nothing
  assert.strictEqual(l.withSiblings(body, block), body);
});

test('withSiblings with an empty block removes an old block and leaves other bodies alone', () => {
  const body = l.withSiblings(`Intro\n\n${l.START}\nold\n${l.END}\n`, '');
  assert.strictEqual(body, 'Intro\n');
  assert.strictEqual(l.withSiblings('Plain body', ''), 'Plain body');
});

test('withSiblings does not treat $ in the block as a replacement pattern', () => {
  const block = `${l.START}\ncost $& $1\n${l.END}`;
  assert.ok(l.withSiblings(`x\n${l.START}\n${l.END}\n`, block).includes('cost $& $1'));
});

function fakeGithub(bodies, { failOn } = {}) {
  const calls = [];
  return {
    calls,
    rest: {
      pulls: {
        get: async ({ owner, repo, pull_number }) => {
          if (failOn === `${owner}/${repo}#${pull_number}`) throw new Error('boom');
          return { data: { body: bodies[`${owner}/${repo}#${pull_number}`] } };
        },
        update: async (args) => {
          calls.push(args);
          return {};
        },
      },
    },
  };
}

function fakeCore() {
  const out = { warnings: [], outputs: {}, failed: [] };
  return Object.assign(out, {
    warning: (m) => out.warnings.push(m),
    setOutput: (k, v) => (out.outputs[k] = v),
    setFailed: (m) => out.failed.push(m),
  });
}

test('linkSiblings edits each pull request body in its own repo', async () => {
  const github = fakeGithub({ 'acme/shop-orders#12': 'Body A\n', 'acme/shop-frontend#5': 'Body B\n' });
  const core = fakeCore();
  await l.linkSiblings({ github, core, prs: [A, B] });
  assert.deepStrictEqual(github.calls.map((c) => [c.owner, c.repo, c.pull_number]), [['acme', 'shop-orders', 12], ['acme', 'shop-frontend', 5]]);
  assert.match(github.calls[0].body, /acme\/shop-frontend#5/);
  assert.doesNotMatch(github.calls[0].body, /acme\/shop-orders#12/);
  assert.match(github.calls[1].body, /acme\/shop-orders#12/);
});

test('linkSiblings skips a body that is already right and a single pull request', async () => {
  const done = {
    'acme/shop-orders#12': l.withSiblings('A', l.siblingsBlock(A, [A, B])),
    'acme/shop-frontend#5': l.withSiblings('B', l.siblingsBlock(B, [A, B])),
  };
  const github = fakeGithub(done);
  await l.linkSiblings({ github, core: fakeCore(), prs: [A, B] });
  assert.strictEqual(github.calls.length, 0);
  await l.linkSiblings({ github, core: fakeCore(), prs: [A] });
  assert.strictEqual(github.calls.length, 0);
});

test('linkSiblings turns a failed edit into a warning and still edits the others', async () => {
  const github = fakeGithub({ 'acme/shop-orders#12': 'A', 'acme/shop-frontend#5': 'B' }, { failOn: 'acme/shop-orders#12' });
  const core = fakeCore();
  await l.linkSiblings({ github, core, prs: [A, B] });
  assert.strictEqual(github.calls.length, 1);
  assert.match(core.warnings[0], /acme\/shop-orders#12.*boom/);
});

test('decide: one pull request is code-review with the summary and prs meta', () => {
  const out = l.decide({ legs: [{ ...A, index: 0 }], buildResult: 'success', mode: 'build', app: 'shop', workingStage: 'building' });
  assert.strictEqual(out.stage, 'code-review');
  assert.strictEqual(out.labels, '');
  assert.strictEqual(out.message, `Pull request ready for review: ${A.pr_url}\n\nDone.`);
  assert.deepStrictEqual(out.meta, { prs: ['acme/shop-orders#12'], branch: 'factory/7-coupons', spec_dir: 'specs/0007-coupons', app: 'shop' });
});

test('decide: proof meta counts the checks of the first pull request, in build and revise', () => {
  const counted = { ...A, checks_passed: 3, checks_total: 4, index: 0 };
  const build = l.decide({ legs: [counted, { ...B, checks_passed: 1, checks_total: 1, index: 1 }], buildResult: 'success', mode: 'build', app: 'shop', workingStage: 'building' });
  assert.deepStrictEqual(build.meta.proof, { pr: 'acme/shop-orders#12', checks_passed: 3, checks_total: 4 });
  const revise = l.decide({ legs: [counted], buildResult: 'success', mode: 'revise', app: 'shop', workingStage: 'building' });
  assert.deepStrictEqual(revise.meta, { branch: 'factory/7-coupons', proof: { pr: 'acme/shop-orders#12', checks_passed: 3, checks_total: 4 } });
  // an older leg file without counts adds no proof meta
  assert.strictEqual(l.decide({ legs: [{ ...A, index: 0 }], buildResult: 'success', mode: 'build', app: '', workingStage: 'building' }).meta.proof, undefined);
  assert.strictEqual(l.decide({ legs: [{ ...A, checks_passed: 0, checks_total: 0, index: 0 }], buildResult: 'success', mode: 'build', app: '', workingStage: 'building' }).meta.proof.checks_total, 0);
});

test('decide: several pull requests are listed and all go to code-review', () => {
  const out = l.decide({ legs: [{ ...A, index: 0 }, { ...B, index: 1 }], buildResult: 'success', mode: 'build', app: 'shop', workingStage: 'building' });
  assert.strictEqual(out.stage, 'code-review');
  assert.deepStrictEqual(out.meta.prs, ['acme/shop-orders#12', 'acme/shop-frontend#5']);
  assert.match(out.message, /drafts until every check passes/);
  assert.match(out.message, /\[acme\/shop-frontend#5\]/);
});

test('decide: a leg without a pull request does not hold back the others', () => {
  // A repo with no slices leaves no file at all.
  const out = l.decide({ legs: [{ ...A, index: 0 }], buildResult: 'success', mode: 'build', app: '', workingStage: 'fixing' });
  assert.strictEqual(out.stage, 'code-review');
  assert.ok(!('app' in out.meta));
});

test('decide: a blocked or failed leg next to a pull request asks for a person and keeps the prs', () => {
  const blocked = l.decide({ legs: [{ ...A, index: 0 }, { repo: B.repo, blocked: true, index: 1 }], buildResult: 'success', mode: 'build', app: 'shop', workingStage: 'building' });
  assert.strictEqual(blocked.stage, 'building');
  assert.strictEqual(blocked.labels, 'stage:needs-human');
  assert.deepStrictEqual(blocked.meta.prs, ['acme/shop-orders#12']);
  assert.match(blocked.message, /Opened 1 pull request:/);
  const failed = l.decide({ legs: [{ ...A, index: 0 }], buildResult: 'failure', mode: 'build', app: 'shop', workingStage: 'fixing' });
  assert.strictEqual(failed.stage, 'fixing');
  assert.strictEqual(failed.labels, 'stage:needs-human');
});

test('decide: only blocked or failed legs leave the status to the legs', () => {
  assert.strictEqual(l.decide({ legs: [{ repo: 'a/b', blocked: true, index: 0 }], buildResult: 'success', mode: 'build', app: '', workingStage: 'building' }).stage, '');
  assert.strictEqual(l.decide({ legs: [], buildResult: 'failure', mode: 'build', app: '', workingStage: 'building' }).stage, '');
});

test('decide: no leg opened a pull request and none stopped, so a person must look', () => {
  const out = l.decide({ legs: [], buildResult: 'success', mode: 'build', app: 'shop', workingStage: 'building' });
  assert.strictEqual(out.stage, 'building');
  assert.strictEqual(out.labels, 'stage:needs-human');
  assert.match(out.message, /no pull request was opened/);
});

test('decide: a revise never rewrites the prs list', () => {
  const out = l.decide({ legs: [{ ...A, index: 0 }], buildResult: 'success', mode: 'revise', app: 'shop', workingStage: 'building' });
  assert.strictEqual(out.stage, 'code-review');
  assert.deepStrictEqual(out.meta, { branch: 'factory/7-coupons' });
});

test('main reads the legs, edits bodies and sets the outputs', async () => {
  const dir = legsDir({ 'pr-0.json': A, 'pr-1.json': B });
  const github = fakeGithub({ 'acme/shop-orders#12': 'A', 'acme/shop-frontend#5': 'B' });
  const core = fakeCore();
  const old = {};
  const env = { LEGS_DIR: dir, BUILD_RESULT: 'success', MODE: 'build', APP: 'shop', WORKING_STAGE: 'building' };
  for (const [k, v] of Object.entries(env)) {
    old[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    await l.main({ github, core });
  } finally {
    for (const k of Object.keys(env)) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  }
  assert.deepStrictEqual(core.failed, []);
  assert.strictEqual(github.calls.length, 2);
  assert.strictEqual(core.outputs.stage, 'code-review');
  assert.deepStrictEqual(JSON.parse(core.outputs.meta).prs, ['acme/shop-orders#12', 'acme/shop-frontend#5']);
});

test('main leaves meta empty when there is nothing to write', async () => {
  const core = fakeCore();
  process.env.LEGS_DIR = path.join(os.tmpdir(), 'no-such-legs-dir');
  process.env.BUILD_RESULT = 'failure';
  try {
    await l.main({ github: fakeGithub({}), core });
  } finally {
    delete process.env.LEGS_DIR;
    delete process.env.BUILD_RESULT;
  }
  assert.strictEqual(core.outputs.stage, '');
  assert.strictEqual(core.outputs.meta, '');
});
