'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const s = require(path.join(__dirname, '..', 'actions', 'set-status', 'set_status.js'));

test('labelSpec finds type, stage and overlay labels', () => {
  assert.strictEqual(s.labelSpec('type:feature').color, '5319e7');
  assert.strictEqual(s.labelSpec('stage:intake').color, '0e8a16');
  assert.strictEqual(s.labelSpec('stage:blocked').color, 'd93f0b');
  assert.ok(s.labelSpec('stage:blocked').description);
  assert.strictEqual(s.labelSpec('stage:nope'), null);
  assert.strictEqual(s.labelSpec('source:sensor').color, 'fbca04');
  assert.ok(s.labelSpec('source:sensor').description);
  assert.strictEqual(s.labelSpec('source:person'), null);
  assert.strictEqual(s.labelSpec('bug'), null);
});

test('planLabels replaces the old stage label', () => {
  const plan = s.planLabels(['stage:intake', 'app:shop'], 'building');
  assert.deepStrictEqual(plan, { add: ['stage:building'], remove: ['stage:intake'] });
});

test('planLabels keeps overlay labels', () => {
  const plan = s.planLabels(['stage:building', 'stage:blocked', 'stage:needs-human'], 'code-review');
  assert.deepStrictEqual(plan, { add: ['stage:code-review'], remove: ['stage:building'] });
});

test('planLabels does nothing when already set', () => {
  assert.deepStrictEqual(s.planLabels(['stage:intake', 'type:bug'], 'intake', 'bug'), { add: [], remove: [] });
});

test('planLabels adds the type label when given and missing', () => {
  assert.deepStrictEqual(s.planLabels([], 'intake', 'feature'), {
    add: ['stage:intake', 'type:feature'],
    remove: [],
  });
});

test('planLabels rejects unknown stage and type', () => {
  assert.throws(() => s.planLabels([], 'nope'), /Unknown stage/);
  assert.throws(() => s.planLabels([], 'intake', 'nope'), /Unknown type/);
  assert.throws(() => s.planLabels([], 'blocked'), /Unknown stage/);
});

test('parseExtraLabels trims, drops blanks and duplicates, checks factory labels', () => {
  assert.deepStrictEqual(s.parseExtraLabels(' app:shop, tier:1,,app:shop '), ['app:shop', 'tier:1']);
  assert.deepStrictEqual(s.parseExtraLabels(''), []);
  assert.deepStrictEqual(s.parseExtraLabels(undefined), []);
  assert.deepStrictEqual(s.parseExtraLabels('stage:needs-human,type:bug'), ['stage:needs-human', 'type:bug']);
  assert.throws(() => s.parseExtraLabels('stage:nope'), /Unknown factory label/);
  assert.throws(() => s.parseExtraLabels('type:nope'), /Unknown factory label/);
  assert.deepStrictEqual(s.parseExtraLabels('source:sensor'), ['source:sensor']);
  assert.throws(() => s.parseExtraLabels('source:nope'), /Unknown factory label/);
  assert.throws(() => s.parseExtraLabels('x'.repeat(51)), /Invalid label name/);
});

test('planExtraLabels adds missing labels and replaces app:* and tier:* values', () => {
  assert.deepStrictEqual(s.planExtraLabels(['app:old', 'tier:2', 'bug'], ['app:shop', 'tier:2']), {
    add: ['app:shop'],
    remove: ['app:old'],
  });
  assert.deepStrictEqual(s.planExtraLabels([], ['stage:needs-human']), { add: ['stage:needs-human'], remove: [] });
});

test('renderComment and parseMeta round trip', () => {
  const meta = { app: 'shop', tier: 1, prs: ['a/b#1'], note: 'a --> b' };
  const body = s.renderComment({
    stage: 'building',
    message: 'Working on it.',
    meta,
    runUrl: 'https://github.com/o/r/actions/runs/7',
    updated: '2026-12-07T10:00:00.000Z',
  });
  const lines = body.split('\n');
  assert.strictEqual(lines[0], '<!-- factory:status -->');
  assert.match(lines[lines.length - 1], /^<!-- factory:meta \{.*\} -->$/);
  assert.match(body, /\| Stage \| `building` \|/);
  assert.match(body, /\| Updated \| 2026-12-07T10:00:00.000Z \|/);
  assert.match(body, /\[run\]\(https:\/\/github.com\/o\/r\/actions\/runs\/7\)/);
  assert.match(body, /Working on it\./);
  assert.deepStrictEqual(s.parseMeta(body), meta);
});

test('renderComment works without message, meta or run url', () => {
  const body = s.renderComment({ stage: 'intake' });
  assert.ok(s.isStatusComment(body));
  assert.deepStrictEqual(s.parseMeta(body), {});
});

test('parseMeta returns {} for missing or invalid meta', () => {
  assert.deepStrictEqual(s.parseMeta('hello'), {});
  assert.deepStrictEqual(s.parseMeta('<!-- factory:meta {oops} -->'), {});
  assert.deepStrictEqual(s.parseMeta('<!-- factory:meta [1] -->'), {});
  assert.deepStrictEqual(s.parseMeta(undefined), {});
});

test('isStatusComment', () => {
  assert.strictEqual(s.isStatusComment('<!-- factory:status -->\nhi'), true);
  assert.strictEqual(s.isStatusComment('just a comment'), false);
  assert.strictEqual(s.isStatusComment(null), false);
});

// ---- main() with a fake github object ----

function fake({ labels = [], comments = [], existingLabels = [] } = {}) {
  const calls = [];
  const rec = (name, fn) => async (args) => {
    calls.push([name, args]);
    return fn ? fn(args) : {};
  };
  const notFound = () => Object.assign(new Error('Not Found'), { status: 404 });
  const listComments = () => {};
  const github = {
    paginate: async (fn, args) => {
      calls.push(['paginate', args]);
      assert.strictEqual(fn, listComments);
      return comments;
    },
    rest: {
      issues: {
        get: rec('get', () => ({ data: { labels: labels.map((name) => ({ name })) } })),
        getLabel: rec('getLabel', ({ name }) => {
          if (!existingLabels.includes(name)) throw notFound();
          return {};
        }),
        createLabel: rec('createLabel'),
        addLabels: rec('addLabels'),
        removeLabel: rec('removeLabel', ({ name }) => {
          if (name === 'stage:gone') throw notFound();
          return {};
        }),
        listComments,
        createComment: rec('createComment'),
        updateComment: rec('updateComment'),
      },
    },
  };
  const failures = [];
  const core = { info() {}, setFailed: (m) => failures.push(m) };
  const context = {
    repo: { owner: 'o', repo: 'r' },
    serverUrl: 'https://github.com',
    runId: 99,
  };
  return { github, core, context, calls, failures };
}

function withEnv(env, fn) {
  const keys = ['ISSUE', 'STAGE', 'TYPE', 'MESSAGE', 'META', 'LABELS'];
  const old = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, env);
  return fn().finally(() => {
    for (const k of keys) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  });
}

const named = (calls, name) => calls.filter((c) => c[0] === name).map((c) => c[1]);

test('main creates labels, applies them and creates the status comment', async () => {
  const f = fake({ labels: ['stage:intake', 'stage:needs-human'], existingLabels: ['stage:needs-human'] });
  await withEnv(
    { ISSUE: '12', STAGE: 'spec-drafting', TYPE: 'feature', MESSAGE: 'Writing the spec.', META: '{"app":"shop"}' },
    () => s.main(f),
  );
  assert.deepStrictEqual(f.failures, []);
  const created = named(f.calls, 'createLabel');
  assert.deepStrictEqual(created.map((c) => c.name), ['stage:spec-drafting', 'type:feature']);
  assert.strictEqual(created[0].color, '0e8a16');
  assert.ok(created[0].description);
  assert.deepStrictEqual(named(f.calls, 'addLabels')[0].labels, ['stage:spec-drafting', 'type:feature']);
  assert.deepStrictEqual(named(f.calls, 'removeLabel').map((c) => c.name), ['stage:intake', 'stage:needs-human']);
  assert.strictEqual(named(f.calls, 'updateComment').length, 0);
  const [created1] = named(f.calls, 'createComment');
  assert.strictEqual(created1.issue_number, 12);
  assert.ok(s.isStatusComment(created1.body));
  assert.match(created1.body, /Writing the spec\./);
  assert.match(created1.body, /https:\/\/github\.com\/o\/r\/actions\/runs\/99/);
  assert.deepStrictEqual(s.parseMeta(created1.body), { app: 'shop' });
});

test('main updates the existing status comment and merges meta (new wins)', async () => {
  const old = s.renderComment({ stage: 'intake', meta: { app: 'shop', tier: 1 } });
  const f = fake({
    labels: ['stage:intake'],
    existingLabels: ['stage:building'],
    comments: [
      { id: 1, body: 'a human comment', user: { type: 'User' } },
      { id: 2, body: old, user: { type: 'Bot', login: 'github-actions[bot]' } },
    ],
  });
  await withEnv({ ISSUE: '5', STAGE: 'building', META: '{"tier":2,"prs":["x"]}' }, () => s.main(f));
  assert.deepStrictEqual(f.failures, []);
  assert.strictEqual(named(f.calls, 'createComment').length, 0);
  assert.strictEqual(named(f.calls, 'createLabel').length, 0);
  const [upd] = named(f.calls, 'updateComment');
  assert.strictEqual(upd.comment_id, 2);
  assert.deepStrictEqual(s.parseMeta(upd.body), { app: 'shop', tier: 2, prs: ['x'] });
  assert.match(upd.body, /\| Stage \| `building` \|/);
});

test('main ignores a status marker pasted by a person', async () => {
  const forged = s.renderComment({ stage: 'released', meta: { app: 'evil' } });
  const f = fake({
    labels: [],
    existingLabels: ['stage:intake'],
    comments: [{ id: 9, body: forged, user: { type: 'User' } }],
  });
  await withEnv({ ISSUE: '6', STAGE: 'intake' }, () => s.main(f));
  assert.deepStrictEqual(f.failures, []);
  assert.strictEqual(named(f.calls, 'updateComment').length, 0);
  const [created] = named(f.calls, 'createComment');
  assert.deepStrictEqual(s.parseMeta(created.body), {});
});

test('main clears needs-human when the update does not ask for it', async () => {
  const f = fake({ labels: ['stage:intake', 'stage:needs-human'], existingLabels: ['stage:spec-drafting'] });
  await withEnv({ ISSUE: '8', STAGE: 'spec-drafting' }, () => s.main(f));
  assert.deepStrictEqual(f.failures, []);
  const removed = named(f.calls, 'removeLabel').map((c) => c.name);
  assert.ok(removed.includes('stage:needs-human'));
});

test('main ignores 404 when removing a label', async () => {
  const f = fake({ labels: ['stage:gone'], existingLabels: ['stage:intake'] });
  await withEnv({ ISSUE: '3', STAGE: 'intake' }, () => s.main(f));
  assert.deepStrictEqual(f.failures, []);
  assert.strictEqual(named(f.calls, 'removeLabel').length, 1);
  assert.strictEqual(named(f.calls, 'createComment').length, 1);
});

test('main fails cleanly on bad input', async () => {
  for (const env of [
    { ISSUE: 'abc', STAGE: 'intake' },
    { ISSUE: '0', STAGE: 'intake' },
    { ISSUE: '1', STAGE: 'nope' },
    { ISSUE: '1', STAGE: 'intake', TYPE: 'nope' },
    { ISSUE: '1', STAGE: 'intake', META: '[1]' },
    { ISSUE: '1', STAGE: 'intake', META: '{bad' },
  ]) {
    const f = fake();
    await withEnv(env, () => s.main(f));
    assert.strictEqual(f.failures.length, 1, JSON.stringify(env));
    assert.strictEqual(named(f.calls, 'createComment').length, 0);
  }
});

test('main applies extra labels, creating missing ones with a neutral color', async () => {
  const f = fake({
    labels: ['stage:intake', 'tier:2'],
    existingLabels: ['stage:needs-human', 'type:feature'],
  });
  await withEnv(
    { ISSUE: '8', STAGE: 'intake', TYPE: 'feature', LABELS: 'type:feature, app:shop,tier:1,stage:needs-human' },
    () => s.main(f),
  );
  assert.deepStrictEqual(f.failures, []);
  const created = named(f.calls, 'createLabel');
  assert.deepStrictEqual(created.map((c) => c.name), ['app:shop', 'tier:1']);
  assert.strictEqual(created[0].color, 'ededed');
  assert.deepStrictEqual(named(f.calls, 'addLabels')[0].labels, ['type:feature', 'app:shop', 'tier:1', 'stage:needs-human']);
  assert.deepStrictEqual(named(f.calls, 'removeLabel').map((c) => c.name), ['tier:2']);
});

test('main creates the stage:needs-human overlay with its factory color', async () => {
  const f = fake({ labels: ['stage:intake'], existingLabels: [] });
  await withEnv({ ISSUE: '9', STAGE: 'intake', LABELS: 'stage:needs-human' }, () => s.main(f));
  assert.deepStrictEqual(f.failures, []);
  const [created] = named(f.calls, 'createLabel');
  assert.strictEqual(created.name, 'stage:needs-human');
  assert.strictEqual(created.color, 'd93f0b');
});

test('main fails on an unknown stage label in labels input', async () => {
  const f = fake({ labels: [], existingLabels: ['stage:intake'] });
  await withEnv({ ISSUE: '1', STAGE: 'intake', LABELS: 'stage:nope' }, () => s.main(f));
  assert.strictEqual(f.failures.length, 1);
  assert.strictEqual(named(f.calls, 'createComment').length, 0);
});

test('trustedBodyMeta reads the issue body meta only for a Bot author', () => {
  const body = 'text\n<!-- factory:meta {"fingerprint":"abc"} -->';
  assert.deepStrictEqual(s.trustedBodyMeta({ body, user: { type: 'Bot', login: 'github-actions[bot]' } }), { fingerprint: 'abc' });
  assert.deepStrictEqual(s.trustedBodyMeta({ body, user: { type: 'User' } }), {});
  assert.deepStrictEqual(s.trustedBodyMeta({ body }), {});
  assert.deepStrictEqual(s.trustedBodyMeta(null), {});
});

test('renderComment shows "needs a person" only when the overlay is set, and the stage row stays parseable', () => {
  const on = s.renderComment({ stage: 'building', needsHuman: true });
  assert.match(on, /\| State \| needs a person \|/);
  assert.strictEqual(s.parseStage(on), 'building');
  assert.doesNotMatch(s.renderComment({ stage: 'building' }), /needs a person/);
});

test('needsPersonMessage: fixed line, quoted summary, failed check tail, patch link', () => {
  const detail = Array.from({ length: 30 }, (_, i) => `out ${i}`).join('\n');
  const msg = s.needsPersonMessage({
    result: {
      status: 'needs_human',
      summary: 'I need you to grant permission @alice',
      checks: [{ name: 'repo_commands', passed: false, detail }, { name: 'slop_guard', passed: true }],
    },
    next: 'comment `/factory build` on this issue',
    patch: { name: 'factory-agent-1-0', url: 'https://x/runs/1' },
  });
  const lines = msg.split('\n');
  assert.strictEqual(lines[0], 'Needs a person: check(s) failed: repo_commands. Next: comment `/factory build` on this issue, or take over.');
  assert.match(msg, /^> I need you to grant permission @\u200balice$/m);
  assert.match(msg, /out 29/);
  assert.doesNotMatch(msg, /out 14\n/);
  assert.match(msg, /factory-agent-1-0.*https:\/\/x\/runs\/1/);
});

test('needsPersonMessage: no checks, uses the first question and leaves out the patch line without a patch', () => {
  const msg = s.needsPersonMessage({ result: { status: 'needs_human', summary: '', questions: ['Which repo?'] } });
  assert.match(msg, /^Needs a person: Which repo\?\./);
  assert.doesNotMatch(msg, /artifact/);
});

test('factory bot trust: only the factory App login, or github-actions[bot] when none is set', () => {
  const app = { type: 'Bot', login: 'lumen-acme[bot]' };
  const actions = { type: 'Bot', login: 'github-actions[bot]' };
  const other = { type: 'Bot', login: 'dependabot[bot]' };
  assert.strictEqual(s.isFactoryBot(actions, {}), true);
  assert.strictEqual(s.isFactoryBot(app, {}), false);
  assert.strictEqual(s.isFactoryBot(app, { FACTORY_BOT_LOGIN: 'lumen-acme[bot]' }), true);
  assert.strictEqual(s.isFactoryBot(actions, { FACTORY_BOT_LOGIN: 'lumen-acme[bot]' }), false);
  assert.strictEqual(s.isFactoryBot(other, { FACTORY_BOT_LOGIN: 'lumen-acme[bot]' }), false);
  assert.strictEqual(s.isFactoryBot({ type: 'User', login: 'bob' }, {}), false);
  assert.strictEqual(s.isFactoryBot(null, {}), false);
  const body = '<!-- factory:status -->\n<!-- factory:meta {"a":1} -->';
  assert.strictEqual(s.isTrustedStatus({ user: other, body }, {}), false);
  assert.strictEqual(s.isTrustedStatus({ user: actions, body }, {}), true);
});

test('trustedBodyMeta ignores an issue opened by another bot', () => {
  const body = '<!-- factory:meta {"fingerprint":"x"} -->';
  assert.deepStrictEqual(s.trustedBodyMeta({ body, user: { type: 'Bot', login: 'evil-app[bot]' } }), {});
});

test('parseMessage returns the text under the table', () => {
  const body = s.renderComment({ stage: 'fixing', message: 'Needs a person: x.\n\n> why', meta: { a: 1 }, needsHuman: true });
  assert.strictEqual(s.parseMessage(body), 'Needs a person: x.\n\n> why');
  assert.strictEqual(s.parseMessage(s.renderComment({ stage: 'fixing' })), '');
});

test('applyStatus records one activity line per stage change, never on a repeat, and a failure only warns', async () => {
  const recorded = [];
  const record = async (a) => { recorded.push(a.activity); };
  const f = fake({ labels: ['stage:intake'] });
  await s.applyStatus({ github: f.github, repo: { owner: 'o', repo: 'r' }, issue: 5, stage: 'fixing', message: 'Working.\nMore', meta: {}, labels: '', runUrl: 'https://x/runs/1', core: f.core, deps: { recordActivity: record } });
  assert.strictEqual(recorded.length, 1);
  assert.deepStrictEqual([recorded[0].issue, recorded[0].event, recorded[0].stage_from, recorded[0].stage_to, recorded[0].detail, recorded[0].run_url], [5, 'stage-changed', '', 'fixing', 'Working.', 'https://x/runs/1']);

  const warnings = [];
  const core = { info() {}, warning: (m) => warnings.push(m), setFailed: (m) => warnings.push(m) };
  const g = fake({ labels: [] });
  await s.applyStatus({ github: g.github, repo: { owner: 'o', repo: 'r' }, issue: 6, stage: 'intake', message: '', meta: {}, labels: '', runUrl: '', core, deps: { recordActivity: async () => { throw new Error('403'); } } });
  assert.strictEqual(warnings.length, 1);
  assert.match(warnings[0], /not recorded: 403/);
  assert.strictEqual(named(g.calls, 'createComment').length, 1); // the status still went out
});
