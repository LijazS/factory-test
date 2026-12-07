'use strict';
// Reports the hidden-test run of engine-verify.yml as the check run "factory/verify" (CONTRACTS.md section 19).
// The summary lists the names of failing tests only (lines "FAIL: <name>" of run.sh's output). It never contains test
// bodies or any other output, because the pull request author, a build agent, must not learn what the hidden tests check.

const fs = require('fs');
const proof = require('../publish/proof');

const CHECK_NAME = 'factory/verify';
const MAX_NAMES = 50;
const MAX_NAME_LENGTH = 120;
const MAX_LOG_BYTES = 1024 * 1024;
const FAIL_LINE = /^FAIL:[ \t]*(.+?)[ \t]*$/;

// Failing test names from run.sh's output, in order, without duplicates. Control characters and backticks are removed.
function parseFailures(output) {
  const names = [];
  for (const line of String(output || '').split(/\r?\n/)) {
    const m = FAIL_LINE.exec(line);
    if (!m) continue;
    const name = m[1].replace(/[\u0000-\u001f\u007f`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

// state: no_holdout | no_tests | error | ran. Returns {conclusion, title, summary}.
function summarize({ state, exitCode, output, message, app, repoName }) {
  const where = app && repoName ? `${app}/${repoName}` : 'this repo';
  if (state === 'no_holdout') {
    return { conclusion: 'neutral', title: 'No hidden tests', summary: 'verify.holdout_repo is not set in factory.yml, so there are no hidden tests to run.' };
  }
  if (state === 'no_tests') {
    return { conclusion: 'neutral', title: 'No hidden tests', summary: message || `The holdout repo has no folder ${where}/ with a run.sh, so there are no hidden tests for it.` };
  }
  if (state === 'error') {
    return { conclusion: 'failure', title: 'Hidden tests could not run', summary: message || 'The hidden tests could not be run. See the workflow run for the reason.' };
  }
  if (Number(exitCode) === 0) {
    return { conclusion: 'success', title: 'Hidden tests passed', summary: `All hidden tests for ${where} passed.` };
  }
  const names = parseFailures(output);
  const title = names.length ? `${names.length} hidden test${names.length === 1 ? '' : 's'} failed` : 'Hidden tests failed';
  const lines = [`The hidden tests for ${where} failed (run.sh exit code ${Number(exitCode)}${Number(exitCode) === 124 ? ', timed out' : ''}).`];
  if (names.length) {
    lines.push('', 'Failing tests:', ...names.slice(0, MAX_NAMES).map((n) => `- \`${n}\``));
    if (names.length > MAX_NAMES) lines.push(`- and ${names.length - MAX_NAMES} more`);
  } else {
    lines.push('', 'run.sh reported no failing test names (lines starting with "FAIL:").');
  }
  return { conclusion: 'failure', title, summary: lines.join('\n') };
}

// Works out the state from the outcomes of the workflow steps (see engine-verify.yml).
function decide(env) {
  const { PLAN_STATE, PLAN_MESSAGE, HOLDOUT_OUTCOME, FIND_STATE, FIND_MESSAGE, APP_OUTCOME, RUN_EXIT, HOLDOUT_REPO } = env;
  if (PLAN_STATE === 'no_holdout') return { state: 'no_holdout' };
  if (PLAN_STATE === 'error') return { state: 'error', message: PLAN_MESSAGE };
  if (HOLDOUT_OUTCOME !== 'success') return { state: 'error', message: `The holdout repo ${HOLDOUT_REPO} could not be checked out (does it exist, have a commit, and can the App read it?).` };
  if (FIND_STATE === 'no_tests') return { state: 'no_tests', message: FIND_MESSAGE };
  if (APP_OUTCOME !== 'success') return { state: 'error', message: 'The pull request head could not be checked out.' };
  if (RUN_EXIT === undefined || RUN_EXIT === '') return { state: 'error', message: 'run.sh did not run.' };
  return { state: 'ran' };
}

function readLog(path) {
  try {
    const size = fs.statSync(path).size;
    const fd = fs.openSync(path, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(size, MAX_LOG_BYTES));
      fs.readSync(fd, buffer, 0, buffer.length, 0);
      return buffer.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    return '';
  }
}

async function main({ github, core, context }) {
  const env = process.env;
  const [owner, repo] = String(env.TARGET_REPO || '').split('/');
  if (!owner || !repo || !/^[0-9a-f]{40}$/.test(env.HEAD_SHA || '')) throw new Error('TARGET_REPO and HEAD_SHA are required');
  const decision = decide(env);
  const report = summarize({
    ...decision,
    exitCode: env.RUN_EXIT,
    output: decision.state === 'ran' ? readLog(env.LOG_PATH) : '',
    app: env.APP,
    repoName: env.REPO_NAME,
  });
  await github.rest.checks.create({
    owner,
    repo,
    name: CHECK_NAME,
    head_sha: env.HEAD_SHA,
    status: 'completed',
    conclusion: report.conclusion,
    details_url: `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`,
    output: { title: report.title, summary: report.summary },
  });
  core.info(`${CHECK_NAME}: ${report.conclusion} (${report.title})`);
  // The conclusion also goes into the proof block of the pull request body (CONTRACTS.md section 22). Test names stay out.
  const runUrl = `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`;
  try {
    await proof.appendToPr({ github, owner, repo, pull_number: Number(env.PR_NUMBER), key: 'verify', line: `${CHECK_NAME}: ${report.conclusion}, ${report.title} ([run](${runUrl}))` });
  } catch (e) {
    core.warning(`Could not add the hidden-test result to the proof block: ${e.message}`);
  }
  core.setOutput('conclusion', report.conclusion);
}

module.exports = { CHECK_NAME, parseFailures, summarize, decide, main };
