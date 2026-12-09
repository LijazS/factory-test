'use strict';
// Weekly report (CONTRACTS.md section 30): thin I/O around metrics.js.
//   reads   issues and PRs of the factory repo and the app repos, and factory-data (receipts, activity, findings)
//   writes  factory-data/reports/<YYYY>-W<ww>.json, one comment on the pinned "Factory weekly report" issue, optional Slack
// Called from engine-report.yml through actions/github-script. `node report.js plan` is the resolve step.
// The Slack webhook comes from the environment and is never logged.

const fs = require('fs');
const { writeData } = require('../../actions/record-activity/record_activity.js');
const m = require('./metrics.js');

const BRANCH = 'factory-data';
const ISSUE_TITLE = 'Factory weekly report';
const ISSUE_MARKER = '<!-- factory:report-issue -->';
const MAX_PAGES = 10;
const MAX_RECEIPTS = 300; // the newest receipts by run id; older ones are outside the window anyway
const MAX_COMMITS = 100;
const DAY = 86400000;

// ---------- which repos ----------

// Factory repo plus every app repo. Without a client identity only the factory repo can be read; the App token is minted for
// the factory repo's owner, so repos of other owners are skipped. Returns {repos: [owner/name], skipped: [{repo, why}]}.
function planRepos(config, { factory, hasClient }) {
  const owner = factory.split('/')[0];
  const repos = [factory];
  const skipped = [];
  for (const app of (config && config.apps) || []) {
    for (const r of app.repos || []) {
      if (repos.includes(r.name) || skipped.some((s) => s.repo === r.name)) continue;
      if (!hasClient) skipped.push({ repo: r.name, why: 'no client identity (FACTORY_IDENTITY is github-token)' });
      else if (r.name.split('/')[0] !== owner) skipped.push({ repo: r.name, why: 'not in the factory repo owner' });
      else repos.push(r.name);
    }
  }
  return { repos, skipped };
}

// ---------- reading GitHub ----------

const labelNames = (labels) => (labels || []).map((l) => (typeof l === 'string' ? l : l.name));

// Pages of a list call, newest first, until `stop(item)` says the rest is older than needed.
async function listPages(call, params, stop) {
  const out = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { data } = await call({ ...params, per_page: 100, page });
    out.push(...data);
    if (data.length < 100 || (data.length && stop(data[data.length - 1]))) break;
  }
  return out;
}

async function collectIssues(read, repo, sinceIso) {
  const open = await listPages(read.rest.issues.listForRepo, { ...repo, state: 'open' }, () => false);
  const closed = await listPages(read.rest.issues.listForRepo, { ...repo, state: 'closed', since: sinceIso, sort: 'updated', direction: 'desc' }, (i) => i.updated_at < sinceIso);
  return [...open, ...closed]
    .filter((i) => !i.pull_request)
    .map((i) => ({ number: i.number, state: i.state, created_at: i.created_at || null, closed_at: i.closed_at || null, labels: labelNames(i.labels) }));
}

// Lines the factory and people changed on a PR, from its commits. null when the commits cannot be read.
async function prLines(read, repo, number) {
  try {
    const { data: commits } = await read.rest.pulls.listCommits({ ...repo, pull_number: number, per_page: MAX_COMMITS });
    if (commits.length >= MAX_COMMITS) return null;
    const list = [];
    for (const c of commits) {
      const { data } = await read.rest.repos.getCommit({ ...repo, ref: c.sha });
      const login = (c.author && c.author.login) || '';
      list.push({
        bot: Boolean(c.author && (c.author.type === 'Bot' || login.endsWith('[bot]'))),
        merge: (c.parents || []).length > 1,
        lines: ((data.stats && data.stats.additions) || 0) + ((data.stats && data.stats.deletions) || 0),
      });
    }
    return m.splitLines(list);
  } catch (e) {
    return null;
  }
}

// Every PR updated in the last 30 days. Line counts only for merged spec and code PRs of the window.
async function collectPrs(read, fullName, now, core) {
  const [owner, name] = fullName.split('/');
  const repo = { owner, repo: name };
  const cutoff = new Date(now - m.REVERT_DAYS * DAY).toISOString();
  const windowStart = now - m.WINDOW_DAYS * DAY;
  const list = await listPages(read.rest.pulls.list, { ...repo, state: 'all', sort: 'updated', direction: 'desc' }, (p) => p.updated_at < cutoff);
  const out = [];
  for (const p of list.filter((x) => x.updated_at >= cutoff)) {
    const pr = {
      repo: fullName, number: p.number, title: p.title || '', head_ref: (p.head && p.head.ref) || '', state: p.state,
      labels: labelNames(p.labels), created_at: p.created_at, merged_at: p.merged_at || null, closed_at: p.closed_at || null, body: p.body || '',
      factory_lines: null, human_lines: null,
    };
    if (pr.merged_at && Date.parse(pr.merged_at) >= windowStart && (m.isSpec(pr) || m.isCode(pr))) {
      const lines = await prLines(read, repo, p.number);
      if (lines) Object.assign(pr, lines);
      else core.info(`${fullName}#${p.number}: commits could not be read; left out of the line metrics.`);
    }
    out.push(pr);
  }
  return out;
}

// ---------- reading factory-data ----------

async function readBlob(read, repo, sha) {
  const { data } = await read.rest.git.getBlob({ ...repo, file_sha: sha });
  return Buffer.from(data.content, 'base64').toString('utf8');
}

const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
};

// Receipts, activity lines of the window's months, the findings index and last week's report; empty when there is no branch yet.
async function collectData(read, repo, now, previousWeek) {
  const empty = { receipts: [], activity: [], findings: null, releases: [], previous: null };
  let tree;
  try {
    const ref = await read.rest.git.getRef({ ...repo, ref: `heads/${BRANCH}` });
    const commit = await read.rest.git.getCommit({ ...repo, commit_sha: ref.data.object.sha });
    tree = (await read.rest.git.getTree({ ...repo, tree_sha: commit.data.tree.sha, recursive: 'true' })).data.tree;
  } catch (e) {
    if (e.status === 404) return empty;
    throw e;
  }
  const files = new Map(tree.filter((t) => t.type === 'blob').map((t) => [t.path, t.sha]));
  const out = { ...empty };

  const months = new Set([new Date(now - 2 * m.WINDOW_DAYS * DAY), new Date(now - m.WINDOW_DAYS * DAY), new Date(now)].map((d) => `activity/${d.toISOString().slice(0, 7)}.jsonl`));
  for (const file of months) {
    if (!files.has(file)) continue;
    for (const line of (await readBlob(read, repo, files.get(file))).split('\n')) {
      const rec = line.trim() ? parseJson(line) : null;
      if (rec) out.activity.push(rec);
    }
  }
  const receiptFiles = [...files.keys()]
    .map((p) => {
      const hit = /^receipts\/\d+\/(\d+)\.json$/.exec(p);
      return hit && { path: p, run: Number(hit[1]) };
    })
    .filter(Boolean)
    .sort((a, b) => b.run - a.run)
    .slice(0, MAX_RECEIPTS);
  for (const f of receiptFiles) {
    const rec = parseJson(await readBlob(read, repo, files.get(f.path)));
    if (rec) out.receipts.push(rec);
  }
  if (files.has('findings/index.json')) {
    const index = parseJson(await readBlob(read, repo, files.get('findings/index.json')));
    out.findings = index && index.findings && typeof index.findings === 'object' ? index.findings : null;
  }
  for (const [p, sha] of files) {
    if (!/^releases\/[^/]+\/[^/]+\.json$/.test(p)) continue;
    const rec = parseJson(await readBlob(read, repo, sha));
    if (rec && rec.created_at) out.releases.push({ app: p.split('/')[1], version: rec.version || '', created_at: rec.created_at });
  }
  const prevPath = m.reportPath(previousWeek);
  if (files.has(prevPath)) out.previous = parseJson(await readBlob(read, repo, files.get(prevPath)));
  return out;
}

// ---------- writing ----------

// The pinned issue is found by its title and a hidden marker, and only when a bot wrote it.
async function findReportIssue(github, repo) {
  const issues = await listPages(github.rest.issues.listForRepo, { ...repo, state: 'open' }, () => false);
  return issues.find((i) => !i.pull_request && i.title === ISSUE_TITLE && i.user && i.user.type === 'Bot' && String(i.body || '').includes(ISSUE_MARKER)) || null;
}

async function ensureReportIssue(github, repo, core) {
  const found = await findReportIssue(github, repo);
  if (found) return found.number;
  const body = [ISSUE_MARKER, 'One comment per week with the factory success metrics. The numbers are also in `reports/` on the `factory-data` branch.'].join('\n\n');
  const created = await github.rest.issues.create({ ...repo, title: ISSUE_TITLE, body });
  try {
    await github.graphql('mutation($id: ID!) { pinIssue(input: {issueId: $id}) { issue { id } } }', { id: created.data.node_id });
  } catch (e) {
    core.warning(`Could not pin the report issue: ${e.message}`);
  }
  return created.data.number;
}

// One comment per week: a rerun of the same week updates it.
async function upsertComment(github, repo, issue, week, markdown) {
  const marker = `<!-- factory:report week=${week} -->`;
  const comments = await github.paginate(github.rest.issues.listComments, { ...repo, issue_number: issue, per_page: 100 });
  const existing = comments.find((c) => c.user && c.user.type === 'Bot' && String(c.body || '').startsWith(marker));
  const body = `${marker}\n${markdown}`;
  if (existing) await github.rest.issues.updateComment({ ...repo, comment_id: existing.id, body });
  else await github.rest.issues.createComment({ ...repo, issue_number: issue, body });
}

// Never logs the URL or the error text (a network error can carry the URL).
async function postSlack(url, text, core, fetchFn = fetch) {
  try {
    const res = await fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    if (!res.ok) core.warning(`Slack did not accept the report (HTTP ${res.status}).`);
    else core.info('Posted the report to Slack.');
  } catch (e) {
    core.warning('Could not reach Slack.');
  }
}

// ---------- entry points ----------

// github writes (factory repo); read reads (every repo). deps: {now, fetch}.
async function run({ github, read, repo, config, hasClient, slackUrl, core, deps = {} }) {
  const now = deps.now ? Date.parse(deps.now) : Date.now();
  const factory = `${repo.owner}/${repo.repo}`;
  const paused = ((config.policies && config.policies.mode) || 'shadow') === 'paused';
  const plan = planRepos(config, { factory, hasClient });
  for (const s of plan.skipped) core.info(`Report skips ${s.repo}: ${s.why}.`);

  const sinceIso = new Date(now - 2 * m.WINDOW_DAYS * DAY).toISOString(); // two windows: the business numbers compare with the one before
  const issues = await collectIssues(read, repo, sinceIso);
  const prs = [];
  for (const name of plan.repos) {
    try {
      prs.push(...(await collectPrs(read, name, now, core)));
    } catch (e) {
      core.warning(`Could not read the pull requests of ${name}: ${e.message}`);
    }
  }
  const previousWeek = m.weekName(new Date(now - m.WINDOW_DAYS * DAY));
  const data = await collectData(read, repo, now, previousWeek);

  const base = m.computeReport({ now: new Date(now).toISOString(), prs, issues, receipts: data.receipts, findings: data.findings, activity: data.activity, releases: data.releases, settings: config.report });
  const report = m.withPrevious(base, data.previous);
  const markdown = m.renderMarkdown(report);
  core.info(m.renderText(report));
  if (paused) {
    core.info('Mode is paused: the report is not written or posted.');
    return report;
  }

  await writeData({
    github, repo, branch: BRANCH, message: `report: ${report.week}`,
    build: async () => [{ path: m.reportPath(report.week), content: `${JSON.stringify(report, null, 2)}\n` }],
  });
  core.info(`Wrote ${m.reportPath(report.week)} on ${BRANCH}.`);
  const issue = await ensureReportIssue(github, repo, core);
  await upsertComment(github, repo, issue, report.week, markdown);
  core.info(`Commented on #${issue}.`);
  if (slackUrl) await postSlack(slackUrl, m.renderText(report), core, deps.fetch);
  return report;
}

async function main({ github, getOctokit, context, core, deps = {} }) {
  try {
    const env = process.env;
    const config = JSON.parse(env.CONFIG_JSON || '{}');
    const read = env.READ_TOKEN && getOctokit ? getOctokit(env.READ_TOKEN) : github;
    await run({ github, read, repo: context.repo, config, hasClient: env.HAS_CLIENT_IDENTITY === 'true', slackUrl: env.SLACK_WEBHOOK || '', core, deps });
  } catch (e) {
    core.setFailed(e.message);
  }
}

// `node report.js plan`: the resolve step. Writes repos (short names, to scope the read token) to GITHUB_OUTPUT.
function resolve(env = process.env) {
  const config = JSON.parse(env.CONFIG_JSON || '{}');
  const plan = planRepos(config, { factory: env.GITHUB_REPOSITORY, hasClient: env.HAS_CLIENT_IDENTITY === 'true' });
  for (const s of plan.skipped) console.log(`::notice::Report skips ${s.repo}: ${s.why}.`);
  const line = `repos=${plan.repos.map((r) => r.split('/')[1]).join(',')}`;
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `${line}\n`);
  return line;
}

if (require.main === module) {
  if (process.argv[2] !== 'plan') throw new Error('usage: report.js plan');
  resolve();
}

module.exports = { ISSUE_TITLE, ISSUE_MARKER, planRepos, collectIssues, prLines, collectPrs, collectData, findReportIssue, ensureReportIssue, upsertComment, postSlack, run, main, resolve };
