'use strict';
// onboard, I/O part (CONTRACTS.md section 37). Run from engine-onboard.yml through actions/github-script:
//   gather: reads GitHub for one repo and writes facts.json (the bundle's main.py turns it into the report)
//   write:  merges the report into factory-data/onboarding/<app>.json and appends the summary to the job summary
// The gitleaks scan and the report itself are in the workflow and main.py.

const fs = require('fs');
const path = require('path');
const { guessStack } = require('../../actions/setup/plan.js');
const { writeData } = require('../../actions/record-activity/record_activity.js');

const DATA_BRANCH = 'factory-data';
const APP_RE = /^[a-z][a-z0-9-]*$/;
const CODEOWNERS_PATHS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];
const HISTORY = 20;

const status = (e) => (e && e.status) || 0;

// ---------- pure ----------

// Workflow runs (newest first) -> {readable, success, failure, latest}. Cancelled, skipped and neutral runs say nothing.
function summariseRuns(runs) {
  let success = 0;
  let failure = 0;
  let latest = null;
  for (const run of runs) {
    const kind = run.conclusion === 'success' ? 'success' : ['failure', 'timed_out'].includes(run.conclusion) ? 'failure' : null;
    if (!kind) continue;
    if (kind === 'success') success++;
    else failure++;
    if (!latest) latest = kind;
  }
  return { readable: true, success, failure, latest };
}

// The repo's entry in factory.yml (config as parsed JSON): {stack, build, test, lint}, or null when it has none.
function configRepoEntry(config, target) {
  for (const app of (config && config.apps) || []) {
    for (const repo of (app && app.repos) || []) {
      if (repo && repo.name === target) return repo;
    }
  }
  return null;
}

// What factory.yml says wins, field by field; a field it leaves out keeps the guess.
function applyConfigStack(guessed, entry) {
  const out = { ...guessed };
  if (!entry) return out;
  for (const key of ['stack', 'build', 'test', 'lint']) {
    if (typeof entry[key] === 'string' && entry[key].trim()) out[key] = entry[key].trim();
  }
  return out;
}

// CONFIG_JSON (the whole factory.yml as JSON) when the workflow passes it; null when it is unset or unreadable.
function parseConfig(text) {
  if (!text) return null;
  try {
    const config = JSON.parse(text);
    return config && typeof config === 'object' ? config : null;
  } catch (e) {
    return null;
  }
}

// The file for one app: {version, app, updated_at, repos: {owner/name: report}}. Reports of other repos stay.
function mergeAppFile(existingText, report, now) {
  let file = { version: 1, app: report.app, updated_at: now, repos: {} };
  if (existingText) {
    try {
      const old = JSON.parse(existingText);
      if (old && typeof old === 'object' && old.repos && typeof old.repos === 'object') file = { ...file, repos: old.repos };
    } catch (e) {
      file = { ...file, repos: {} }; // an unreadable old file is replaced
    }
  }
  file.repos = { ...file.repos, [report.repo]: report };
  return JSON.stringify(file, null, 2) + '\n';
}

function appFilePath(app) {
  if (!APP_RE.test(app || '')) throw new Error(`app must match ${APP_RE}, got "${app}"`);
  return `onboarding/${app}.json`;
}

// ---------- gather (I/O) ----------

async function readText(github, repo, filePath) {
  try {
    const res = await github.rest.repos.getContent({ ...repo, path: filePath });
    if (Array.isArray(res.data) || res.data.encoding !== 'base64') return null;
    return Buffer.from(res.data.content, 'base64').toString('utf8');
  } catch (e) {
    if (status(e) === 404) return null;
    throw e;
  }
}

async function gather({ github, repo, app, config = null }) {
  const info = (await github.rest.repos.get(repo)).data;
  const branch = info.default_branch;
  const facts = { repo: `${repo.owner}/${repo.repo}`, app, default_branch: branch, private: !!info.private, archived: !!info.archived };

  let files = [];
  let scripts = {};
  try {
    const root = (await github.rest.repos.getContent({ ...repo, path: '' })).data;
    files = Array.isArray(root) ? root.map((f) => f.name) : [];
    if (files.includes('package.json')) {
      try { scripts = JSON.parse(await readText(github, repo, 'package.json')).scripts || {}; } catch (e) { scripts = {}; }
    }
  } catch (e) {
    files = []; // an empty or unreadable repo has no stack
  }
  facts.stack = applyConfigStack(guessStack({ language: info.language, files, scripts }), configRepoEntry(config, facts.repo));

  try {
    const res = await github.rest.actions.listWorkflowRunsForRepo({ ...repo, branch, status: 'completed', per_page: HISTORY });
    facts.runs = summariseRuns(res.data.workflow_runs || []);
  } catch (e) {
    facts.runs = { readable: false };
  }

  try {
    const b = (await github.rest.repos.getBranch({ ...repo, branch })).data;
    let ruleset = false;
    try {
      const rules = await github.request('GET /repos/{owner}/{repo}/rules/branches/{branch}', { ...repo, branch });
      ruleset = Array.isArray(rules.data) && rules.data.length > 0;
    } catch (e) {
      ruleset = false; // no access to rules: the branch's own protected flag still counts
    }
    facts.protection = { readable: true, protected: !!b.protected || ruleset };
  } catch (e) {
    facts.protection = { readable: false };
  }

  facts.codeowners = { found: false };
  for (const p of CODEOWNERS_PATHS) {
    if (await readText(github, repo, p) !== null) {
      facts.codeowners = { found: true, path: p };
      break;
    }
  }
  return facts;
}

async function mainGather({ github, context, core }) {
  try {
    const env = process.env;
    const [owner, name] = String(env.TARGET || '').split('/');
    if (!owner || !name) throw new Error(`TARGET must be owner/name, got "${env.TARGET}"`);
    const facts = await gather({ github, repo: { owner, repo: name }, app: env.APP, config: parseConfig(env.CONFIG_JSON) });
    fs.mkdirSync(path.dirname(env.FACTS_PATH), { recursive: true });
    fs.writeFileSync(env.FACTS_PATH, JSON.stringify(facts, null, 2) + '\n');
    core.info(`Gathered facts for ${facts.repo}: stack ${facts.stack.stack || 'unknown'}, ${facts.runs.readable ? 'CI history read' : 'CI history unreadable'}`);
  } catch (e) {
    core.setFailed(e.message);
  }
}

// ---------- write (I/O) ----------

async function write({ github, repo, report, now, paused }) {
  const file = appFilePath(report.app);
  if (paused) return '';
  return writeData({
    github, repo, branch: DATA_BRANCH, message: `onboarding: ${report.repo}`,
    build: async (read) => [{ path: file, content: mergeAppFile(await read(file), report, now) }],
  });
}

async function mainWrite({ github, context, core }) {
  try {
    const env = process.env;
    const report = JSON.parse(fs.readFileSync(path.join(env.OUTPUT_DIR, 'onboarding.json'), 'utf8'));
    const summary = fs.readFileSync(path.join(env.OUTPUT_DIR, 'summary.md'), 'utf8');
    if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary + '\n');
    const paused = String(env.PAUSED || '') === 'true';
    const sha = await write({ github, repo: context.repo, report, now: new Date().toISOString(), paused });
    core.info(paused ? 'Mode is paused: the report was not written to factory-data.' : `Wrote onboarding/${report.app}.json in commit ${sha}`);
    if (report.status === 'blocked') core.setFailed(`${report.repo} is blocked: ${report.secret_findings.length} possible secret(s) found. See the summary.`);
  } catch (e) {
    core.setFailed(e.message);
  }
}

module.exports = { configRepoEntry, applyConfigStack, parseConfig, summariseRuns, mergeAppFile, appFilePath, gather, write, mainGather, mainWrite };
