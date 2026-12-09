'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const proof = require(path.join(__dirname, '..', 'actions', 'publish', 'proof.js'));

const RESULT = {
  status: 'success',
  checks: [
    { name: 'repro_check', passed: true, detail: 'long output\nrepro_check: ok', summary: 'repro test tests/a.test.js fails without the fix and passes with it' },
    { name: 'repo_commands', passed: false, detail: 'first\nrepo_commands FAILED: test' },
    { name: 'bad name/<x>', passed: true, summary: 'a <b>bold</b>\nsecond line <!-- sneaky --> | pipe' },
  ],
};

test('checksOf keeps name, result and a one-line summary, falling back to the last detail line', () => {
  const [a, b, c] = proof.checksOf(RESULT);
  assert.deepStrictEqual(a, { name: 'repro_check', passed: true, summary: 'repro test tests/a.test.js fails without the fix and passes with it' });
  assert.deepStrictEqual(b, { name: 'repo_commands', passed: false, summary: 'repo_commands FAILED: test' });
  assert.strictEqual(c.name, 'bad_name__x_');
  assert.ok(!/[<>\n]|<!--|-->/.test(c.summary), c.summary);
  assert.deepStrictEqual(proof.checksOf({}), []);
  assert.deepStrictEqual(proof.checksOf({ checks: 'x' }), []);
});

test('countChecks', () => {
  assert.deepStrictEqual(proof.countChecks(RESULT), { passed: 2, total: 3 });
  assert.deepStrictEqual(proof.countChecks({ status: 'success' }), { passed: 0, total: 0 });
});

test('proofBlock lists every check with its result, then the run and the receipt', () => {
  const block = proof.proofBlock({
    result: RESULT,
    runUrl: 'https://github.com/o/f/actions/runs/7',
    receipt: 'receipts/12/7.json',
    receiptUrl: 'https://github.com/o/f/blob/factory-data/receipts/12/7.json',
  });
  assert.ok(block.startsWith(proof.START) && block.endsWith(proof.END));
  assert.match(block, /^## Proof$/m);
  assert.match(block, /2 of 3 checks passed\./);
  assert.match(block, /- `repro_check`: \*\*passed\*\*\. repro test tests\/a\.test\.js fails without the fix/);
  assert.match(block, /- `repo_commands`: \*\*FAILED\*\*\. repo_commands FAILED: test/);
  assert.match(block, /- Run: \[workflow run\]\(https:\/\/github\.com\/o\/f\/actions\/runs\/7\)/);
  assert.match(block, /- Receipt: \[receipts\/12\/7\.json\]\(https:\/\/github\.com\/o\/f\/blob\/factory-data\/receipts\/12\/7\.json\) \(branch factory-data\)/);
});

test('proofBlock without checks, run or receipt still says so', () => {
  const block = proof.proofBlock({ result: { status: 'success' } });
  assert.match(block, /No automated checks were recorded/);
  assert.ok(!/Run:|Receipt:/.test(block));
  assert.match(proof.proofBlock({ result: {}, receipt: 'receipts/1/2.json' }), /Receipt: `receipts\/1\/2\.json`/);
});

test('withProof appends the block once and then replaces it', () => {
  const one = proof.proofBlock({ result: RESULT });
  const two = proof.proofBlock({ result: { checks: [{ name: 'x', passed: true }] } });
  const first = proof.withProof('## What changed\n\nPart of #1\n', one);
  assert.ok(first.startsWith('## What changed') && first.endsWith(`${proof.END}\n`));
  const second = proof.withProof(`${first}\nSiblings text\n`, two);
  assert.strictEqual(second.split(proof.START).length, 2);
  assert.ok(second.includes('`x`') && !second.includes('repro_check'));
  assert.ok(second.endsWith('Siblings text\n'));
  assert.strictEqual(proof.withProof(second, two), second);
  assert.strictEqual(proof.withProof('', one), `${one}\n`);
  assert.strictEqual(proof.withProof(null, '$&$1'), '$&$1\n');
});

test('appendProofLine adds a line inside the block and a rerun replaces it instead of repeating', () => {
  const body = proof.withProof('Intro\n', proof.proofBlock({ result: RESULT }));
  const a = proof.appendProofLine(body, 'review', 'Factory review: comment, 1 finding');
  assert.match(a, /- <!-- proof:review -->Factory review: comment, 1 finding\n<!-- \/factory:proof -->/);
  const b = proof.appendProofLine(a, 'review', 'Factory review: approve, 0 findings');
  assert.strictEqual(b.split('proof:review').length, 2);
  assert.ok(b.includes('approve, 0 findings') && !b.includes('comment, 1 finding'));
  const c = proof.appendProofLine(b, 'verify', 'factory/verify: success');
  assert.ok(c.includes('proof:review') && c.includes('proof:verify'));
  assert.strictEqual(proof.appendProofLine(c, 'verify', 'factory/verify: success'), c);
  assert.ok(c.startsWith('Intro\n'));
  assert.strictEqual(c.split(proof.START).length, 2);
});

test('appendProofLine creates a minimal block when the body has none, and checks the key and the text', () => {
  const body = proof.appendProofLine('Some text', 'verify', 'line');
  assert.match(body, /^Some text\n\n<!-- factory:proof -->\n## Proof\n\n- <!-- proof:verify -->line\n<!-- \/factory:proof -->\n$/);
  assert.match(proof.appendProofLine(null, 'review', 'x'), /^<!-- factory:proof -->/);
  assert.throws(() => proof.appendProofLine('', 'Bad Key', 'x'), /key/);
  const odd = proof.appendProofLine('', 'review', 'a\nb <!-- c --> <img src=x>');
  assert.ok(!/<img|\nb/.test(odd), odd);
});

test('extractProof returns the text between the markers without markers and hidden keys', () => {
  const body = proof.appendProofLine(proof.withProof('Intro\n', proof.proofBlock({ result: RESULT })), 'review', 'Factory review: approve');
  const text = proof.extractProof(`${body}\nAfter`);
  assert.ok(text.startsWith('## Proof'));
  assert.match(text, /- Factory review: approve$/);
  assert.ok(!/<!--/.test(text) && !text.includes('Intro') && !text.includes('After'));
  assert.strictEqual(proof.extractProof('no block'), '');
  assert.strictEqual(proof.extractProof(`${proof.START} never closed`), '');
  assert.strictEqual(proof.extractProof(null), '');
});

function fakePulls(body, { loseFirstWrite = false } = {}) {
  const state = { body, writes: 0 };
  return {
    state,
    github: { rest: { pulls: {
      get: async () => ({ data: { body: state.body } }),
      update: async ({ body: next }) => {
        state.writes += 1;
        if (loseFirstWrite && state.writes === 1) return {}; // another job wrote at the same time and won
        state.body = next;
        return {};
      },
    } } },
  };
}

test('appendToPr writes the line, and does not write again when nothing changes', async () => {
  const f = fakePulls(proof.proofBlock({ result: RESULT }));
  const args = { github: f.github, owner: 'o', repo: 'r', pull_number: 5, key: 'review', line: 'Factory review: approve' };
  assert.strictEqual(await proof.appendToPr(args), true);
  assert.match(f.state.body, /proof:review -->Factory review: approve/);
  assert.strictEqual(f.state.writes, 1);
  assert.strictEqual(await proof.appendToPr(args), true);
  assert.strictEqual(f.state.writes, 1);
});

test('appendToPr tries again when a write was lost, and gives up after 3 attempts', async () => {
  const lost = fakePulls('Body', { loseFirstWrite: true });
  assert.strictEqual(await proof.appendToPr({ github: lost.github, owner: 'o', repo: 'r', pull_number: 5, key: 'verify', line: 'ok' }), true);
  assert.strictEqual(lost.state.writes, 2);
  const never = fakePulls('Body');
  never.github.rest.pulls.update = async () => ({});
  assert.strictEqual(await proof.appendToPr({ github: never.github, owner: 'o', repo: 'r', pull_number: 5, key: 'verify', line: 'ok' }), false);
});

test('proofBlock lists criterion -> tests -> outcome from outputs.tests, using the test_proof check', () => {
  const outputs = { tests: { files: ['t.py'], command: 'x', criteria: [
    { criterion: 'Joins words <b>', tests: ['test_joins', 'test_empty'] },
    { criterion: 'No tests', tests: [] },
    { nope: 1 },
  ] } };
  const ok = { status: 'success', outputs, checks: [{ name: 'test_proof', passed: true, summary: 's' }] };
  const block = proof.proofBlock({ result: ok });
  assert.match(block, /- Joins words b -> `test_joins`, `test_empty`: \*\*passed\*\*/);
  assert.match(block, /- No tests -> no test named: \*\*passed\*\*/);
  assert.strictEqual(proof.criteriaOf(ok).length, 2);
  const bad = proof.proofBlock({ result: { ...ok, checks: [{ name: 'test_proof', passed: false }] } });
  assert.match(bad, /\*\*FAILED\*\*/);
  assert.strictEqual(proof.criteriaOf({ status: 'success', outputs }) [0].passed, false);
  assert.ok(!proof.proofBlock({ result: RESULT }).includes('Criteria and the tests'));
});

test('controlsLine lists the control ids of the receipt and says nothing without them', () => {
  assert.strictEqual(proof.controlsLine([{ id: 'SOC2-CC8.1' }, { id: 'ISO27001-A.8.32' }, 'ITIL4-change-enablement']), 'Controls: SOC2-CC8.1, ISO27001-A.8.32, ITIL4-change-enablement (evidence in the receipt)');
  assert.strictEqual(proof.controlsLine([]), '');
  assert.strictEqual(proof.controlsLine(undefined), '');
  assert.strictEqual(proof.controlsLine([{ id: 'bad id <x>' }, { name: 'no id' }]), ''); // only plain ids reach a PR body
});

test('proofBlock adds a Controls line only when the receipt has controls; appendProofLine keeps one per key', () => {
  assert.ok(!proof.proofBlock({ result: RESULT, receipt: 'receipts/1/2.json' }).includes('Controls:'));
  const block = proof.proofBlock({ result: RESULT, receipt: 'receipts/1/2.json', controls: [{ id: 'SOC2-CC8.1' }] });
  assert.match(block, /\n- Controls: SOC2-CC8\.1 \(evidence in the receipt\)\n<!-- \/factory:proof -->$/);
  const once = proof.appendProofLine(proof.withProof('Intro\n', proof.proofBlock({ result: RESULT })), 'controls', proof.controlsLine(['SOC2-CC8.1']));
  const twice = proof.appendProofLine(once, 'controls', proof.controlsLine(['SOC2-CC8.1', 'ISO27001-A.8.15']));
  assert.strictEqual((twice.match(/Controls:/g) || []).length, 1);
  assert.match(proof.extractProof(twice), /Controls: SOC2-CC8\.1, ISO27001-A\.8\.15/);
});
