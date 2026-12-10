'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const a = require(path.join(__dirname, '..', 'actions', 'record-activity', 'record_activity.js'));

const TS = '2026-12-07T10:00:00.000Z';
const REPO = { owner: 'o', repo: 'r' };

function activity(over = {}) {
  return a.buildActivityRecord({ ts: TS, issue: 12, event: 'review', stageFrom: 'code-review', stageTo: '', actor: 'bot', runUrl: 'https://x/run/1', detail: 'comment', ...over });
}

// ---- pure functions ----

test('buildActivityRecord has the fixed keys in order and defaults empty values', () => {
  assert.deepStrictEqual(Object.keys(activity()), ['ts', 'issue', 'event', 'stage_from', 'stage_to', 'actor', 'run_url', 'detail']);
  const bare = a.buildActivityRecord({ ts: TS, issue: '7', event: ' stage-changed ' });
  assert.deepStrictEqual(bare, { ts: TS, issue: 7, event: 'stage-changed', stage_from: '', stage_to: '', actor: '', run_url: '', detail: '' });
});

test('buildActivityRecord rejects bad input', () => {
  assert.throws(() => activity({ event: ' ' }), /event is required/);
  assert.throws(() => activity({ issue: 'abc' }), /issue must be/);
  assert.throws(() => activity({ issue: 0 }), /issue must be/);
  assert.throws(() => activity({ ts: 'yesterday' }), /ISO timestamp/);
});

test('parseDetail keeps JSON objects and plain text', () => {
  assert.deepStrictEqual(a.parseDetail('{"pr":9}'), { pr: 9 });
  assert.strictEqual(a.parseDetail('plain text'), 'plain text');
  assert.strictEqual(a.parseDetail('{broken'), '{broken');
  assert.strictEqual(a.parseDetail('[1,2]'), '[1,2]');
  assert.strictEqual(a.parseDetail(''), '');
});

test('activityPath uses the UTC month', () => {
  assert.strictEqual(a.activityPath('2026-12-07T10:00:00Z'), 'activity/2026-12.jsonl');
  assert.strictEqual(a.activityPath('2026-01-31T23:59:59Z'), 'activity/2026-01.jsonl');
  assert.strictEqual(a.activityPath('2026-02-01T00:30:00+02:00'), 'activity/2026-01.jsonl');
  assert.throws(() => a.activityPath('nope'), /ISO timestamp/);
});

test('appendLine adds one line and keeps earlier ones', () => {
  const one = a.appendLine(null, { n: 1 });
  assert.strictEqual(one, '{"n":1}\n');
  assert.strictEqual(a.appendLine(one, { n: 2 }), '{"n":1}\n{"n":2}\n');
  assert.strictEqual(a.appendLine('{"n":1}', { n: 2 }), '{"n":1}\n{"n":2}\n'); // missing final newline
});

test('receiptPath and buildReceipt', () => {
  assert.strictEqual(a.receiptPath(12, '987'), 'receipts/12/987.json');
  assert.throws(() => a.receiptPath(12, '../x'), /run id/);
  const receipt = a.buildReceipt({
    issue: 12,
    runUrl: 'https://x/run/1',
    createdAt: TS,
    fields: { repo: 'o/r', pr: 9, bundle: 'dev', bundle_version: '1.0.0', runtime: 'claude-code', model: 'm', cost_usd: 0.42, duration_s: 61, input_tokens: 1200, output_tokens: 300, cache_read_tokens: 9000, turns: 14,
      checks: [{ name: 'repo_commands', passed: true, detail: 'long text' }, { name: 'slop_guard', passed: 'yes' }, 'junk'], parent_sha: 'p', head_sha: 'h', extra: 'dropped' },
  });
  assert.deepStrictEqual(Object.keys(receipt), ['issue', 'repo', 'pr', 'bundle', 'bundle_version', 'runtime', 'model', 'cost_usd', 'duration_s', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'turns', 'checks', 'parent_sha', 'head_sha', 'run_url', 'created_at', 'versions', 'spec_approval', 'controls']);
  assert.deepStrictEqual(receipt.checks, [{ name: 'repo_commands', passed: true }, { name: 'slop_guard', passed: false }]);
  assert.strictEqual(receipt.cost_usd, 0.42);
  assert.strictEqual(receipt.turns, 14);
  assert.strictEqual(receipt.input_tokens, 1200);
  const empty = a.buildReceipt({ issue: 3, runUrl: '', createdAt: TS, fields: {} });
  assert.strictEqual(empty.pr, null);
  assert.strictEqual(empty.cost_usd, null);
  assert.strictEqual(empty.turns, null);
  assert.deepStrictEqual(empty.checks, []);
  assert.deepStrictEqual(empty.versions, { engine: null, bundle: { name: null, version: null, hash: null }, prompt_sha256: null, model: null, adapter: null });
  assert.strictEqual(empty.spec_approval, null);
  assert.deepStrictEqual(empty.controls.map((c) => c.id), []); // no PR, no checks, no run link: nothing is claimed
});

test('buildReceipt records versions: from versions, else from the flat fields', () => {
  const flat = a.buildReceipt({ issue: 1, runUrl: 'u', createdAt: TS, fields: { bundle: 'dev', bundle_version: '1.2.0', runtime: 'claude-code', model: 'm1' } });
  assert.deepStrictEqual(flat.versions, { engine: null, bundle: { name: 'dev', version: '1.2.0', hash: null }, prompt_sha256: null, model: 'm1', adapter: 'claude-code' });
  const full = a.buildReceipt({ issue: 1, runUrl: 'u', createdAt: TS, fields: { bundle: 'dev', versions: { engine: 'v1.0.0', bundle: { name: 'dev', version: '1.2.0', hash: 'h'.repeat(64) }, prompt_sha256: 'p'.repeat(64), model: 'm2', adapter: 'claude-code', junk: 1 } } });
  assert.strictEqual(full.versions.engine, 'v1.0.0');
  assert.strictEqual(full.versions.bundle.hash, 'h'.repeat(64));
  assert.strictEqual(full.versions.prompt_sha256, 'p'.repeat(64));
  assert.strictEqual(full.versions.model, 'm2');
  assert.deepStrictEqual(Object.keys(full.versions), ['engine', 'bundle', 'prompt_sha256', 'model', 'adapter']);
});

test('buildReceipt claims controls only from what happened, each with evidence fields that are filled', () => {
  const ids = (r) => r.controls.map((c) => c.id);
  const base = { repo: 'o/r', pr: 9, parent_sha: 'p', head_sha: 'h', checks: [{ name: 'tests', passed: true }] };
  const r = a.buildReceipt({ issue: 12, runUrl: 'https://x/run/1', createdAt: TS, fields: base });
  assert.deepStrictEqual(ids(r), ['SOC2-CC8.1', 'ISO27001-A.8.32', 'ITIL4-change-enablement', 'ISO27001-A.8.29', 'ISO27001-A.8.15']);
  for (const c of r.controls) {
    assert.ok(c.evidence.length > 0);
    for (const field of c.evidence) assert.ok(!require(path.join(__dirname, '..', 'actions', 'record-activity', 'controls.js')).isEmpty(require(path.join(__dirname, '..', 'actions', 'record-activity', 'controls.js')).pick(r, field)), field);
  }
  assert.ok(!ids(r).includes('ISO27001-A.8.25'));
  const approved = a.buildReceipt({ issue: 12, runUrl: 'https://x/run/1', createdAt: TS, fields: { ...base, spec_approval: { pr: 4, approvers: ['alice'] } } });
  assert.ok(ids(approved).includes('ISO27001-A.8.25'));
  assert.deepStrictEqual(approved.spec_approval, { pr: 4, approvers: ['alice'] });
  const noApprover = a.buildReceipt({ issue: 12, runUrl: 'https://x/run/1', createdAt: TS, fields: { ...base, spec_approval: { pr: 4, approvers: [] } } });
  assert.ok(!ids(noApprover).includes('ISO27001-A.8.25'));
  const noChecks = a.buildReceipt({ issue: 12, runUrl: 'https://x/run/1', createdAt: TS, fields: { ...base, checks: [] } });
  assert.ok(!ids(noChecks).includes('ISO27001-A.8.29'));
  const noPr = a.buildReceipt({ issue: 12, runUrl: 'https://x/run/1', createdAt: TS, fields: { ...base, pr: null } });
  assert.deepStrictEqual(ids(noPr), ['ISO27001-A.8.29', 'ISO27001-A.8.15']);
  const noRun = a.buildReceipt({ issue: 12, runUrl: '', createdAt: TS, fields: base });
  assert.ok(!ids(noRun).includes('ISO27001-A.8.15'));
  assert.ok(!ids(noRun).includes('ITIL4-change-enablement'));
});

test('controlsFor uses the rules it is given', () => {
  const { controlsFor } = require(path.join(__dirname, '..', 'actions', 'record-activity', 'controls.js'));
  const rules = { controls: [{ id: 'X-1', framework: 'F', ref: '1', title: 'T', why: 'w', requires: ['a.b', 'n'] }] };
  assert.deepStrictEqual(controlsFor({ a: { b: 'x' }, n: 0 }, rules).map((c) => c.evidence), [['a.b', 'n']]); // 0 counts as present
  assert.deepStrictEqual(controlsFor({ a: { b: '' }, n: 0 }, rules), []);
  assert.deepStrictEqual(controlsFor({}, { controls: [{ id: 'Y', requires: [] }] }), []); // a rule with no evidence never applies
});

// ---- hash chain ----

test('the canonical JSON refuses numbers Python would print differently', () => {
  for (const bad of [1.5, 1e21, NaN, Infinity, 2 ** 53]) {
    assert.throws(() => a.canonicalJson({ detail: { cost: bad } }), /integers/, String(bad));
    assert.throws(() => a.chainRecord(activity({ detail: { cost: bad } }), null), /integers/);
  }
  assert.strictEqual(a.canonicalJson({ n: -7, ok: true, z: null, big: 2 ** 53 - 1 }), '{"big":9007199254740991,"n":-7,"ok":true,"z":null}');
});

test('chainRecord links to the previous hash and hashes the canonical JSON', () => {
  const first = a.chainRecord(activity(), null);
  assert.strictEqual(first.prev, a.GENESIS);
  assert.deepStrictEqual(Object.keys(first).slice(-2), ['prev', 'hash']);
  const { hash, ...rest } = first;
  assert.strictEqual(hash, a.chainHash(rest));
  const second = a.chainRecord(activity({ event: 'next' }), hash);
  assert.strictEqual(second.prev, hash);
  assert.notStrictEqual(second.hash, hash);
  assert.strictEqual(a.canonicalJson({ b: 1, a: { d: [{ z: 1, y: 2 }], c: 'é' } }), '{"a":{"c":"é","d":[{"y":2,"z":1}]},"b":1}');
  assert.strictEqual(a.lastHash('{"x":1}\n' + JSON.stringify(first) + '\n'), hash);
  assert.strictEqual(a.lastHash('{"x":1}\n'), null); // a line from before the chain
  assert.strictEqual(a.lastHash(null), null);
});

test('the shared fixture chain verifies here (verify_pack.py checks the same file)', () => {
  const lines = fs.readFileSync(path.join(__dirname, 'fixtures', 'chain.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.ok(lines.length >= 3);
  let prev = a.GENESIS;
  for (const line of lines) {
    const { hash, ...rest } = line;
    assert.strictEqual(line.prev, prev);
    assert.strictEqual(hash, a.chainHash(rest));
    prev = hash;
  }
});

test('canonicalJson orders keys by code point, also integer-like and astral keys, and matches the Python side', () => {
  assert.strictEqual(a.canonicalJson({ 9: 'a', 10: 'b', b: 1, '\u{1F600}': 2, '\uFF5E': 3, '\u00e9': 4 }), '{"10":"b","9":"a","b":1,"\u00e9":4,"\uFF5E":3,"\u{1F600}":2}');
  assert.strictEqual(a.canonicalJson({ b: [{ y: 1, x: 2 }], a: null }), '{"a":null,"b":[{"x":2,"y":1}]}');
});

test('lastHash fails loudly on a malformed last line instead of restarting at genesis', () => {
  const ok = JSON.stringify(a.chainRecord(activity(), null));
  assert.throws(() => a.lastHash(`${ok}\n{"half":`), /not a JSON object/);
  assert.throws(() => a.lastHash(`${ok}\nnot json\n`), /refusing to continue/);
  assert.throws(() => a.lastHash(`${ok}\n{"hash":"zz"}\n`), /malformed hash/);
  assert.strictEqual(a.lastHash(`${ok}\n\n`), JSON.parse(ok).hash, 'trailing blank lines are fine');
});

test('record() refuses to write on top of a damaged log (no silent restart of the chain)', async () => {
  const git = fakeGit({ head: 'seed', files: { 'activity/2026-12.jsonl': '{"broken\n' } });
  await assert.rejects(a.record({ github: git.github, repo: REPO, activity: activity({ event: 'two' }), receipt: null, runId: '1' }), /refusing to continue the hash chain/);
  assert.strictEqual(git.fileAt('activity/2026-12.jsonl'), '{"broken\n');
});

// ---- Git data API against an in-memory repository ----

function fakeGit({ head = null, files = {}, race = 0, failAlways = false } = {}) {
  let counter = 0;
  const blobs = {};
  const trees = {};
  const commits = {};
  const refs = {};
  const calls = [];
  const next = (kind) => `${kind}-${++counter}`;
  const addCommit = (fileMap, parent) => {
    const tree = next('tree');
    trees[tree] = { ...fileMap };
    const sha = next('commit');
    commits[sha] = { tree, parents: parent ? [parent] : [] };
    return sha;
  };
  if (head === 'seed') {
    const map = {};
    for (const [p, text] of Object.entries(files)) {
      const b = next('blob');
      blobs[b] = text;
      map[p] = b;
    }
    refs['heads/factory-data'] = addCommit(map, null);
  }
  let updates = 0;
  const notFound = () => Object.assign(new Error('Not Found'), { status: 404 });
  const github = {
    rest: {
      git: {
        getRef: async ({ ref }) => {
          calls.push('getRef');
          if (!refs[ref]) throw notFound();
          return { data: { object: { sha: refs[ref] } } };
        },
        getCommit: async ({ commit_sha }) => ({ data: { tree: { sha: commits[commit_sha].tree } } }),
        createBlob: async ({ content }) => {
          const sha = next('blob');
          blobs[sha] = Buffer.from(content, 'base64').toString('utf8');
          return { data: { sha } };
        },
        createTree: async ({ base_tree, tree }) => {
          calls.push(base_tree ? 'createTree:base' : 'createTree:orphan');
          const sha = next('tree');
          trees[sha] = { ...(base_tree ? trees[base_tree] : {}) };
          for (const e of tree) trees[sha][e.path] = e.sha;
          return { data: { sha } };
        },
        createCommit: async ({ tree, parents, message }) => {
          const sha = next('commit');
          commits[sha] = { tree, parents, message };
          return { data: { sha } };
        },
        createRef: async ({ ref, sha }) => {
          calls.push('createRef');
          if (refs[ref.replace('refs/', '')]) throw Object.assign(new Error('Reference already exists'), { status: 422 });
          refs[ref.replace('refs/', '')] = sha;
          return {};
        },
        updateRef: async ({ ref, sha, force }) => {
          calls.push(`updateRef:force=${force}`);
          updates += 1;
          if (failAlways) throw Object.assign(new Error('Update is not a fast forward'), { status: 422 });
          if (updates <= race) {
            // Another run commits first: append its own line, then ours is rejected.
            const cur = refs[ref];
            const map = { ...trees[commits[cur].tree] };
            const b = next('blob');
            blobs[b] = (blobs[map['activity/2026-12.jsonl']] || '') + '{"other":true}\n';
            map['activity/2026-12.jsonl'] = b;
            refs[ref] = addCommit(map, cur);
            throw Object.assign(new Error('Update is not a fast forward'), { status: 422 });
          }
          refs[ref] = sha;
          return {};
        },
      },
      repos: {
        getContent: async ({ path: p, ref }) => {
          calls.push('getContent');
          const blob = trees[commits[ref].tree][p];
          if (!blob) throw notFound();
          return { data: { encoding: 'base64', content: Buffer.from(blobs[blob]).toString('base64') } };
        },
      },
    },
  };
  const fileAt = (p) => {
    const tree = trees[commits[refs['heads/factory-data']].tree];
    return tree[p] ? blobs[tree[p]] : null;
  };
  return { github, calls, refs, commits, fileAt };
}

test('first write creates the orphan branch with the log line and the receipt', async () => {
  const git = fakeGit();
  const receipt = a.buildReceipt({ issue: 12, runUrl: 'u', createdAt: TS, fields: { repo: 'o/r', pr: 9 } });
  const sha = await a.record({ github: git.github, repo: REPO, activity: activity(), receipt, runId: '555' });
  assert.strictEqual(git.refs['heads/factory-data'], sha);
  assert.deepStrictEqual(git.commits[sha].parents, []);
  assert.ok(git.calls.includes('createTree:orphan'));
  assert.ok(git.calls.includes('createRef'));
  assert.strictEqual(git.fileAt('activity/2026-12.jsonl'), JSON.stringify(a.chainRecord(activity(), null)) + '\n');
  assert.strictEqual(JSON.parse(git.fileAt('receipts/12/555.json')).pr, 9);
});

test('later writes append, keep other files and never force', async () => {
  const git = fakeGit({ head: 'seed', files: { 'activity/2026-12.jsonl': '{"old":1}\n', 'activity/2026-11.jsonl': '{"nov":1}\n' } });
  const sha = await a.record({ github: git.github, repo: REPO, activity: activity({ event: 'second' }), receipt: null, runId: '1' });
  assert.strictEqual(git.fileAt('activity/2026-12.jsonl'), '{"old":1}\n' + JSON.stringify(a.chainRecord(activity({ event: 'second' }), null)) + '\n'); // after a line without a hash the chain starts again
  assert.strictEqual(git.fileAt('activity/2026-11.jsonl'), '{"nov":1}\n');
  assert.strictEqual(git.fileAt('receipts/12/1.json'), null);
  assert.strictEqual(git.commits[sha].parents.length, 1);
  assert.ok(git.calls.includes('updateRef:force=false'));
  assert.ok(!git.calls.includes('createRef'));
});

test('a ref conflict re-reads and appends again, keeping the other writer\'s line', async () => {
  const git = fakeGit({ head: 'seed', files: { 'activity/2026-12.jsonl': '{"old":1}\n' }, race: 2 });
  await a.record({ github: git.github, repo: REPO, activity: activity(), receipt: null, runId: '1' });
  const lines = git.fileAt('activity/2026-12.jsonl').trim().split('\n');
  assert.strictEqual(lines.length, 4); // old, two concurrent writers, ours
  assert.strictEqual(lines[0], '{"old":1}');
  assert.strictEqual(JSON.parse(lines[3]).event, 'review');
  assert.strictEqual(git.calls.filter((c) => c === 'updateRef:force=false').length, 3);
});

test('a conflict while creating the branch is retried', async () => {
  const git = fakeGit();
  const createRef = git.github.rest.git.createRef;
  let calls = 0;
  git.github.rest.git.createRef = async (args) => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error('Reference already exists'), { status: 422 });
    return createRef(args);
  };
  await a.record({ github: git.github, repo: REPO, activity: activity(), receipt: null, runId: '1' });
  assert.strictEqual(calls, 2);
  assert.ok(git.fileAt('activity/2026-12.jsonl'));
});

test('gives up after 3 conflicts with a clear message', async () => {
  const git = fakeGit({ head: 'seed', files: { 'activity/2026-12.jsonl': '' }, failAlways: true });
  await assert.rejects(() => a.record({ github: git.github, repo: REPO, activity: activity(), receipt: null, runId: '1' }), /gave up after 3 attempts/);
  assert.strictEqual(git.calls.filter((c) => c === 'updateRef:force=false').length, 3);
});

test('other errors are not retried', async () => {
  const git = fakeGit({ head: 'seed', files: {} });
  git.github.rest.git.updateRef = async () => {
    throw Object.assign(new Error('Server error'), { status: 500 });
  };
  await assert.rejects(() => a.record({ github: git.github, repo: REPO, activity: activity(), receipt: null, runId: '1' }), /Server error/);
});

// ---- main ----

async function runMain(git, env) {
  const keys = ['EVENT', 'ISSUE', 'STAGE_FROM', 'STAGE_TO', 'ACTOR', 'RUN_URL', 'DETAIL', 'RECEIPT', 'RUN_ID', 'REPO', 'BRANCH'];
  const old = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, env);
  const failures = [];
  const outputs = {};
  const core = { info() {}, setFailed: (m) => failures.push(m), setOutput: (k, v) => (outputs[k] = v) };
  try {
    await a.main({ github: git.github, context: { repo: REPO }, core });
  } finally {
    for (const k of keys) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  }
  return { failures, outputs };
}

test('main writes the activity line and a receipt from the inputs', async () => {
  const git = fakeGit();
  const { failures, outputs } = await runMain(git, {
    EVENT: 'build-done', ISSUE: '12', ACTOR: 'bot', RUN_URL: 'https://x/run/5', DETAIL: '{"pr":9}', RUN_ID: '5',
    RECEIPT: '{"repo":"o/r","pr":9,"bundle":"dev","checks":[{"name":"c","passed":true}]}',
  });
  assert.deepStrictEqual(failures, []);
  assert.strictEqual(git.refs['heads/factory-data'], outputs.commit);
  const line = JSON.parse(git.fileAt(a.activityPath(new Date().toISOString())).trim());
  assert.strictEqual(line.event, 'build-done');
  assert.deepStrictEqual(line.detail, { pr: 9 });
  const receipt = JSON.parse(git.fileAt('receipts/12/5.json'));
  assert.strictEqual(receipt.bundle, 'dev');
  assert.strictEqual(receipt.run_url, 'https://x/run/5');
});

test('main without a receipt writes only the log, and bad input fails before any write', async () => {
  const git = fakeGit();
  const ok = await runMain(git, { EVENT: 'x', ISSUE: '3', RUN_ID: '1' });
  assert.deepStrictEqual(ok.failures, []);
  assert.strictEqual(git.fileAt('receipts/3/1.json'), null);

  for (const [env, pattern] of [
    [{ EVENT: '', ISSUE: '3' }, /event is required/],
    [{ EVENT: 'x', ISSUE: 'z' }, /issue must be/],
    [{ EVENT: 'x', ISSUE: '3', REPO: 'bad' }, /owner\/name/],
    [{ EVENT: 'x', ISSUE: '3', RECEIPT: '[1]' }, /JSON object/],
    [{ EVENT: 'x', ISSUE: '3', RECEIPT: '{"a":1}', RUN_ID: 'abc' }, /run id/],
  ]) {
    const fresh = fakeGit();
    const { failures } = await runMain(fresh, env);
    assert.strictEqual(failures.length, 1, JSON.stringify(env));
    assert.match(failures[0], pattern);
    assert.strictEqual(fresh.refs['heads/factory-data'], undefined);
  }
});

test('writes continue the chain, also from the month before', async () => {
  const one = a.chainRecord(activity({ event: 'one' }), null);
  const git = fakeGit({ head: 'seed', files: { 'activity/2026-12.jsonl': JSON.stringify(one) + '\n' } });
  await a.record({ github: git.github, repo: REPO, activity: activity({ event: 'two' }), receipt: null, runId: '1' });
  const lines = git.fileAt('activity/2026-12.jsonl').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(lines[1].prev, one.hash);
  const nov = fakeGit({ head: 'seed', files: { 'activity/2026-11.jsonl': JSON.stringify(one) + '\n' } });
  await a.record({ github: nov.github, repo: REPO, activity: activity({ event: 'first of month' }), receipt: null, runId: '1' });
  assert.strictEqual(JSON.parse(nov.fileAt('activity/2026-12.jsonl')).prev, one.hash);
});

test('main writes the receipt bytes to RECEIPT_FILE for attestation, and the controls come from the fields', async () => {
  const os = require('os');
  const git = fakeGit();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rcpt-')), 'receipt.json');
  const saved = { ...process.env };
  Object.assign(process.env, { ISSUE: '12', EVENT: 'pr-opened', RUN_ID: '555', RUN_URL: 'https://x/run/555', RECEIPT_FILE: file,
    RECEIPT: JSON.stringify({ repo: 'o/r', pr: 9, parent_sha: 'p', head_sha: 'h', checks: [{ name: 'tests', passed: true }] }) });
  const outputs = {};
  try {
    await a.main({ github: git.github, context: { repo: REPO }, core: { setOutput: (k, v) => { outputs[k] = v; }, info() {}, setFailed(m) { throw new Error(m); } } });
  } finally {
    for (const k of ['ISSUE', 'EVENT', 'RUN_ID', 'RUN_URL', 'RECEIPT_FILE', 'RECEIPT']) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; }
  }
  assert.ok(outputs.commit);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), git.fileAt('receipts/12/555.json')); // same bytes as on factory-data
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).controls.some((c) => c.id === 'SOC2-CC8.1'));
});

test('buildReceipt carries the migrate-ci baseline and mapping counts only when they are given', () => {
  const base = { repo: 'o/r', pr: 3, parent_sha: 'p', head_sha: 'h', checks: [{ name: 't', passed: true }] };
  const plain = a.buildReceipt({ issue: 12, runUrl: 'https://x/run/1', createdAt: TS, fields: base });
  assert.ok(!('manual_baseline_minutes' in plain));
  assert.ok(!('migration' in plain));
  const mig = a.buildReceipt({ issue: 12, runUrl: 'https://x/run/1', createdAt: TS, fields: { ...base, manual_baseline_minutes: 480, migration: { mapped: 10, approximated: 2, unmapped: 1, open_questions: 3, junk: 9 } } });
  assert.strictEqual(mig.manual_baseline_minutes, 480);
  assert.deepStrictEqual(mig.migration, { mapped: 10, approximated: 2, unmapped: 1, open_questions: 3 });
  const bad = a.buildReceipt({ issue: 12, runUrl: 'https://x/run/1', createdAt: TS, fields: { ...base, manual_baseline_minutes: -5, migration: { mapped: 'ten' } } });
  assert.ok(!('manual_baseline_minutes' in bad));
  assert.ok(!('migration' in bad));
});
