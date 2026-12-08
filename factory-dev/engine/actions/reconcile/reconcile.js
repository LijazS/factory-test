'use strict';
// Reconciler (CONTRACTS.md section 12). Reads open factory issues, looks at their pull requests and moves
// them along. Never runs bundles and never changes code. Every status change goes through set-status's
// applyStatus, so each issue keeps one status comment.
//
// decide() is pure (unit-tested). run() is the thin I/O shell around it.

const fs = require('fs');
const path = require('path');
const { loadLabels, applyStatus, isStatusComment, isTrustedStatus, parseMeta } = require('../set-status/set_status.js');
const { PENTEST_WORKFLOW, rerunInputs } = require('./pentest-rerun.js');

// labels.json names the "reviewing" stage code-review and the "done" stage released.
const STAGE_REVIEW = 'code-review';
const STAGE_DEPLOYING = 'deploying';
const STAGE_DONE = 'released';
const STAGE_READY = 'ready-to-release';
const PR_STAGES = ['building', STAGE_REVIEW, STAGE_DEPLOYING];
const STUCK_STAGES = ['intake', 'spec-drafting', 'building', 'fixing'];
const NEEDS_HUMAN = 'stage:needs-human';
const GREEN = ['success', 'neutral', 'skipped'];
const DEFAULT_STUCK_HOURS = 24;
const SCAN_WORKFLOW = 'factory-scan.yml';
const INTAKE_WORKFLOW = 'factory-intake.yml';
const BUILD_WORKFLOW = 'factory-build.yml';
const INTAKE_MARKER = '<!-- factory:intake-started -->';
const SETTLE_MINUTES = 15; // the normal triggers get this long to act before the reconciler steps in

// ---------- pure logic ----------

// "owner/repo#12" or 12 (factory repo) -> {repo: 'owner/repo', number, ref}; null when it does not parse.
function parsePrRef(entry, factoryRepo) {
  const text = String(entry).trim();
  let m = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([1-9][0-9]*)$/.exec(text);
  if (m) return { repo: m[1], number: Number(m[2]), ref: text };
  m = /^#?([1-9][0-9]*)$/.exec(text);
  if (m) return { repo: factoryRepo, number: Number(m[1]), ref: `${factoryRepo}#${m[1]}` };
  return null;
}

function stuckHours(config) {
  const n = config && config.schedules && config.schedules.stuck_hours;
  return typeof n === 'number' && n > 0 ? n : DEFAULT_STUCK_HOURS;
}

function policyMode(config) {
  return (config && config.policies && config.policies.mode) || 'shadow';
}

// A draft set is the item's open PRs with at least one still draft (outside shadow mode the factory only opens drafts
// for multi-repo items, so a lone draft is a multi-repo item where one leg had nothing to build). Shadow never marks ready.
function isDraftSet(prs, mode) {
  return mode !== 'shadow' && prs.length > 0 && prs.every((p) => p.state === 'open') && prs.some((p) => p.draft);
}

// runs: check runs of one PR head. Green means at least one run, all completed with success/neutral/skipped.
function isGreen(runs) {
  return Array.isArray(runs) && runs.length > 0 && runs.every((r) => r.status === 'completed' && GREEN.includes(r.conclusion));
}

// Parsed JSON, or null when the text is not JSON.
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

// Does the staging version text show every merged sha (first 7 chars)? Text, or JSON field version/sha/commit.
function versionMatches(body, shas) {
  if (!shas.length) return false;
  let hay = String(body);
  const json = parseJson(hay);
  if (json && typeof json === 'object') {
    hay = ['version', 'sha', 'commit'].map((k) => (typeof json[k] === 'string' || typeof json[k] === 'number' ? String(json[k]) : '')).join('\n');
  }
  hay = hay.toLowerCase();
  return shas.every((s) => hay.includes(String(s).slice(0, 7).toLowerCase()));
}

function appFor(issue, config) {
  const apps = (config && config.apps) || [];
  const named = issue.app || (issue.meta && issue.meta.app);
  return apps.find((a) => a.name === named) || (apps.length === 1 ? apps[0] : null);
}

// Gate 3 (CONTRACTS.md section 28): an app with a release config waits for a person at ready-to-release; the
// engine-release workflow moves the item to released. Without the config the item is released here.
function doneStage(app) {
  return app && app.release ? STAGE_READY : STAGE_DONE;
}

function needsVersion(issue, config) {
  const app = appFor(issue, config);
  return Boolean(issue.stage === STAGE_DEPLOYING && app && app.version_url && issue.meta && issue.meta.merged_shas);
}

function needsHuman(issue, reason) {
  return {
    type: 'status',
    event: 'needs_human',
    stage: issue.stage,
    labels: NEEDS_HUMAN,
    meta: { reason },
    message: `Needs a person: ${reason}.`,
    why: reason,
  };
}

// The status action for an item whose change is verified: released and closed, or ready-to-release and still open.
// text: {done, ready} messages for the two outcomes.
function finished(app, meta, text, why) {
  if (doneStage(app) === STAGE_READY) {
    return { type: 'status', event: 'ready_to_release', stage: STAGE_READY, meta, message: text.ready, why: `${why}, release approval needed` };
  }
  return { type: 'status', event: 'done', stage: STAGE_DONE, close: true, meta, message: text.done, why };
}

// issue:  {number, stage, labels, app, meta, statusUpdatedAt, versionBody}
// prs:    [{ref, repo, state: 'open'|'closed', merged, draft, nodeId, mergeSha}]
// checks: {[ref]: [{status, conclusion}]}
// Returns a list of actions: {type: 'ready', ref, nodeId, why} or {type: 'status', stage, message, meta, labels, close, event, why}.
function decide(issue, prs, checks, config, now) {
  // A person owns an issue that is needs-human or blocked.
  if (issue.labels.includes(NEEDS_HUMAN) || issue.labels.includes('stage:blocked')) return [];
  const mode = policyMode(config);

  if (PR_STAGES.includes(issue.stage) && prs.length) {
    if (prs.some((p) => p.state === 'closed' && !p.merged)) {
      return [needsHuman(issue, 'PR closed without merge')];
    }
    const allMerged = prs.every((p) => p.merged);
    const app = appFor(issue, config);
    if (allMerged && issue.stage !== STAGE_DEPLOYING) {
      const merged_shas = {};
      for (const p of prs) if (p.mergeSha) merged_shas[p.repo] = p.mergeSha;
      if (!app || !app.version_url) {
        return [finished(app, { merged_shas }, {
          done: 'All pull requests are merged. No version_url is set for this app, so the item is done.',
          ready: 'All pull requests are merged. No version_url is set for this app. Waiting for a person to approve the release (gate 3).',
        }, 'all PRs merged, no version_url')];
      }
      return [{ type: 'status', event: 'merged', stage: STAGE_DEPLOYING, meta: { merged_shas },
        message: 'All pull requests are merged. Waiting for the new version to show on staging.',
        why: 'all PRs merged' }];
    }
    if (allMerged && needsVersion(issue, config) && issue.versionBody != null) {
      const shas = Object.values(issue.meta.merged_shas);
      if (versionMatches(issue.versionBody, shas)) {
        return [finished(app, {}, {
          done: 'The merged changes are live on staging. The item is done.',
          ready: 'The merged changes are live on staging. Waiting for a person to approve the release (gate 3).',
        }, 'version_url shows every merged sha')];
      }
    }
    if (isDraftSet(prs, mode) && prs.every((p) => isGreen(checks && checks[p.ref]))) {
      const actions = prs.filter((p) => p.draft).map((p) => ({ type: 'ready', ref: p.ref, nodeId: p.nodeId, why: 'all sibling PRs are green' }));
      if (issue.stage !== STAGE_REVIEW) {
        actions.push({ type: 'status', event: 'marked_ready', stage: STAGE_REVIEW,
          message: 'All pull requests passed their checks and are ready for review.',
          why: 'all sibling PRs are green' });
      }
      return actions;
    }
  }

  if (STUCK_STAGES.includes(issue.stage)) {
    const hours = stuckHours(config);
    const updated = Date.parse(issue.statusUpdatedAt);
    const ageHours = (now.getTime() - updated) / 3600000;
    if (Number.isFinite(ageHours) && ageHours > hours) {
      const action = needsHuman(issue, `No progress for ${Math.floor(ageHours)} hours`);
      action.event = 'stuck';
      return [action];
    }
  }
  return [];
}

// Repos of an item's pull requests, each once: the repos a release changed (CONTRACTS.md section 17).
function scanRepos(prs) {
  return [...new Set(prs.map((p) => p.repo))];
}

const minutesSince = (iso, now) => (now.getTime() - Date.parse(iso)) / 60000;

// An issue a person opened that the factory never picked up (for example it was opened while FACTORY_STOP was set): no
// stage label, written through an issue form (### sections), old enough that intake would have run, and no factory status
// comment or intake marker on it yet. comments: its comments.
function needsIntake(raw, comments, env, now) {
  const labels = (raw.labels || []).map((l) => (typeof l === 'string' ? l : l.name));
  if (labels.some((n) => n.startsWith('stage:'))) return false;
  if (!raw.user || raw.user.type === 'Bot') return false;
  if (!/^### /m.test(String(raw.body || ''))) return false;
  if (!(minutesSince(raw.created_at, now) > SETTLE_MINUTES)) return false;
  return !comments.some((c) => isTrustedStatus(c, env) || String(c.body || '').includes(INTAKE_MARKER));
}

// An item waiting at spec-review whose spec pull request was merged while nothing started the build (the line was
// stopped): the merge happened more than SETTLE_MINUTES ago and no build was started from here yet.
function needsBuild(issue, specPr, now) {
  if (issue.stage !== 'spec-review' || issue.labels.includes(NEEDS_HUMAN) || issue.labels.includes('stage:blocked')) return false;
  if (!Number.isInteger(issue.meta.spec_pr) || issue.meta.build_dispatched) return false;
  return Boolean(specPr && specPr.merged && specPr.merged_at && minutesSince(specPr.merged_at, now) > SETTLE_MINUTES);
}

// FACTORY_STOP (any non-empty value) stops the line: the workflow passes it in so the script reads but never writes.
function isStopped(env) {
  return String((env && env.FACTORY_STOP) || '').trim() !== '';
}

// Paused mode and dry runs read but never write.
function readOnly(mode, dryRun) {
  return mode === 'paused' || dryRun;
}

// ---------- GitHub I/O ----------

function makeApi({ token, apiUrl, graphqlUrl, fetchImpl }) {
  async function request(method, urlPath, body) {
    const res = await fetchImpl(`${apiUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'factory-reconcile',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      const parsed = parseJson(text);
      const message = (parsed && parsed.message) || text;
      const err = new Error(`${method} ${urlPath}: ${res.status} ${message}`);
      err.status = res.status;
      throw err;
    }
    return text ? JSON.parse(text) : null;
  }

  async function getAll(urlPath) {
    const items = [];
    const sep = urlPath.includes('?') ? '&' : '?';
    for (let page = 1; ; page++) {
      const batch = await request('GET', `${urlPath}${sep}per_page=100&page=${page}`);
      items.push(...batch);
      if (batch.length < 100) return items;
    }
  }

  async function graphql(query, variables) {
    const res = await fetchImpl(graphqlUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'factory-reconcile' },
      body: JSON.stringify({ query, variables }),
    });
    const json = await res.json();
    if (!res.ok || json.errors) {
      throw new Error(`GraphQL: ${res.status} ${(json.errors || []).map((e) => e.message).join('; ') || json.message || ''}`);
    }
    return json.data;
  }

  // The few octokit calls set-status needs, so applyStatus can run without github-script.
  const slug = (p) => `/repos/${p.owner}/${p.repo}`;
  const listComments = () => { throw new Error('use paginate'); };
  listComments.paginate = (p) => getAll(`${slug(p)}/issues/${p.issue_number}/comments`);
  const github = {
    rest: {
      issues: {
        get: async (p) => ({ data: await request('GET', `${slug(p)}/issues/${p.issue_number}`) }),
        getLabel: (p) => request('GET', `${slug(p)}/labels/${encodeURIComponent(p.name)}`),
        createLabel: (p) => request('POST', `${slug(p)}/labels`, { name: p.name, color: p.color, description: p.description }),
        addLabels: (p) => request('POST', `${slug(p)}/issues/${p.issue_number}/labels`, { labels: p.labels }),
        removeLabel: (p) => request('DELETE', `${slug(p)}/issues/${p.issue_number}/labels/${encodeURIComponent(p.name)}`),
        listComments,
        createComment: (p) => request('POST', `${slug(p)}/issues/${p.issue_number}/comments`, { body: p.body }),
        updateComment: (p) => request('PATCH', `${slug(p)}/issues/comments/${p.comment_id}`, { body: p.body }),
      },
    },
    paginate: (fn, p) => fn.paginate(p),
  };
  // The few Git data calls record-activity needs (set-status records an activity line on every stage change).
  github.rest.git = {
    getRef: async (p) => ({ data: await request('GET', `${slug(p)}/git/ref/${p.ref}`) }),
    getCommit: async (p) => ({ data: await request('GET', `${slug(p)}/git/commits/${p.commit_sha}`) }),
    createBlob: async (p) => ({ data: await request('POST', `${slug(p)}/git/blobs`, { content: p.content, encoding: p.encoding }) }),
    createTree: async (p) => ({ data: await request('POST', `${slug(p)}/git/trees`, { base_tree: p.base_tree, tree: p.tree }) }),
    createCommit: async (p) => ({ data: await request('POST', `${slug(p)}/git/commits`, { message: p.message, tree: p.tree, parents: p.parents }) }),
    updateRef: async (p) => ({ data: await request('PATCH', `${slug(p)}/git/refs/${p.ref}`, { sha: p.sha, force: p.force }) }),
    createRef: async (p) => ({ data: await request('POST', `${slug(p)}/git/refs`, { ref: p.ref, sha: p.sha }) }),
  };
  github.rest.repos = {
    getContent: async (p) => ({ data: await request('GET', `${slug(p)}/contents/${p.path}?ref=${encodeURIComponent(p.ref)}`) }),
  };
  return { request, getAll, graphql, github };
}

async function fetchVersion(fetchImpl, url) {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
    return res.ok ? await res.text() : null;
  } catch (e) {
    return null;
  }
}

async function loadPrs(api, refs) {
  const prs = [];
  for (const r of refs) {
    const pr = await api.request('GET', `/repos/${r.repo}/pulls/${r.number}`);
    prs.push({
      ref: r.ref,
      repo: r.repo,
      number: r.number,
      state: pr.state,
      merged: Boolean(pr.merged),
      draft: Boolean(pr.draft),
      nodeId: pr.node_id,
      mergeSha: pr.merge_commit_sha || null,
      headSha: pr.head && pr.head.sha,
    });
  }
  return prs;
}

async function loadChecks(api, prs) {
  const checks = {};
  for (const p of prs) {
    const res = await api.request('GET', `/repos/${p.repo}/commits/${p.headSha}/check-runs?per_page=100`);
    checks[p.ref] = res.check_runs || [];
  }
  return checks;
}

// A released item changed code, so scan those repos now. A failed dispatch is logged and never blocks the item.
async function dispatchScan(api, factoryRepo, ref, repos, log) {
  if (!repos.length) return;
  try {
    await api.request('POST', `/repos/${factoryRepo}/actions/workflows/${SCAN_WORKFLOW}/dispatches`, { ref, inputs: { repo: repos.join(',') } });
    log(`Dispatched ${SCAN_WORKFLOW} for ${repos.join(', ')}`);
  } catch (e) {
    log(`::warning::Could not dispatch ${SCAN_WORKFLOW}: ${e.message}`);
  }
}

// A released pen-test item: run the PoC again against staging (CONTRACTS.md section 26). Authorization is checked by the
// workflow. A failed dispatch is logged and never blocks the item.
async function dispatchRerun(api, factoryRepo, ref, inputs, log) {
  try {
    await api.request('POST', `/repos/${factoryRepo}/actions/workflows/${PENTEST_WORKFLOW}/dispatches`, { ref, inputs });
    log(`Dispatched ${PENTEST_WORKFLOW} to re-run the PoC ${inputs.finding}`);
  } catch (e) {
    log(`::warning::Could not dispatch ${PENTEST_WORKFLOW}: ${e.message}`);
  }
}

const READY_MUTATION = 'mutation($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { number } } }';

async function run({ env, fetchImpl = fetch, now = new Date(), log = console.log }) {
  const config = JSON.parse(env.CONFIG_JSON || '{}');
  const stopped = isStopped(env);
  const mode = stopped ? 'paused' : policyMode(config); // the stopped line reads like paused mode (CONTRACTS.md section 36)
  const dryRun = /^true$/i.test(env.DRY_RUN || '');
  const noWrites = readOnly(mode, dryRun);
  const factoryRepo = env.GITHUB_REPOSITORY;
  const [owner, repoName] = factoryRepo.split('/');
  const apiUrl = env.GITHUB_API_URL || 'https://api.github.com';
  const api = makeApi({ token: env.GH_TOKEN, apiUrl, graphqlUrl: env.GITHUB_GRAPHQL_URL || `${apiUrl}/graphql`, fetchImpl });
  const runUrl = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${factoryRepo}/actions/runs/${env.GITHUB_RUN_ID || 0}`;
  const core = { info: log, warning: (m) => log(`::warning::${m}`), setFailed: (m) => { throw new Error(m); } };
  // Activity lines are written with their own token when one is given (contents write on the factory repo only);
  // the main token also reads the app repos. Without ACTIVITY=true set-status gets no Git data calls and records nothing.
  const activityApi = env.ACTIVITY_TOKEN ? makeApi({ token: env.ACTIVITY_TOKEN, apiUrl, graphqlUrl: env.GITHUB_GRAPHQL_URL || `${apiUrl}/graphql`, fetchImpl }) : api;
  const github = env.ACTIVITY === 'true'
    ? { ...api.github, rest: { issues: api.github.rest.issues, git: activityApi.github.rest.git, repos: activityApi.github.rest.repos } }
    : { ...api.github, rest: { issues: api.github.rest.issues } };
  const activity = [];

  // Hook point for the record-activity action: a no-op unless the activity input is 'true'.
  function recordActivity(entry) {
    if (env.ACTIVITY !== 'true') return;
    activity.push({ ts: now.toISOString(), actor: 'reconcile', run_url: runUrl, ...entry });
  }

  if (noWrites) log(stopped ? 'FACTORY_STOP is set: reading only, nothing will be changed.' : mode === 'paused' ? 'Mode is paused: reading only, nothing will be changed.' : 'Dry run: nothing will be changed.');

  const stageNames = Object.keys(loadLabels().stage.values);
  const issues = (await api.getAll(`/repos/${factoryRepo}/issues?state=open`)).filter((i) => !i.pull_request);
  let changes = 0;
  let failures = 0;

  const repoRef = { owner, repo: repoName };
  const defaultRef = env.GITHUB_REF_NAME || 'main';
  for (const raw of issues) {
    const labels = raw.labels.map((l) => (typeof l === 'string' ? l : l.name));
    const stage = labels.filter((n) => n.startsWith('stage:')).map((n) => n.slice(6)).find((n) => stageNames.includes(n));
    // Not picked up yet: an issue form opened while the line was stopped. Start intake once.
    if (!stage && !noWrites && !labels.some((n) => n.startsWith('stage:')) && /^### /m.test(String(raw.body || ''))) {
      try {
        const comments = await api.getAll(`/repos/${factoryRepo}/issues/${raw.number}/comments`);
        if (needsIntake(raw, comments, env, now)) {
          log(`#${raw.number}: starting ${env.INTAKE_WORKFLOW || INTAKE_WORKFLOW} (no stage label, never picked up)`);
          await api.request('POST', `/repos/${factoryRepo}/actions/workflows/${env.INTAKE_WORKFLOW || INTAKE_WORKFLOW}/dispatches`, { ref: defaultRef, inputs: { issue_number: String(raw.number) } });
          await api.request('POST', `/repos/${factoryRepo}/issues/${raw.number}/comments`, { body: `${INTAKE_MARKER}\nIntake was started by the reconciler: this issue was not picked up when it was opened.` });
          changes++;
        }
      } catch (e) {
        failures++;
        log(`::error::#${raw.number}: ${e.message}`);
      }
      continue;
    }
    // Spec merged while the line was stopped: start the build once.
    if (stage === 'spec-review' && !noWrites) {
      try {
        const comments = await api.getAll(`/repos/${factoryRepo}/issues/${raw.number}/comments`);
        const status = comments.find((c) => isTrustedStatus(c, env));
        const meta = status ? parseMeta(status.body) : {};
        const specPr = Number.isInteger(meta.spec_pr) ? await api.request('GET', `/repos/${factoryRepo}/pulls/${meta.spec_pr}`) : null;
        if (needsBuild({ stage, labels, meta }, specPr, now)) {
          log(`#${raw.number}: starting ${env.BUILD_WORKFLOW || BUILD_WORKFLOW} (spec pull request #${meta.spec_pr} is merged)`);
          await api.request('POST', `/repos/${factoryRepo}/actions/workflows/${env.BUILD_WORKFLOW || BUILD_WORKFLOW}/dispatches`, { ref: defaultRef, inputs: { issue_number: String(raw.number), mode: 'build' } });
          await applyStatus({ github, repo: repoRef, issue: raw.number, stage, message: 'The spec pull request is merged. The reconciler started the build.', meta: { build_dispatched: true }, labels: '', runUrl, core });
          recordActivity({ issue: raw.number, event: 'build_dispatched', stage_from: stage, stage_to: stage, detail: `spec PR #${meta.spec_pr} merged` });
          changes++;
        }
      } catch (e) {
        failures++;
        log(`::error::#${raw.number}: ${e.message}`);
      }
      continue;
    }
    if (!stage || !(PR_STAGES.includes(stage) || STUCK_STAGES.includes(stage))) continue;
    try {
      const comments = await api.getAll(`/repos/${factoryRepo}/issues/${raw.number}/comments`);
      const status = comments.find((c) => isTrustedStatus(c, env));
      const meta = status ? parseMeta(status.body) : {};
      const appLabel = labels.find((n) => n.startsWith('app:'));
      const issue = {
        number: raw.number,
        stage,
        labels,
        app: appLabel ? appLabel.slice(4) : null,
        meta,
        statusUpdatedAt: status ? status.updated_at : raw.updated_at,
        versionBody: null,
      };
      const refs = (Array.isArray(meta.prs) ? meta.prs : []).map((e) => parsePrRef(e, factoryRepo)).filter(Boolean);
      const prs = PR_STAGES.includes(stage) ? await loadPrs(api, refs) : [];
      const checks = isDraftSet(prs, mode) ? await loadChecks(api, prs) : {};
      if (needsVersion(issue, config)) issue.versionBody = await fetchVersion(fetchImpl, appFor(issue, config).version_url);

      for (const a of decide(issue, prs, checks, config, now)) {
        const what = a.type === 'ready' ? `mark ${a.ref} ready for review` : `${stage} -> ${a.stage}${a.close ? ' and close' : ''}`;
        log(`#${issue.number}: ${noWrites ? 'would ' : ''}${what} (${a.why})`);
        if (noWrites) continue;
        if (a.type === 'ready') {
          await api.graphql(READY_MUTATION, { id: a.nodeId });
        } else {
          await applyStatus({ github, repo: { owner, repo: repoName }, issue: issue.number, stage: a.stage,
            message: a.message, meta: a.meta, labels: a.labels, runUrl, core });
          if (a.close) await api.request('PATCH', `/repos/${factoryRepo}/issues/${issue.number}`, { state: 'closed', state_reason: 'completed' });
          recordActivity({ issue: issue.number, event: a.event, stage_from: stage, stage_to: a.stage, detail: a.why });
          if (a.stage === STAGE_DONE) {
            const ref = env.GITHUB_REF_NAME || 'main';
            await dispatchScan(api, factoryRepo, ref, scanRepos(prs), log);
            const rerun = rerunInputs(labels, raw.body, raw.user && raw.user.type);
            if (rerun) await dispatchRerun(api, factoryRepo, ref, rerun, log);
            else if (labels.includes('type:pentest')) log(`::warning::#${issue.number}: no fingerprint in the issue meta, so the PoC is not re-run`);
          }
        }
        changes++;
      }
    } catch (e) {
      failures++;
      log(`::error::#${raw.number}: ${e.message}`);
    }
  }
  log(`Checked ${issues.length} open issues, ${changes} change(s)${noWrites ? ' (not applied)' : ''}${failures ? `, ${failures} failed` : ''}.`);
  return { changes, failures, activity };
}

async function main() {
  const { activity, failures } = await run({ env: process.env });
  if (process.env.GITHUB_OUTPUT && process.env.ACTIVITY === 'true') {
    const file = path.join(process.env.RUNNER_TEMP || '.', 'reconcile-activity.jsonl');
    fs.writeFileSync(file, activity.map((a) => JSON.stringify(a)).join('\n') + (activity.length ? '\n' : ''));
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `activity_file=${file}\n`);
  }
  if (failures) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((e) => {
    console.log(`::error::${e.message}`);
    process.exitCode = 1;
  });
}

module.exports = { parsePrRef, stuckHours, isDraftSet, isGreen, versionMatches, decide, scanRepos, readOnly, isStopped, needsIntake, needsBuild, makeApi, run };
