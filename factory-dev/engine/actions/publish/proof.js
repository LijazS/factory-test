'use strict';
// The proof block of a code pull request (CONTRACTS.md section 22). Pure helpers plus one REST call.
// publish code-pr writes the block from result.json; engine-review and engine-verify add one line each with
// appendProofLine (a line has a key, so a rerun replaces its line instead of repeating it).

const START = '<!-- factory:proof -->';
const END = '<!-- /factory:proof -->';
const KEY_RE = /^[a-z][a-z0-9-]*$/;
const MAX_TEXT = 300;

// One line of plain text: no newlines, no HTML comment or tag characters, at most MAX_TEXT characters.
function clean(text, max = MAX_TEXT) {
  return String(text === undefined || text === null ? '' : text).replace(/<!--|-->/g, ' ').replace(/[<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// result.checks -> [{name, passed, summary}]. Without a PROOF line the summary falls back to the last line of the detail.
function checksOf(result) {
  const list = result && Array.isArray(result.checks) ? result.checks : [];
  return list.filter((c) => c && typeof c === 'object' && typeof c.name === 'string').map((c) => {
    const detail = typeof c.detail === 'string' ? c.detail.trim().split('\n').pop() : '';
    return { name: c.name.replace(/[^A-Za-z0-9_.-]/g, '_'), passed: c.passed === true, summary: clean(c.summary || detail) };
  });
}

// result.outputs.tests.criteria -> [{criterion, tests, passed}]. passed is the outcome of the test_proof check, which runs the
// recorded tests on the base (they must fail) and on the head (they must pass); a result without the check counts as not passed.
function criteriaOf(result) {
  const tests = result && result.outputs && result.outputs.tests;
  const list = tests && Array.isArray(tests.criteria) ? tests.criteria : [];
  const check = checksOf(result).find((c) => c.name === 'test_proof');
  return list.filter((e) => e && typeof e.criterion === 'string' && Array.isArray(e.tests)).slice(0, 30).map((e) => ({
    criterion: clean(e.criterion, 160),
    tests: e.tests.filter((t) => typeof t === 'string').slice(0, 5).map((t) => clean(t, 80)).filter(Boolean),
    passed: !!check && check.passed,
  }));
}

// {passed, total} for the status meta and the board chip.
function countChecks(result) {
  const checks = checksOf(result);
  return { passed: checks.filter((c) => c.passed).length, total: checks.length };
}

// The path of the receipt on the factory-data branch (CONTRACTS.md section 14).
const receiptPath = (issue, runId) => `receipts/${issue}/${runId}.json`;

// "Controls: SOC2-CC8.1, ISO27001-A.8.32" from the receipt's `controls` ([{id}] or ids). '' when there are none, so
// nothing is claimed that the receipt does not carry.
function controlsLine(controls) {
  const ids = (Array.isArray(controls) ? controls : []).map((c) => (c && typeof c === 'object' ? c.id : c)).filter((id) => typeof id === 'string' && /^[A-Za-z0-9._-]+$/.test(id));
  return ids.length ? `Controls: ${ids.join(', ')} (evidence in the receipt)` : '';
}

// result: parsed result.json. runUrl, receipt (path), receiptUrl, controls (from the receipt): optional. Returns the whole block, markers included.
function proofBlock({ result, runUrl, receipt, receiptUrl, controls }) {
  const checks = checksOf(result);
  const passed = checks.filter((c) => c.passed).length;
  const lines = [START, '## Proof', ''];
  lines.push(checks.length ? `${passed} of ${checks.length} checks passed.` : 'No automated checks were recorded for this change.');
  lines.push('');
  for (const c of checks) lines.push(`- \`${c.name}\`: **${c.passed ? 'passed' : 'FAILED'}**${c.summary ? `. ${c.summary}` : ''}`);
  const criteria = criteriaOf(result);
  if (criteria.length) {
    lines.push('', 'Criteria and the tests that prove them (fail on the base, pass on the head):', '');
    for (const e of criteria) lines.push(`- ${e.criterion} -> ${e.tests.map((t) => `\`${t}\``).join(', ') || 'no test named'}: **${e.passed ? 'passed' : 'FAILED'}**`);
    lines.push('');
  }
  if (runUrl) lines.push(`- Run: [workflow run](${runUrl})`);
  if (receipt) lines.push(`- Receipt: ${receiptUrl ? `[${receipt}](${receiptUrl})` : `\`${receipt}\``} (branch factory-data)`);
  const controlsText = controlsLine(controls);
  if (controlsText) lines.push(`- ${controlsText}`);
  lines.push(END);
  return lines.join('\n');
}

// Position of the block in body: {start, end} (end is after the end marker), or null.
function findBlock(body) {
  const start = body.indexOf(START);
  const close = start === -1 ? -1 : body.indexOf(END, start);
  return close === -1 ? null : { start, end: close + END.length };
}

// Replaces the proof block in body, or appends it when there is none.
function withProof(body, block) {
  const text = body || '';
  const at = findBlock(text);
  if (at) return text.slice(0, at.start) + block + text.slice(at.end);
  return text.replace(/\s+$/, '') + (text.trim() ? '\n\n' : '') + block + '\n';
}

// Adds "- <line>" to the end of the proof block, replacing the earlier line with the same key.
// Without a block, a minimal one is appended. Returns the new body.
function appendProofLine(body, key, line) {
  if (!KEY_RE.test(key)) throw new Error(`proof line key must be lowercase letters, digits and dashes, got "${key}"`);
  const tag = `<!-- proof:${key} -->`;
  const entry = `- ${tag}${clean(line)}`;
  const text = body || '';
  const at = findBlock(text);
  if (!at) return withProof(text, [START, '## Proof', '', entry, END].join('\n'));
  const block = text.slice(at.start, at.end).split('\n').filter((l) => !l.includes(tag));
  block.splice(block.length - 1, 0, entry); // before the end marker
  return text.slice(0, at.start) + block.join('\n') + text.slice(at.end);
}

// The text between the markers without markers and hidden comments, ready for a markdown renderer. '' when none.
function extractProof(body) {
  const text = String(body || '');
  const at = findBlock(text);
  if (!at) return '';
  return text.slice(at.start + START.length, at.end - END.length).replace(/<!--[\s\S]*?-->/g, '').trim();
}

// Reads the pull request, adds the line and writes the body back. Two jobs (review and verify) can write at the same
// time, so it reads the body again and tries again, up to 3 times, until its line is there. Returns true when written.
async function appendToPr({ github, owner, repo, pull_number, key, line }) {
  const tag = `<!-- proof:${key} -->`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { data } = await github.rest.pulls.get({ owner, repo, pull_number });
    const body = appendProofLine(data.body, key, line);
    if (body !== (data.body || '')) await github.rest.pulls.update({ owner, repo, pull_number, body });
    const check = await github.rest.pulls.get({ owner, repo, pull_number });
    if ((check.data.body || '').includes(`${tag}${clean(line)}`)) return true;
  }
  return false;
}

module.exports = { START, END, clean, controlsLine, checksOf, criteriaOf, countChecks, receiptPath, proofBlock, withProof, appendProofLine, extractProof, appendToPr };
