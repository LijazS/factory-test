'use strict';
// findings-sync (CONTRACTS.md section 17): merges one repo's scan into factory-data/findings/index.json and
// opens, updates and closes `type:vuln` issues. planSync() is pure (unit-tested); run() is the I/O shell.
// Called from engine-scan.yml through actions/github-script.

const fs = require('fs');
const { writeData } = require('../../actions/record-activity/record_activity.js');
const { applyStatus, trustedBodyMeta } = require('../../actions/set-status/set_status.js');

const BRANCH = 'factory-data';
const INDEX_PATH = 'findings/index.json';
const SEVERITIES = ['low', 'medium', 'high', 'critical'];
const META_PREFIX = '<!-- factory:meta ';
const META_SUFFIX = ' -->';

const rank = (s) => SEVERITIES.indexOf(s);

// bundles.<name>.file_min_severity (default high for vuln-scan). The underscore spelling is accepted too.
function minSeverity(config, name = 'vuln-scan', fallback = 'high') {
  const bundles = (config && config.bundles) || {};
  const value = String((bundles[name] || bundles[name.replace(/-/g, '_')] || {}).file_min_severity || fallback).toLowerCase();
  return rank(value) >= 0 ? value : fallback;
}

const groupOf = (f) => f.group || (f.package ? `${f.repo}|${f.package}` : f.fingerprint);

// ---------- pure planning ----------

// index: {version, updated_at, findings}. scan: {repo, tools_ok, findings, checked?}.
// `checked` (optional list of fingerprints): only these may be marked fixed (a pen-test rerun checks one finding).
// Returns {index, actions, stats}. Actions: {type: 'open'|'update'|'close', group, fingerprints, issue?}.
function planSync({ index, scan, now, minSev }) {
  const prev = (index && index.findings) || {};
  const next = { ...prev };
  const seen = new Set();
  const changed = new Set(); // groups with a new, reappeared or fixed member in this run
  const stats = { new: 0, known: 0, fixed: 0 };

  for (const f of scan.findings) {
    seen.add(f.fingerprint);
    const old = prev[f.fingerprint];
    if (old && old.status === 'open') {
      next[f.fingerprint] = { ...old, ...f, group: groupOf(f), first_seen: old.first_seen || f.first_seen, last_seen: now, status: 'open', issue: old.issue || null };
      stats.known++;
    } else {
      // New, or it came back after being fixed: its old issue (if any) is closed.
      next[f.fingerprint] = { ...f, group: groupOf(f), first_seen: old ? old.first_seen : now, last_seen: now, status: 'open', issue: null };
      changed.add(groupOf(f));
      stats.new++;
    }
  }

  // Fixed: indexed for this repo, not reported now, and its tool ran fine in this scan.
  const toolsOk = new Set(scan.tools_ok || []);
  const checked = scan.checked ? new Set(scan.checked) : null;
  for (const [fp, rec] of Object.entries(prev)) {
    if (rec.repo === scan.repo && rec.status === 'open' && !seen.has(fp) && toolsOk.has(rec.tool) && (!checked || checked.has(fp))) {
      next[fp] = { ...rec, status: 'fixed', fixed_at: now };
      changed.add(groupOf(rec));
      stats.fixed++;
    }
  }

  // One issue per group: members without an issue join the issue of an open sibling.
  const groups = new Map();
  for (const rec of Object.values(next)) {
    if (rec.repo !== scan.repo) continue;
    const g = groupOf(rec);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(rec);
  }
  const actions = [];
  for (const [group, members] of groups) {
    const open = members.filter((m) => m.status === 'open');
    if (open.length) {
      const issue = open.map((m) => m.issue).find(Boolean) || null;
      for (const m of open) if (m.issue !== issue) next[m.fingerprint] = { ...m, issue };
      const worst = open.reduce((a, m) => (rank(m.severity) > rank(a) ? m.severity : a), 'low');
      const fingerprints = open.map((m) => m.fingerprint);
      if (!issue && rank(worst) >= rank(minSev)) actions.push({ type: 'open', group, fingerprints });
      else if (issue && changed.has(group)) actions.push({ type: 'update', group, fingerprints, issue });
    } else {
      const fixedNow = members.filter((m) => m.status === 'fixed' && m.fixed_at === now && m.issue);
      if (fixedNow.length) {
        const tools = [...new Set(fixedNow.map((m) => m.tool))].sort();
        actions.push({ type: 'close', group, fingerprints: fixedNow.map((m) => m.fingerprint), issue: fixedNow[0].issue, tools });
      }
    }
  }
  return { index: { version: 1, updated_at: now, findings: next }, actions, stats };
}

// Re-applies this repo's records onto the index as it is now (after a ref conflict, other repos may have written).
function mergeIndex(fresh, ours, repo, now) {
  const all = {};
  for (const [fp, rec] of Object.entries((fresh && fresh.findings) || {})) if (rec.repo !== repo) all[fp] = rec;
  for (const [fp, rec] of Object.entries(ours.findings)) if (rec.repo === repo) all[fp] = rec;
  const findings = {};
  for (const fp of Object.keys(all).sort()) findings[fp] = all[fp];
  return { version: 1, updated_at: now, findings };
}

function setIssue(index, fingerprints, issue) {
  for (const fp of fingerprints) index.findings[fp] = { ...index.findings[fp], issue };
}

// ---------- issue text ----------

function issueTitle(members, repo) {
  const first = members[0];
  const text = members.length > 1 && first.package ? `${first.package}: ${members.length} vulnerabilities` : first.title;
  return `[vuln] ${text} in ${repo}`.slice(0, 250);
}

const cell = (v) => String(v === undefined || v === null || v === '' ? '-' : v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').slice(0, 200);

function renderMeta(meta) {
  // "-->" inside the JSON would end the HTML comment early.
  return `${META_PREFIX}${JSON.stringify(meta).replace(/-->/g, '--\\u003e')}${META_SUFFIX}`;
}

function renderBody({ members, repo, runUrl }) {
  const sorted = [...members].sort((a, b) => rank(b.severity) - rank(a.severity));
  const rows = sorted.map((m) => {
    const where = m.package ? `${m.package}@${m.installed_version || '?'}` : `${m.path || '-'}${m.line ? `:${m.line}` : ''}`;
    return `| ${m.severity} | ${cell(m.tool)} | ${cell(m.rule_id)} | ${cell(where)} | ${cell(m.fixed_version)} | ${cell(m.title)} |`;
  });
  const lines = [
    `The vulnerability scan found ${sorted.length === 1 ? 'a problem' : `${sorted.length} problems`} in \`${repo}\`.`,
    '',
    '| Severity | Tool | Rule | Where | Fixed in | Finding |',
    '|---|---|---|---|---|---|',
    ...rows,
    '',
  ];
  if (sorted.some((m) => m.tool === 'gitleaks')) {
    lines.push('A secret was detected. Its value is not stored here. Rotate the credential, then remove it from the code.', '');
  }
  if (runUrl) lines.push(`Found in [this scan run](${runUrl}).`, '');
  lines.push(renderMeta({ fingerprint: sorted[0].fingerprint, fingerprints: sorted.map((m) => m.fingerprint), repo }));
  return lines.join('\n');
}

// ---------- I/O ----------

async function readIndex(github, repo, indexPath = INDEX_PATH) {
  try {
    const res = await github.rest.repos.getContent({ ...repo, path: indexPath, ref: BRANCH });
    const parsed = JSON.parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
    return parsed && typeof parsed === 'object' && parsed.findings ? parsed : { version: 1, findings: {} };
  } catch (e) {
    if (e.status === 404) return { version: 1, findings: {} };
    throw e;
  }
}

// Open and closed issues with this label (type:vuln by default) and our hidden meta: [{number, state, repo, fingerprints}].
async function listVulnIssues(github, repo, label = 'type:vuln') {
  const issues = await github.paginate(github.rest.issues.listForRepo, { ...repo, labels: label, state: 'all', per_page: 100 });
  return issues.filter((i) => !i.pull_request).map((i) => {
    const meta = trustedBodyMeta(i); // an issue not opened by a Bot has no trusted meta, so it never matches a finding
    return { number: i.number, state: i.state, repo: meta.repo, fingerprints: Array.isArray(meta.fingerprints) ? meta.fingerprints : [] };
  });
}

function appLabel(config, repoName) {
  const app = ((config && config.apps) || []).find((a) => (a.repos || []).some((r) => r.name === repoName));
  return app ? [`app:${app.name}`] : [];
}

// The settings of the default kind. The pen-test sync (bundles/pentest/sync.js) passes its own `kind` to reuse the rest.
const VULN_KIND = {
  label: 'type:vuln',
  indexPath: INDEX_PATH,
  minSev: (config) => minSeverity(config),
  title: issueTitle,
  body: renderBody,
  closeText: (tools) => `No longer reported by ${tools.join(', ')}.`,
  files: () => [], // extra files written to factory-data in the same commit
};

// extraLabels: added to every issue this run opens (the sensors pass ['source:sensor']).
// kind: overrides of VULN_KIND (label, indexPath, minSev(config), title(members, repo), body({members, repo, runUrl}),
// closeText(tools), files()).
async function run({ github, repo, config, scan, runUrl, now = new Date().toISOString(), core, extraLabels = [], kind = {}, deps = {} }) {
  const k = { ...VULN_KIND, ...kind };
  const write = deps.writeData || writeData;
  const status = deps.applyStatus || applyStatus;
  const mode = (config && config.policies && config.policies.mode) || 'shadow';
  const old = await readIndex(github, repo, k.indexPath);
  const plan = planSync({ index: old, scan, now, minSev: k.minSev(config) });
  const { stats } = plan;
  core.info(`${scan.repo}: ${stats.new} new, ${stats.known} known, ${stats.fixed} fixed finding(s); ${plan.actions.length} issue action(s).`);

  if (mode === 'paused') {
    core.info('Mode is paused: nothing is written. Planned issue actions:');
    for (const a of plan.actions) core.info(`  would ${a.type}${a.issue ? ` #${a.issue}` : ''} for ${a.group} (${a.fingerprints.length} finding(s))`);
    return { opened: 0, updated: 0, closed: 0, failures: 0, created: [], plan };
  }

  // created: numbers of the issues this run opened (callers such as the sensors start intake for them).
  const result = { opened: 0, updated: 0, closed: 0, failures: 0, created: [], plan };
  let existing = null;
  for (const a of plan.actions) {
    const members = a.fingerprints.map((fp) => plan.index.findings[fp]);
    try {
      if (a.type === 'open') {
        existing = existing || (await listVulnIssues(github, repo, k.label));
        const dup = existing.find((e) => e.state === 'open' && e.repo === scan.repo && e.fingerprints.some((fp) => a.fingerprints.includes(fp)));
        let number = dup && dup.number;
        if (!number) {
          const created = await github.rest.issues.create({
            ...repo,
            title: k.title(members, scan.repo),
            body: k.body({ members, repo: scan.repo, runUrl }),
            labels: [k.label, ...extraLabels, ...appLabel(config, scan.repo)],
          });
          number = created.data.number;
          result.opened++;
          result.created.push(number);
        }
        setIssue(plan.index, a.fingerprints, number);
      } else if (a.type === 'update') {
        const issue = (await github.rest.issues.get({ ...repo, issue_number: a.issue })).data;
        if (issue.state === 'open') {
          await github.rest.issues.update({ ...repo, issue_number: a.issue, body: k.body({ members, repo: scan.repo, runUrl }) });
          result.updated++;
        }
      } else if (a.type === 'close') {
        const issue = (await github.rest.issues.get({ ...repo, issue_number: a.issue })).data;
        if (issue.state === 'open') {
          const text = k.closeText(a.tools);
          await github.rest.issues.createComment({ ...repo, issue_number: a.issue, body: text });
          await status({ github, repo, issue: a.issue, stage: 'released', message: text, meta: {}, labels: '', runUrl, core });
          await github.rest.issues.update({ ...repo, issue_number: a.issue, state: 'closed', state_reason: 'completed' });
          result.closed++;
        }
      }
    } catch (e) {
      result.failures++;
      core.warning(`${a.type} ${a.group}: ${e.message}`);
    }
  }

  const hasRecords = (idx) => Object.values((idx && idx.findings) || {}).some((r) => r.repo === scan.repo);
  if (!hasRecords(old) && !hasRecords(plan.index)) {
    core.info('Nothing known for this repo and nothing found: the index is left alone.');
    return result;
  }
  await write({
    github,
    repo,
    branch: BRANCH,
    message: `findings: ${scan.repo} (${stats.new} new, ${stats.fixed} fixed)`,
    build: async (read) => {
      const text = await read(k.indexPath);
      const fresh = text ? JSON.parse(text) : { version: 1, findings: {} };
      return [{ path: k.indexPath, content: JSON.stringify(mergeIndex(fresh, plan.index, scan.repo, now), null, 2) + '\n' }, ...k.files()];
    },
  });
  core.info(`Issues: ${result.opened} opened, ${result.updated} updated, ${result.closed} closed${result.failures ? `, ${result.failures} failed` : ''}. Index written.`);
  return result;
}

// Issues opened by a bot do not trigger intake, so whoever opens issues here starts it: a workflow_dispatch of the
// caller's intake workflow for each number. Returns how many dispatches failed.
async function dispatchIntake({ github, repo, workflow, numbers, core }) {
  let failures = 0;
  if (!numbers.length) return failures;
  const { data } = await github.rest.repos.get({ ...repo });
  for (const n of numbers) {
    try {
      await github.rest.actions.createWorkflowDispatch({ ...repo, workflow_id: workflow, ref: data.default_branch, inputs: { issue_number: String(n) } });
      core.info(`Started ${workflow} for #${n}`);
    } catch (e) {
      failures++;
      core.warning(`Could not start ${workflow} for #${n}: ${e.message}`);
    }
  }
  return failures;
}

async function main({ github, context, core, deps = {} }) {
  try {
    const env = process.env;
    const scan = JSON.parse(fs.readFileSync(env.SCAN_JSON, 'utf8'));
    const config = JSON.parse(env.CONFIG_JSON || '{}');
    const result = await run({ github, repo: context.repo, config, scan, runUrl: env.RUN_URL || '', core, deps });
    // INTAKE_WORKFLOW is set by engine-scan; paused mode creates nothing, so there is nothing to start.
    const missed = env.INTAKE_WORKFLOW ? await dispatchIntake({ github, repo: context.repo, workflow: env.INTAKE_WORKFLOW, numbers: result.created, core }) : 0;
    if (result.failures + missed) core.setFailed(`${result.failures + missed} issue action(s) failed`);
  } catch (e) {
    core.setFailed(e.message);
  }
}

module.exports = { VULN_KIND, minSeverity, planSync, mergeIndex, setIssue, issueTitle, renderMeta, renderBody, readIndex, dispatchIntake, run, main };
