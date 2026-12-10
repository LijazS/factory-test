'use strict';
// The final status of a migrate-ci run (engine-migrate.yml, CONTRACTS.md section 39): one pure function, so every ending says what happened
// and what to do next. Returns {stage, labels, message, meta}; the workflow hands them to the set-status action.

const { needsPersonMessage } = require('../set-status/set_status.js');

const WORKING = 'building';
const NEEDS_HUMAN = 'stage:needs-human';

// state: leg state from verify_leg inspect (stopped, crashed, missing, done). stop: {stage, labels, message} of a clean stop.
// status: the verified result status. result: the verified result.json. published: whether the pull request step succeeded.
// pr: {ref, url, branch} of the opened pull request. checks: [{passed}] of the verified result.
function decide({ state, stop, status, result, published, pr }) {
  const s = stop || {};
  if (state === 'stopped') {
    return { stage: s.stage || WORKING, labels: s.labels || NEEDS_HUMAN, message: s.message || 'The migration stopped before it started.', meta: {} };
  }
  if (state !== 'done') {
    return { stage: WORKING, labels: NEEDS_HUMAN, message: 'The migration run crashed before it finished. See the run link for details.', meta: {} };
  }
  if (status !== 'success') {
    const message = needsPersonMessage({ result: result || {}, next: 'fix what it names and run factory-migrate again, or take over in Claude Code with the engine\'s local mode (`runtime/local.py migrate-ci --repo .`)' });
    return { stage: WORKING, labels: NEEDS_HUMAN, message, meta: {} };
  }
  if (!published || !pr || !pr.url) {
    return { stage: WORKING, labels: NEEDS_HUMAN, meta: {},
      message: 'The migration finished but the pull request could not be published (for example the branch moved, or the identity may not write workflow files). See the run link for the reason.' };
  }
  const checks = Array.isArray(result && result.checks) ? result.checks : [];
  const summary = result && typeof result.summary === 'string' ? result.summary.trim().slice(0, 2000) : '';
  return {
    stage: 'code-review',
    labels: '',
    message: `Pull request ready for review: ${pr.url}${summary ? `\n\n${summary}` : ''}`,
    meta: {
      prs: [pr.ref],
      branch: pr.branch || '',
      proof: { pr: pr.ref, checks_passed: checks.filter((c) => c && c.passed === true).length, checks_total: checks.length },
    },
  };
}

module.exports = { decide };
