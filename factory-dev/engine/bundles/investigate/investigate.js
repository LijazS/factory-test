'use strict';
// Helpers of engine-investigate.yml (CONTRACTS.md section 29): collect the facts the agent compares with the incident,
// list the runbooks it may name, and turn its result into the issue comment. The agent itself never touches GitHub.

const { listRunbooks, DEFAULT_ENVIRONMENT } = require('../../actions/runbook/runbook.js');

const MAX_RELEASES = 5;
const MAX_PRS = 10;
const MAX_RUNS = 10;
const DATA_BRANCH = 'factory-data';
const MARKER = '<!-- factory:investigate -->';

// The input list for the bundle: [{name, description, environment}] from ops.runbooks.
function runbookList(config) {
  return listRunbooks(config).filter((r) => typeof r.name === 'string').map((r) => ({
    name: r.name,
    description: String(r.description || ''),
    environment: typeof r.environment === 'string' && r.environment ? r.environment : DEFAULT_ENVIRONMENT,
  }));
}

// The apps to look at: the one named by an app:<name> label, else the only app, else every app.
function appsFor(config, labels) {
  const apps = (config && config.apps) || [];
  const label = labels.find((n) => n.startsWith('app:'));
  const named = label ? apps.filter((a) => a.name === label.slice(4)) : [];
  return named.length ? named : apps;
}

const reposOf = (apps) => [...new Set(apps.flatMap((a) => (a.repos || []).map((r) => r.name)))];

const shapeRelease = (r) => ({ version: r.version, app: r.app, created_at: r.created_at, items: r.items, prs: r.prs, approved_by: r.approved_by });

const shapePr = (repo, pr) => ({ repo, number: pr.number, title: pr.title, merged_at: pr.merged_at, url: pr.html_url });

const shapeRun = (repo, run) => ({ repo, name: run.name, branch: run.head_branch, created_at: run.created_at, url: run.html_url });

const byNewest = (field) => (a, b) => String(b[field] || '').localeCompare(String(a[field] || ''));

async function recentReleases(github, repo, appName, core) {
  try {
    const dir = await github.rest.repos.getContent({ ...repo, path: `releases/${appName}`, ref: DATA_BRANCH });
    const names = (Array.isArray(dir.data) ? dir.data : []).map((f) => f.name).filter((n) => n.endsWith('.json')).sort().reverse().slice(0, MAX_RELEASES);
    const out = [];
    for (const name of names) {
      const file = await github.rest.repos.getContent({ ...repo, path: `releases/${appName}/${name}`, ref: DATA_BRANCH });
      out.push(shapeRelease(JSON.parse(Buffer.from(file.data.content, 'base64').toString('utf8'))));
    }
    return out;
  } catch (e) {
    if (e.status !== 404) core.warning(`Could not read the releases of ${appName}: ${e.message}`);
    return [];
  }
}

// Reads what happened lately in the app's repos. A repo the token cannot read is skipped with a warning.
async function collectFacts({ github, context, core, config, labels }) {
  const apps = appsFor(config, labels);
  const releases = [];
  for (const app of apps) releases.push(...(await recentReleases(github, context.repo, app.name, core)));
  const mergedPrs = [];
  const failedRuns = [];
  for (const full of reposOf(apps)) {
    const [owner, repo] = full.split('/');
    try {
      const pulls = await github.rest.pulls.list({ owner, repo, state: 'closed', sort: 'updated', direction: 'desc', per_page: 30 });
      for (const pr of pulls.data) if (pr.merged_at && pr.head && String(pr.head.ref).startsWith('factory/')) mergedPrs.push(shapePr(full, pr));
      const runs = await github.rest.actions.listWorkflowRunsForRepo({ owner, repo, status: 'failure', per_page: MAX_RUNS });
      for (const run of runs.data.workflow_runs) failedRuns.push(shapeRun(full, run));
    } catch (e) {
      core.warning(`Could not read ${full}: ${e.message}`);
    }
  }
  return {
    releases: releases.sort(byNewest('created_at')).slice(0, MAX_RELEASES),
    merged_prs: mergedPrs.sort(byNewest('merged_at')).slice(0, MAX_PRS),
    failed_runs: failedRuns.sort(byNewest('created_at')).slice(0, MAX_RUNS),
  };
}

// No @mentions from model text: a zero width space stops the notification.
const quiet = (text) => String(text || '').replace(/@(?=[A-Za-z0-9_-])/g, '@​');

// The issue comment. result: the parsed result.json. Only runbooks that exist in config are listed.
function renderComment(result, config, runUrl) {
  const lines = [MARKER, '## Investigation', ''];
  if (!result || result.status !== 'success') {
    lines.push(`The investigation could not finish. ${quiet((result && result.summary) || 'No result was produced.')}`);
    for (const q of (result && result.questions) || []) lines.push(`- ${quiet(q)}`);
  } else {
    const out = result.outputs;
    lines.push(quiet(out.analysis.trim()), '', '### Evidence', '');
    for (const e of out.evidence) lines.push(`- **${quiet(e.source).replace(/\s+/g, ' ')}**: ${quiet(e.detail).replace(/\s+/g, ' ')}`);
    const known = new Map(runbookList(config).map((r) => [r.name, r]));
    const suggested = out.runbooks.filter((n) => known.has(n));
    lines.push('', '### Suggested runbooks', '');
    if (!suggested.length) lines.push('None fits.');
    for (const n of suggested) {
      const r = known.get(n);
      lines.push(`- \`${n}\`${r.description ? `: ${r.description}` : ''} (approval in environment \`${r.environment}\`)`);
    }
    if (suggested.length) {
      lines.push('', 'Nothing was run. To run one, start the `factory-ops` workflow (dashboard: Deployments, Runbooks) with the runbook name and a reason; it waits for approval.');
    }
  }
  if (runUrl) lines.push('', `[Run](${runUrl})`);
  return lines.join('\n') + '\n';
}

module.exports = { MARKER, runbookList, appsFor, reposOf, collectFacts, renderComment, quiet };
