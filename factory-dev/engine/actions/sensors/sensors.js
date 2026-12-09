'use strict';
// Sensors (CONTRACTS.md section 21): one scheduled workflow polls what the App can read and opens work orders.
//   alerts      open Dependabot and code-scanning alerts -> vuln-scan scripts -> vuln-scan/sync.js (same index, same issues)
//   failed-runs failed workflow runs on the default branch -> one type:bug issue per repo and workflow file
// The plan* and decision functions are pure (unit-tested); the run* functions are the I/O shell.
// Called from engine-sensors.yml through actions/github-script. `node sensors.js plan` is the resolve step.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { applyStatus, parseMeta, parseMessage, trustedBodyMeta, isTrustedStatus, labelSpec } = require('../set-status/set_status.js');
const sync = require('../../bundles/vuln-scan/sync.js');

const SENSOR_LABEL = 'source:sensor';
const WINDOW_MS = 2 * 60 * 60 * 1000; // failed-runs looks at runs completed in the last 2 hours
const OWN_WORKFLOW = /^(factory|engine)-/; // the factory's own workflows never open issues
const STARTS_FIX = ['open-prs', 'pass-on-its-own']; // autonomy modes at which intake starts the fix
const VULN_SCAN = path.join(__dirname, '..', '..', 'bundles', 'vuln-scan');
const NEUTRAL_COLOR = 'ededed';

// ---------- pure: which repos each sensor polls ----------

// Returns {alerts: [{app, repo}], failedRuns: [{app, repo}], skipped: [{repo, why}]}.
// Opt-in per app (apps[].sensors). Without a client identity only the factory repo can be read; the identity's token
// covers the factory repo's owner, so repos of other owners are skipped.
function planTargets(config, { factory, hasClient }) {
  const owner = String(factory).split('/')[0];
  const out = { alerts: [], failedRuns: [], skipped: [] };
  const seen = { alerts: new Set(), failedRuns: new Set() };
  for (const app of (config && config.apps) || []) {
    const wanted = { alerts: (app.sensors || []).includes('alerts'), failedRuns: (app.sensors || []).includes('failed-runs') };
    if (!wanted.alerts && !wanted.failedRuns) continue;
    for (const r of app.repos || []) {
      const why = !hasClient && r.name !== factory ? 'no client identity (FACTORY_IDENTITY is github-token)' : r.name.split('/')[0] !== owner ? 'not in the factory repo owner' : '';
      if (why) {
        if (!out.skipped.some((s) => s.repo === r.name)) out.skipped.push({ repo: r.name, why });
        continue;
      }
      for (const key of ['alerts', 'failedRuns']) {
        if (wanted[key] && !seen[key].has(r.name)) {
          seen[key].add(r.name);
          out[key].push({ app: app.name, repo: r.name });
        }
      }
    }
  }
  return out;
}

// runners.verify from factory.yml, default ubuntu-latest; a CodeBuild-hosted runner needs the run id appended.
function runnerFor(config, env = {}) {
  const runner = (config && config.runners && config.runners.verify) || 'ubuntu-latest';
  return typeof runner === 'string' && runner.startsWith('codebuild-') ? `${runner}-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}` : runner;
}

// ---------- pure: failed-runs decisions ----------

// ".github/workflows/ci.yml@refs/heads/main" -> "ci.yml"
function workflowFile(run) {
  const file = String(run.path || '').split('@')[0].split('/').pop();
  return file || '';
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// runs: workflow runs of one repo's default branch (any conclusion). issues: the open failed-runs issues of that
// repo: [{number, meta}]. Returns actions, ordered by workflow file:
//   {type: 'open', workflow, run}         no open issue and the latest run failed
//   {type: 'comment', workflow, issue, run}  the latest run failed on a new commit (head_sha changed)
//   {type: 'pass', workflow, issue, run}  a later run passed (the caller decides whether the issue can close)
function planFailedRuns({ runs, issues, now, windowMs = WINDOW_MS }) {
  const cutoff = Date.parse(now) - windowMs;
  const byFile = new Map();
  for (const run of runs) {
    const file = workflowFile(run);
    if (!file || OWN_WORKFLOW.test(file)) continue;
    if (String(run.event || '').startsWith('pull_request')) continue; // a fork's "main" is not our default branch
    if (run.conclusion !== 'failure' && run.conclusion !== 'success') continue;
    if (Date.parse(run.updated_at || run.created_at) < cutoff) continue;
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push(run);
  }
  const open = [...issues].sort((a, b) => a.number - b.number);
  const actions = [];
  for (const file of [...byFile.keys()].sort()) {
    const list = byFile.get(file).sort((a, b) => b.id - a.id);
    const latest = list[0];
    const issue = open.find((i) => i.meta.workflow === file);
    if (latest.conclusion === 'failure') {
      if (!issue) actions.push({ type: 'open', workflow: file, run: latest });
      else if (issue.meta.head_sha !== latest.head_sha) actions.push({ type: 'comment', workflow: file, issue, run: latest });
      continue;
    }
    if (!issue || latest.id <= num(issue.meta.run_id)) continue;
    // Comment on a pass once: again only after a failure that came after the last "Passing again".
    const lastFailure = Math.max(0, ...list.filter((r) => r.conclusion === 'failure').map((r) => r.id));
    if (issue.meta.passed_run_id === undefined || lastFailure > num(issue.meta.passed_run_id)) {
      actions.push({ type: 'pass', workflow: file, issue, run: latest });
    }
  }
  return actions;
}

// A passing workflow closes its issue only while the factory has not started real work:
// stage intake or fixing (no stage label yet counts as intake) and no factory PR.
function canClose({ labels, prs }) {
  const stages = (labels || []).filter((n) => n.startsWith('stage:') && n !== 'stage:blocked' && n !== 'stage:needs-human');
  const stage = stages.length ? stages[0].slice('stage:'.length) : 'intake';
  return (stage === 'intake' || stage === 'fixing') && !(prs && prs.length);
}

// ---------- pure: issue text ----------

const oneLine = (text, max) => String(text || '').split(/\r?\n/)[0].replace(/`/g, "'").slice(0, max);

function failedRunTitle({ workflow, branch, repo }) {
  return `[ci] ${workflow} failing on ${branch} in ${repo}`.slice(0, 250);
}

function failedRunBody({ run, repo, workflow, jobs }) {
  const commit = `\`${String(run.head_sha || '').slice(0, 7)}\` ${oneLine(run.head_commit && run.head_commit.message, 120)}`.trim();
  return [
    `The workflow \`${workflow}\` failed on \`${run.head_branch}\` in \`${repo}\`.`,
    '',
    `- Run: [${run.id}](${run.html_url})`,
    `- Failing jobs: ${jobs.length ? jobs.map((j) => `\`${oneLine(j, 80)}\``).join(', ') : 'not available'}`,
    `- Head commit: ${commit}`,
    '',
    sync.renderMeta(failedRunMeta({ repo, workflow, run })),
  ].join('\n');
}

function failedRunMeta({ repo, workflow, run, extra = {} }) {
  return { sensor: 'failed-runs', repo, workflow, run_id: run.id, head_sha: run.head_sha, ...extra };
}

// Replaces the hidden meta line of an issue body (appends one when the body has none).
function replaceMeta(body, meta) {
  const text = body || '';
  const prefix = '<!-- factory:meta ';
  const start = text.lastIndexOf(prefix);
  const end = start === -1 ? -1 : text.indexOf(' -->', start);
  const line = sync.renderMeta(meta);
  return start === -1 || end === -1 ? `${text}\n${line}` : text.slice(0, start) + line + text.slice(end + ' -->'.length);
}

// ---------- I/O helpers ----------

async function getJson(url, token, fetchFn = fetch) {
  try {
    const res = await fetchFn(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'factory-sensors' },
    });
    return { status: res.status, data: res.status === 200 ? await res.json() : null };
  } catch (e) {
    return { status: 0, data: null };
  }
}

async function ensureLabel(github, repo, name) {
  try {
    await github.rest.issues.getLabel({ ...repo, name });
  } catch (e) {
    if (e.status !== 404) throw e;
    const { color, description } = labelSpec(name) || { color: NEUTRAL_COLOR, description: '' };
    await github.rest.issues.createLabel({ ...repo, name, color, description });
  }
}

// Open failed-runs issues the sensor made: [{number, labels, body, meta}].
async function listSensorIssues(github, repo) {
  const issues = await github.paginate(github.rest.issues.listForRepo, { ...repo, labels: `${SENSOR_LABEL},type:bug`, state: 'open', per_page: 100 });
  return issues
    .filter((i) => !i.pull_request)
    .map((i) => ({ number: i.number, body: i.body || '', labels: (i.labels || []).map((l) => (typeof l === 'string' ? l : l.name)), meta: trustedBodyMeta(i) }))
    .filter((i) => i.meta.sensor === 'failed-runs');
}

// The factory's status comment of an issue: {prs, message}. prs are the factory PRs recorded in its meta
// (["owner/repo#n", ...]); message is the text under its table (for example a needs-human explanation).
async function statusInfo(github, repo, issue) {
  const comments = await github.paginate(github.rest.issues.listComments, { ...repo, issue_number: issue, per_page: 100 });
  const status = comments.find((c) => isTrustedStatus(c));
  const prs = status ? parseMeta(status.body).prs : [];
  return { prs: Array.isArray(prs) ? prs : [], message: status ? parseMessage(status.body) : '' };
}

// The stage the issue is in now (intake when it has none): a sensor close keeps it, it never claims "released".
function currentStage(labels) {
  const stages = (labels || []).filter((n) => n.startsWith('stage:') && n !== 'stage:blocked' && n !== 'stage:needs-human');
  return stages.length ? stages[0].slice('stage:'.length) : 'intake';
}

// Closes an issue the sensor owns, keeping its stage and its status text (the needs-human explanation stays; the note is appended).
async function closeWithNote({ github, repo, issue, note, reason, deps, core }) {
  const info = await statusInfo(github, repo, issue.number);
  const message = info.message ? `${info.message}\n\n---\n${note}` : note;
  await (deps.applyStatus || applyStatus)({ github, repo, issue: issue.number, stage: currentStage(issue.labels), message, meta: {}, labels: '', runUrl: '', core });
  await github.rest.issues.update({ ...repo, issue_number: issue.number, state: 'closed', state_reason: reason });
}

const { dispatchIntake } = sync; // shared with engine-scan: intake does not run for issues opened by bots

// ---------- I/O: failed-runs ----------

async function failingJobs(api, repo, run, token, fetchFn) {
  const res = await getJson(`${api}/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`, token, fetchFn);
  return res.status === 200 ? (res.data.jobs || []).filter((j) => j.conclusion === 'failure').map((j) => j.name) : [];
}

async function runFailedRuns({ github, repo, config, targets, readToken, core, paused, now = new Date().toISOString(), deps = {} }) {
  const fetchFn = deps.fetch || fetch;
  const api = process.env.GITHUB_API_URL || 'https://api.github.com';
  const result = { opened: 0, commented: 0, passed: 0, removed: 0, closed: 0, failures: 0, created: [] };
  if (!targets.length) return result;
  const issues = await listSensorIssues(github, repo);
  let warned = false;
  for (const target of targets) {
    const info = await getJson(`${api}/repos/${target.repo}`, readToken, fetchFn);
    const branch = info.data && info.data.default_branch;
    const base = branch && `${api}/repos/${target.repo}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=100&status=`;
    const failed = branch ? await getJson(`${base}failure`, readToken, fetchFn) : info;
    const passed = failed.status === 200 ? await getJson(`${base}success`, readToken, fetchFn) : failed;
    if (failed.status !== 200 || passed.status !== 200) {
      if (!warned) core.info(`The token lacks permission for workflow runs (HTTP ${failed.status || passed.status || 'error'}); skipping ${target.repo}`);
      else core.info(`Skipping ${target.repo}: workflow runs not readable`);
      warned = true;
      continue;
    }
    const runs = [...(failed.data.workflow_runs || []), ...(passed.data.workflow_runs || [])];
    const actions = planFailedRuns({ runs, issues: issues.filter((i) => i.meta.repo === target.repo), now });
    core.info(`${target.repo}: ${actions.length} failed-runs action(s).`);
    // An open issue whose workflow file is gone can never see a passing run: say so and close it.
    if (!paused) {
      for (const issue of issues.filter((i) => i.meta.repo === target.repo && i.meta.workflow && !i.meta.workflow_removed)) {
        const res = await getJson(`${api}/repos/${target.repo}/contents/.github/workflows/${encodeURIComponent(issue.meta.workflow)}?ref=${encodeURIComponent(branch)}`, readToken, fetchFn);
        if (res.status !== 404) continue;
        try {
          await github.rest.issues.createComment({ ...repo, issue_number: issue.number, body: `Workflow removed: \`${issue.meta.workflow}\` no longer exists on \`${branch}\`.` });
          if (canClose({ labels: issue.labels, prs: (await statusInfo(github, repo, issue.number)).prs })) {
            await closeWithNote({ github, repo, issue, note: 'Closed by the sensor: the workflow was removed.', reason: 'not_planned', deps, core });
            result.closed++;
          } else {
            await github.rest.issues.update({ ...repo, issue_number: issue.number, body: replaceMeta(issue.body, { ...issue.meta, workflow_removed: true }) });
          }
          issue.meta.workflow_removed = true;
          result.removed++;
        } catch (e) {
          result.failures++;
          core.warning(`workflow removed ${issue.meta.workflow} in ${target.repo}: ${e.message}`);
        }
      }
    }
    for (const a of actions) {
      if (paused) {
        core.info(`  would ${a.type} ${a.workflow}${a.issue ? ` on #${a.issue.number}` : ''} (run ${a.run.id})`);
        continue;
      }
      try {
        if (a.type === 'open') {
          const labels = ['type:bug', SENSOR_LABEL, `app:${target.app}`];
          for (const name of labels) await ensureLabel(github, repo, name);
          const jobs = await failingJobs(api, target.repo, a.run, readToken, fetchFn);
          const created = await github.rest.issues.create({
            ...repo,
            title: failedRunTitle({ workflow: a.workflow, branch: a.run.head_branch, repo: target.repo }),
            body: failedRunBody({ run: a.run, repo: target.repo, workflow: a.workflow, jobs }),
            labels,
          });
          result.opened++;
          result.created.push(created.data.number);
        } else if (a.type === 'comment') {
          await github.rest.issues.createComment({ ...repo, issue_number: a.issue.number, body: `Failed again on a new commit \`${String(a.run.head_sha).slice(0, 7)}\`: ${a.run.html_url}` });
          const meta = { ...a.issue.meta, run_id: a.run.id, head_sha: a.run.head_sha };
          await github.rest.issues.update({ ...repo, issue_number: a.issue.number, body: replaceMeta(a.issue.body, meta) });
          result.commented++;
        } else {
          // One "Passing again" comment (the status text only says the sensor closed it, so the two never repeat each other).
          const text = `Passing again in ${a.run.html_url}`;
          const close = canClose({ labels: a.issue.labels, prs: (await statusInfo(github, repo, a.issue.number)).prs });
          await github.rest.issues.createComment({ ...repo, issue_number: a.issue.number, body: text });
          if (close) {
            await closeWithNote({ github, repo, issue: a.issue, note: 'Closed by the sensor: the workflow is passing again.', reason: 'completed', deps, core });
            result.closed++;
          } else {
            const meta = { ...a.issue.meta, passed_run_id: a.run.id };
            await github.rest.issues.update({ ...repo, issue_number: a.issue.number, body: replaceMeta(a.issue.body, meta) });
          }
          result.passed++;
        }
      } catch (e) {
        result.failures++;
        core.warning(`${a.type} ${a.workflow} in ${target.repo}: ${e.message}`);
      }
    }
  }
  core.info(`failed-runs: ${result.opened} opened, ${result.commented} commented, ${result.passed} passing (${result.closed} closed)${result.failures ? `, ${result.failures} failed` : ''}.`);
  return result;
}

// ---------- I/O: alerts ----------

// import_alerts.py -> main.py (the vuln-scan scripts). Returns {scan, missing}: missing lists the alert kinds the token could not read.
function normaliseAlerts({ repo, dir, token, runUrl, core, spawn = spawnSync }) {
  const sarif = path.join(dir, 'sarif');
  const out = path.join(dir, 'out');
  fs.mkdirSync(sarif, { recursive: true });
  const alertsFile = path.join(sarif, 'alerts.json');
  const imported = spawn('python3', [path.join(VULN_SCAN, 'import_alerts.py'), repo, alertsFile], { env: { ...process.env, GH_TOKEN: token }, encoding: 'utf8' });
  if (imported.status !== 0) throw new Error(`import_alerts.py failed: ${imported.stderr || imported.error || imported.status}`);
  if (imported.stdout) core.info(imported.stdout.trim());
  const inputFile = path.join(dir, 'input.json');
  fs.writeFileSync(inputFile, JSON.stringify({ repo, sarif_dir: sarif, run_url: runUrl }));
  const normalised = spawn('python3', [path.join(VULN_SCAN, 'main.py')], { env: { ...process.env, INPUT_JSON: inputFile, OUTPUT_DIR: out }, encoding: 'utf8' });
  if (normalised.status !== 0) throw new Error(`main.py failed: ${normalised.stderr || normalised.error || normalised.status}`);
  const alerts = JSON.parse(fs.readFileSync(alertsFile, 'utf8'));
  const missing = [];
  if (alerts.dependabot === null) missing.push('Dependabot alerts');
  if (alerts.code_scanning === null) missing.push('code-scanning alerts');
  return { scan: JSON.parse(fs.readFileSync(path.join(out, 'scan.json'), 'utf8')), missing };
}

// The token cannot read this source (HTTP 403 or 404). Expected for Dependabot alerts with the built-in token: say so in the
// log and the run summary, and carry on with the sources that can be read.
function noteMissing(core, kind) {
  const hint = kind === 'Dependabot alerts' ? ' The built-in token cannot read Dependabot alerts; set FACTORY_IDENTITY to client-app or client-token to include them.' : '';
  const line = `The token lacks permission for ${kind}; skipped.${hint}`;
  core.info(line);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    try { fs.appendFileSync(summary, `Sensors: ${line}\n`); } catch (e) { /* the summary is best effort */ }
  }
}

async function runAlerts({ github, repo, config, targets, readToken, runUrl, tmp, core, deps = {} }) {
  const normalise = deps.normalise || normaliseAlerts;
  const doSync = deps.sync || sync.run;
  const result = { opened: 0, closed: 0, failures: 0, created: [] };
  const warned = new Set();
  for (const target of targets) {
    try {
      const { scan, missing } = normalise({ repo: target.repo, dir: path.join(tmp, target.repo.replace('/', '__')), token: readToken, runUrl, core });
      for (const kind of missing) {
        if (!warned.has(kind)) noteMissing(core, kind);
        warned.add(kind);
      }
      if (!(scan.tools_ok || []).length) {
        core.info(`${target.repo}: no alert source readable; the index is left alone.`);
        continue;
      }
      const res = await doSync({ github, repo, config, scan, runUrl, core, extraLabels: [SENSOR_LABEL] });
      result.opened += res.opened;
      result.closed += res.closed;
      result.failures += res.failures;
      result.created.push(...(res.created || []));
    } catch (e) {
      result.failures++;
      core.warning(`alerts ${target.repo}: ${e.message}`);
    }
  }
  return result;
}

// ---------- entry points ----------

// FACTORY_STOP (any non-empty value) stops the line: the workflow passes it in as an env var.
function isStopped(env) {
  return String((env && env.FACTORY_STOP) || '').trim() !== '';
}

async function main({ github, context, core, deps = {} }) {
  try {
    const env = process.env;
    const stopped = isStopped(env);
    // The stopped line reads like paused mode (CONTRACTS.md section 36); sync.js sees the same paused config.
    const parsed = JSON.parse(env.CONFIG_JSON || '{}');
    const config = stopped ? { ...parsed, policies: { ...(parsed.policies || {}), mode: 'paused' } } : parsed;
    const repo = context.repo;
    const factory = `${repo.owner}/${repo.repo}`;
    const paused = ((config.policies && config.policies.mode) || 'shadow') === 'paused';
    const plan = planTargets(config, { factory, hasClient: env.HAS_CLIENT_IDENTITY === 'true' });
    for (const s of plan.skipped) core.info(`Sensors skip ${s.repo}: ${s.why}.`);
    const readToken = env.READ_TOKEN || env.GITHUB_TOKEN || '';
    // ADR-038: alerts are read with their own token (security_events and vulnerability_alerts read); the read token otherwise.
    const alertsToken = env.ALERTS_TOKEN || readToken;
    const runUrl = `${context.serverUrl}/${factory}/actions/runs/${context.runId}`;
    if (stopped) core.info('FACTORY_STOP is set: sensors read and log only.');
    else if (paused) core.info('Mode is paused: sensors read and log only.');
    else if (plan.alerts.length || plan.failedRuns.length) await ensureLabel(github, repo, SENSOR_LABEL);

    const alerts = await runAlerts({ github, repo, config, targets: plan.alerts, readToken: alertsToken, runUrl, tmp: path.join(env.RUNNER_TEMP || '/tmp', 'sensors'), core, deps });
    const failed = await runFailedRuns({ github, repo, config, targets: plan.failedRuns, readToken, core, paused, deps });
    const created = [...alerts.created, ...failed.created];
    const missed = paused ? 0 : await dispatchIntake({ github, repo, workflow: env.INTAKE_WORKFLOW || 'factory-intake.yml', numbers: created, core });
    const failures = alerts.failures + failed.failures + missed;
    if (failures) core.setFailed(`${failures} sensor action(s) failed`);
  } catch (e) {
    core.setFailed(e.message);
  }
}

// `node sensors.js plan`: the resolve job. Writes active, runs_on and repos (short names to scope the read token) to GITHUB_OUTPUT.
function resolve(env = process.env) {
  const config = JSON.parse(env.CONFIG_JSON || '{}');
  const factory = env.GITHUB_REPOSITORY;
  const plan = planTargets(config, { factory, hasClient: env.HAS_CLIENT_IDENTITY === 'true' });
  for (const s of plan.skipped) console.log(`::notice::Sensors skip ${s.repo}: ${s.why}.`);
  const repos = [...new Set([...plan.alerts, ...plan.failedRuns].map((t) => t.repo.split('/')[1]))];
  if (!repos.length) console.log('::notice::No app has sensors turned on.');
  const lines = [`active=${repos.length ? 'true' : 'false'}`, `runs_on=${JSON.stringify(runnerFor(config, env))}`, `repos=${repos.join(',')}`];
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, lines.join('\n') + '\n');
  return lines;
}

if (require.main === module) {
  if (process.argv[2] !== 'plan') throw new Error('usage: sensors.js plan');
  resolve();
}

module.exports = {
  SENSOR_LABEL, WINDOW_MS, STARTS_FIX, planTargets, runnerFor, workflowFile, planFailedRuns, canClose, failedRunTitle, failedRunBody,
  failedRunMeta, replaceMeta, normaliseAlerts, noteMissing, runFailedRuns, runAlerts, dispatchIntake, resolve, isStopped, main,
};
