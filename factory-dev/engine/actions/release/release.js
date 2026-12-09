'use strict';
// Release (gate 3, CONTRACTS.md section 28). Steps of engine-release.yml, run through actions/github-script:
//   collect  (notes job)    pick the app's ready-to-release items, write the plan and the release bundle input
//   recheck  (release job)  after the approval: drop items a person moved meanwhile; stop when none is left
//   perform  (release job)  after the environment approval: tag the app repo or dispatch the client's deploy workflow
//   finish   (release job)  write factory-data/releases/<app>/<version>.json and the activity lines, move the items to
//                           released and close them, then start the scan (and pen-test reruns) the reconciler would have started
// The pure functions are unit-tested; the step functions take an octokit-like `github`.

const fs = require('fs');
const path = require('path');
const { applyStatus, isStatusComment, isTrustedStatus, parseMeta } = require('../set-status/set_status.js');
const { writeData, appendLine, activityPath, buildActivityRecord } = require('../record-activity/record_activity.js');
const { PENTEST_WORKFLOW, rerunInputs } = require('../reconcile/pentest-rerun.js');
const { parsePrRef } = require('../reconcile/reconcile.js');

const STAGE_READY = 'ready-to-release';
const STAGE_DONE = 'released';
const SCAN_WORKFLOW = 'factory-scan.yml';
const DATA_BRANCH = 'factory-data';
const DEFAULT_ENVIRONMENT = 'production';
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const WORKFLOW_RE = /^[A-Za-z0-9_.-]+\.ya?ml$/;
const PERSON_OWNED = ['stage:needs-human', 'stage:blocked'];

// ---------- pure logic ----------

const two = (n) => String(n).padStart(2, '0');

// release-YYYYMMDD-HHMM in UTC
function releaseVersion(now) {
  const d = new Date(now);
  return `release-${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}-${two(d.getUTCHours())}${two(d.getUTCMinutes())}`;
}

// The app object of factory.yml named `name`; throws a plain message when missing.
function appNamed(config, name) {
  const app = ((config && config.apps) || []).find((a) => a.name === name);
  if (!app) throw new Error(`App "${name}" is not in factory.yml`);
  return app;
}

// apps[].release with its defaults: {method, repo, workflow, ref, environment}. ref '' means the repo's default branch.
function releaseTarget(app) {
  const r = app.release;
  if (!r || typeof r !== 'object') throw new Error(`App "${app.name}" has no release config in factory.yml, so there is nothing to release through gate 3`);
  if (r.method !== 'tag' && r.method !== 'dispatch') throw new Error(`apps[].release.method must be tag or dispatch, got "${r.method}"`);
  const repo = r.repo || (app.repos && app.repos[0] && app.repos[0].name);
  if (typeof repo !== 'string' || !REPO_RE.test(repo)) throw new Error(`Release repo must look like owner/name, got "${repo}"`);
  if (r.method === 'dispatch' && !(typeof r.workflow === 'string' && WORKFLOW_RE.test(r.workflow))) {
    throw new Error('Release method dispatch needs release.workflow, a workflow file name such as deploy.yml');
  }
  return {
    method: r.method,
    repo,
    workflow: r.method === 'dispatch' ? r.workflow : '',
    ref: r.ref || '',
    environment: typeof r.environment === 'string' && r.environment.trim() ? r.environment.trim() : DEFAULT_ENVIRONMENT,
  };
}

// "12, 15" -> [12, 15]; empty -> []. Anything else throws.
function parseIssueList(text) {
  const parts = String(text || '').split(',').map((s) => s.trim().replace(/^#/, '')).filter(Boolean);
  for (const p of parts) if (!/^[1-9][0-9]*$/.test(p)) throw new Error(`issues must be a comma-separated list of issue numbers, got "${p}"`);
  return [...new Set(parts.map(Number))];
}

// issue: {number, title, html_url, labels: [names], meta}. Returns the item the notes and the record use.
function itemOf(issue, factoryRepo) {
  const typeLabel = issue.labels.find((n) => n.startsWith('type:'));
  const prs = [];
  for (const entry of Array.isArray(issue.meta.prs) ? issue.meta.prs : []) {
    const ref = parsePrRef(entry, factoryRepo);
    if (ref) prs.push({ ref: ref.ref, url: `https://github.com/${ref.repo}/pull/${ref.number}` });
  }
  const p = issue.meta.proof;
  const proof = p && Number.isInteger(p.checks_passed) && Number.isInteger(p.checks_total)
    ? { checks_passed: p.checks_passed, checks_total: p.checks_total } : null;
  return { number: issue.number, title: issue.title, type: typeLabel ? typeLabel.slice(5) : 'other', url: issue.html_url, prs, proof };
}

// Which of the open ready-to-release issues go into this release. issues: [{number, title, html_url, labels, meta}].
// wanted: issue numbers asked for (empty = every ready item of the app). Returns {items, skipped: [{number, reason}]}.
function selectItems(issues, { app, config, wanted, factoryRepo }) {
  const onlyApp = ((config && config.apps) || []).length === 1;
  const items = [];
  const skipped = [];
  for (const issue of issues) {
    if (!issue.labels.includes(`stage:${STAGE_READY}`)) continue;
    const appLabel = issue.labels.find((n) => n.startsWith('app:'));
    const own = appLabel ? appLabel.slice(4) === app : onlyApp;
    if (!own) continue;
    if (wanted.length && !wanted.includes(issue.number)) continue;
    const owned = issue.labels.find((n) => PERSON_OWNED.includes(n));
    if (owned) {
      skipped.push({ number: issue.number, reason: `has ${owned}, a person owns it` });
      continue;
    }
    items.push(itemOf(issue, factoryRepo));
  }
  for (const n of wanted) {
    if (!items.some((i) => i.number === n) && !skipped.some((s) => s.number === n)) {
      skipped.push({ number: n, reason: `is not an open ${STAGE_READY} item of app "${app}"` });
    }
  }
  items.sort((a, b) => a.number - b.number);
  return { items, skipped };
}

// Logins of the people who approved the environment, from GET /actions/runs/{id}/approvals.
function approvers(approvals) {
  const names = (Array.isArray(approvals) ? approvals : [])
    .filter((a) => a && a.state === 'approved' && a.user && a.user.login).map((a) => a.user.login);
  return [...new Set(names)];
}

// factory-data/releases/<app>/<version>.json (section 28)
function buildRecord({ version, app, items, notes, approvedBy, createdAt, runUrl, target }) {
  return {
    version,
    app,
    items: items.map((i) => i.number),
    prs: [...new Set(items.flatMap((i) => i.prs.map((p) => p.ref)))],
    notes,
    approved_by: approvedBy,
    created_at: createdAt,
    run_url: runUrl,
    target,
  };
}

const recordPath = (app, version) => `releases/${app}/${version}.json`;

// The repos the released items changed, once each (the scan runs there).
function changedRepos(items) {
  return [...new Set(items.flatMap((i) => i.prs.map((p) => p.ref.split('#')[0])))];
}

// ---------- step functions ----------

const ownerRepo = (full) => { const [owner, repo] = full.split('/'); return { owner, repo }; };
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const runUrlOf = (context) => `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`;

async function statusMeta(github, repo, number) {
  const comments = await github.paginate(github.rest.issues.listComments, { ...repo, issue_number: number, per_page: 100 });
  const status = comments.find((c) => isTrustedStatus(c));
  return status ? parseMeta(status.body) : {};
}

// env: APP, ISSUES, CONFIG_JSON, PLAN_DIR. Writes PLAN_DIR/plan.json and PLAN_DIR/bundle-input.json.
async function collect({ github, context, core, env = process.env, now = new Date() }) {
  const config = JSON.parse(env.CONFIG_JSON);
  if (config.policies && config.policies.mode === 'paused') throw new Error('The factory is paused (policies.mode), so no release can start');
  const app = appNamed(config, env.APP);
  const target = releaseTarget(app);
  const factoryRepo = `${context.repo.owner}/${context.repo.repo}`;
  const raw = await github.paginate(github.rest.issues.listForRepo, { ...context.repo, state: 'open', labels: `stage:${STAGE_READY}`, per_page: 100 });
  const issues = [];
  for (const i of raw.filter((x) => !x.pull_request)) {
    issues.push({ number: i.number, title: i.title, html_url: i.html_url, labels: i.labels.map((l) => (typeof l === 'string' ? l : l.name)),
      meta: await statusMeta(github, context.repo, i.number) });
  }
  const { items, skipped } = selectItems(issues, { app: app.name, config, wanted: parseIssueList(env.ISSUES), factoryRepo });
  for (const s of skipped) core.warning(`#${s.number} ${s.reason}; it is not in this release`);
  const version = releaseVersion(now);
  fs.mkdirSync(env.PLAN_DIR, { recursive: true });
  fs.writeFileSync(path.join(env.PLAN_DIR, 'plan.json'), JSON.stringify({ version, app: app.name, target, items, skipped }, null, 2));
  fs.writeFileSync(path.join(env.PLAN_DIR, 'bundle-input.json'),
    JSON.stringify({ app: app.name, version, items, config, run_url: runUrlOf(context) }));
  core.setOutput('has_items', items.length ? 'true' : 'false');
  core.setOutput('environment', target.environment);
  core.setOutput('version', version);
  core.setOutput('count', String(items.length));
  if (!items.length) core.warning(`No ready-to-release items for app "${app.name}", so there is nothing to release`);
}

// The planned items that are still open and ready-to-release (a person may have moved one while the approval waited).
async function stillReady(github, repo, planned, core) {
  const items = [];
  const issues = {};
  for (const item of planned) {
    const { data } = await github.rest.issues.get({ ...repo, issue_number: item.number });
    const labels = data.labels.map((l) => (typeof l === 'string' ? l : l.name));
    if (data.state !== 'open' || !labels.includes(`stage:${STAGE_READY}`)) {
      core.warning(`#${item.number} is no longer an open ${STAGE_READY} item; it is not part of the release`);
      continue;
    }
    items.push(item);
    issues[item.number] = { labels, body: data.body || '', authorType: data.user ? data.user.type : '' };
  }
  return { items, issues };
}

// After the approval, before anything is tagged: fails when no planned item is ready any more, else keeps only the ready ones in plan.json.
async function recheck({ github, context, core, env = process.env }) {
  const file = path.join(env.PLAN_DIR, 'plan.json');
  const plan = readJson(file);
  const { items } = await stillReady(github, context.repo, plan.items, core);
  if (!items.length) throw new Error(`None of the planned items is ${STAGE_READY} any more, so nothing was released`);
  fs.writeFileSync(file, JSON.stringify({ ...plan, items }, null, 2));
  core.setOutput('count', String(items.length));
}

// env: PLAN_DIR, CLIENT_IDENTITY ('true' when FACTORY_IDENTITY is client-app or client-token). Token: contents write (tag) or actions write (dispatch) on the release repo.
async function perform({ github, context, core, env = process.env }) {
  const plan = readJson(path.join(env.PLAN_DIR, 'plan.json'));
  const { target, version, app } = plan;
  const factoryRepo = `${context.repo.owner}/${context.repo.repo}`;
  if (target.repo !== factoryRepo && env.CLIENT_IDENTITY !== 'true') {
    throw new Error(`No client identity. Releasing ${target.repo} needs one: set the FACTORY_IDENTITY variable to client-app or client-token.`);
  }
  const repo = ownerRepo(target.repo);
  const ref = target.ref || (await github.rest.repos.get(repo)).data.default_branch;
  if (target.method === 'tag') {
    const head = await github.rest.git.getRef({ ...repo, ref: `heads/${ref}` });
    await github.rest.git.createRef({ ...repo, ref: `refs/tags/${version}`, sha: head.data.object.sha });
    core.setOutput('sha', head.data.object.sha);
    core.info(`Tagged ${target.repo}@${ref} (${head.data.object.sha.slice(0, 7)}) as ${version}`);
    return;
  }
  const notesUrl = `${context.serverUrl}/${factoryRepo}/blob/${DATA_BRANCH}/${recordPath(app, version)}`;
  await github.rest.actions.createWorkflowDispatch({ ...repo, workflow_id: target.workflow, ref, inputs: { version, notes_url: notesUrl } });
  core.info(`Dispatched ${target.workflow} in ${target.repo} on ${ref} with version ${version}`);
}

// env: PLAN_DIR, SHA (from perform, tag method). Token: contents, issues, actions write on the factory repo.
async function finish({ github, context, core, env = process.env, now = new Date() }) {
  const plan = readJson(path.join(env.PLAN_DIR, 'plan.json'));
  const notes = fs.readFileSync(path.join(env.PLAN_DIR, 'notes.md'), 'utf8');
  const repo = context.repo;
  const runUrl = runUrlOf(context);
  const ts = now.toISOString();

  const { items, issues } = await stillReady(github, repo, plan.items, core);

  let approvedBy = [];
  try {
    approvedBy = approvers((await github.request('GET /repos/{owner}/{repo}/actions/runs/{run_id}/approvals', { ...repo, run_id: context.runId })).data);
  } catch (e) {
    core.warning(`Could not read who approved the release: ${e.message}`);
  }
  const target = { ...plan.target, ...(env.SHA ? { sha: env.SHA } : {}) };
  const record = buildRecord({ version: plan.version, app: plan.app, items, notes, approvedBy, createdAt: ts, runUrl, target });
  const lines = items.map((i) => buildActivityRecord({ ts, issue: i.number, event: 'released', stageFrom: STAGE_READY, stageTo: STAGE_DONE,
    actor: context.actor, runUrl, detail: { version: plan.version, app: plan.app } }));
  const log = activityPath(ts);
  const sha = await writeData({
    github, repo, branch: DATA_BRANCH, message: `release: ${plan.app} ${plan.version}`,
    build: async (read) => {
      let text = await read(log);
      for (const line of lines) text = appendLine(text, line);
      return [{ path: recordPath(plan.app, plan.version), content: JSON.stringify(record, null, 2) + '\n' }, { path: log, content: text }];
    },
  });
  core.info(`Recorded ${recordPath(plan.app, plan.version)} in commit ${sha}`);

  const failures = [];
  const message = `Released as ${plan.version} (${plan.app}). Release record: ${recordPath(plan.app, plan.version)} on branch ${DATA_BRANCH}.`;
  for (const item of items) {
    try {
      await applyStatus({ github, repo, issue: item.number, stage: STAGE_DONE, message, meta: { release: plan.version }, labels: '', runUrl, core, activity: false }); // release records its own line
      await github.rest.issues.update({ ...repo, issue_number: item.number, state: 'closed', state_reason: 'completed' });
    } catch (e) {
      failures.push(`#${item.number}: ${e.message}`);
    }
  }

  // What the reconciler does for an item it releases itself: scan the changed repos, rerun released pen-test PoCs.
  const base = (await github.rest.repos.get(repo)).data.default_branch;
  const dispatch = async (workflow, inputs) => {
    try {
      await github.rest.actions.createWorkflowDispatch({ ...repo, workflow_id: workflow, ref: base, inputs });
    } catch (e) {
      core.warning(`Could not dispatch ${workflow}: ${e.message}`);
    }
  };
  const repos = changedRepos(items);
  if (repos.length) await dispatch(SCAN_WORKFLOW, { repo: repos.join(',') });
  for (const item of items) {
    const rerun = rerunInputs(issues[item.number].labels, issues[item.number].body, issues[item.number].authorType);
    if (rerun) await dispatch(PENTEST_WORKFLOW, rerun);
  }
  core.setOutput('released', String(items.length - failures.length));
  if (failures.length) throw new Error(`The release ${plan.version} happened and is recorded, but ${failures.length} item(s) were not moved to released: ${failures.join('; ')}`);
}

module.exports = {
  releaseVersion, appNamed, releaseTarget, parseIssueList, itemOf, selectItems, approvers, buildRecord, recordPath, changedRepos,
  collect, recheck, perform, finish,
};
