'use strict';
// Records factory activity (CONTRACTS.md section 14) on the orphan branch `factory-data`:
//   activity/YYYY-MM.jsonl            one line per event
//   receipts/<issue>/<run_id>.json    one per bundle run that produced a PR
// Files are written through the Git data API (no git push, no gh). A ref conflict re-reads and retries.

const DEFAULT_BRANCH = 'factory-data';
const MAX_ATTEMPTS = 3;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function positiveInt(value, name) {
  if (!/^[1-9][0-9]*$/.test(String(value === undefined || value === null ? '' : value))) {
    throw new Error(`${name} must be a positive integer, got "${value}"`);
  }
  return Number(value);
}

// ---- pure builders ----

// Returns the activity record with the fixed key order of section 14. detail may be text or an object.
function buildActivityRecord({ ts, issue, event, stageFrom, stageTo, actor, runUrl, detail }) {
  if (typeof event !== 'string' || !event.trim()) throw new Error('event is required');
  if (Number.isNaN(Date.parse(ts))) throw new Error(`ts must be an ISO timestamp, got "${ts}"`);
  return {
    ts,
    issue: positiveInt(issue, 'issue'),
    event: event.trim(),
    stage_from: stageFrom || '',
    stage_to: stageTo || '',
    actor: actor || '',
    run_url: runUrl || '',
    detail: detail === undefined || detail === null ? '' : detail,
  };
}

// A detail that is a JSON object stays an object; anything else stays text.
function parseDetail(text) {
  const value = String(text || '').trim();
  if (!value.startsWith('{')) return String(text || '');
  const parsed = parseJsonOrNull(value);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : String(text || '');
}

function parseJsonOrNull(text) {
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

// activity/2026-12.jsonl (UTC month of ts)
function activityPath(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) throw new Error(`ts must be an ISO timestamp, got "${ts}"`);
  return `activity/${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}.jsonl`;
}

// Adds one JSON line to existing JSONL text (null when the file is new). Always ends with a newline.
function appendLine(existing, record) {
  const base = existing ? (existing.endsWith('\n') ? existing : existing + '\n') : '';
  return base + JSON.stringify(record) + '\n';
}

function receiptPath(issue, runId) {
  return `receipts/${positiveInt(issue, 'issue')}/${positiveInt(runId, 'run id')}.json`;
}

// Receipt of one bundle run (section 14). `fields` carries what only the workflow knows.
function buildReceipt({ issue, runUrl, createdAt, fields }) {
  const f = fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {};
  const checks = Array.isArray(f.checks)
    ? f.checks.filter((c) => c && typeof c.name === 'string').map((c) => ({ name: c.name, passed: c.passed === true }))
    : [];
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    issue: positiveInt(issue, 'issue'),
    repo: f.repo || '',
    pr: f.pr === undefined ? null : f.pr,
    bundle: f.bundle || '',
    bundle_version: f.bundle_version || '',
    runtime: f.runtime || '',
    model: f.model || '',
    cost_usd: num(f.cost_usd),
    duration_s: num(f.duration_s),
    input_tokens: num(f.input_tokens),
    output_tokens: num(f.output_tokens),
    cache_read_tokens: num(f.cache_read_tokens),
    turns: num(f.turns),
    checks,
    parent_sha: f.parent_sha || '',
    head_sha: f.head_sha || '',
    run_url: runUrl || '',
    created_at: createdAt,
  };
}

// ---- Git data API ----

const isConflict = (e) => e && (e.status === 422 || e.status === 409);

async function readRef(github, repo, branch) {
  try {
    return (await github.rest.git.getRef({ ...repo, ref: `heads/${branch}` })).data.object.sha;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

// Text of a file at a commit, or null when it does not exist.
async function readText(github, repo, sha, filePath) {
  try {
    const res = await github.rest.repos.getContent({ ...repo, path: filePath, ref: sha });
    if (Array.isArray(res.data) || res.data.encoding !== 'base64') throw new Error(`${filePath} cannot be read as a file`);
    return Buffer.from(res.data.content, 'base64').toString('utf8');
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

// One commit on the data branch. build(read) gets read(path) -> text|null (as of the branch head)
// and returns [{path, content}]. Creates the orphan branch when missing. Returns the commit sha.
async function writeOnce({ github, repo, branch, build, message }) {
  const head = await readRef(github, repo, branch);
  const read = async (filePath) => (head ? readText(github, repo, head, filePath) : null);
  const files = await build(read);

  const tree = [];
  for (const f of files) {
    const blob = await github.rest.git.createBlob({ ...repo, content: Buffer.from(f.content, 'utf8').toString('base64'), encoding: 'base64' });
    tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.data.sha });
  }
  let baseTree;
  if (head) baseTree = (await github.rest.git.getCommit({ ...repo, commit_sha: head })).data.tree.sha;
  const newTree = await github.rest.git.createTree({ ...repo, ...(baseTree ? { base_tree: baseTree } : {}), tree });
  const commit = await github.rest.git.createCommit({ ...repo, message, tree: newTree.data.sha, parents: head ? [head] : [] });

  if (head) {
    await github.rest.git.updateRef({ ...repo, ref: `heads/${branch}`, sha: commit.data.sha, force: false });
  } else {
    await github.rest.git.createRef({ ...repo, ref: `refs/heads/${branch}`, sha: commit.data.sha });
  }
  return commit.data.sha;
}

// Retries the whole read-build-write on a ref conflict, up to 3 attempts.
async function writeData(args) {
  let last;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await writeOnce(args);
    } catch (e) {
      if (!isConflict(e)) throw e;
      last = e;
    }
  }
  throw new Error(`The ${args.branch} branch kept changing; gave up after ${MAX_ATTEMPTS} attempts (${last.message})`);
}

// Appends the activity line and (when given) writes the receipt, in one commit. Returns the commit sha.
async function record({ github, repo, branch = DEFAULT_BRANCH, activity, receipt, runId }) {
  const logPath = activityPath(activity.ts);
  const receiptFile = receipt ? receiptPath(activity.issue, runId) : '';
  return writeData({
    github,
    repo,
    branch,
    message: `activity: ${activity.event} #${activity.issue}`,
    build: async (read) => {
      const files = [{ path: logPath, content: appendLine(await read(logPath), activity) }];
      if (receipt) files.push({ path: receiptFile, content: JSON.stringify(receipt, null, 2) + '\n' });
      return files;
    },
  });
}

function parseJsonObject(text, name) {
  if (!text || !String(text).trim()) return null;
  let value;
  try {
    value = JSON.parse(text);
  } catch (e) {
    throw new Error(`${name} is not valid JSON: ${e.message}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be a JSON object`);
  return value;
}

async function main({ github, context, core }) {
  try {
    const env = process.env;
    let repo = context.repo;
    if (env.REPO) {
      if (!REPO_RE.test(env.REPO)) throw new Error(`repo must look like owner/name, got "${env.REPO}"`);
      const [owner, name] = env.REPO.split('/');
      repo = { owner, repo: name };
    }
    const now = new Date().toISOString();
    const activity = buildActivityRecord({
      ts: now,
      issue: env.ISSUE,
      event: env.EVENT,
      stageFrom: env.STAGE_FROM,
      stageTo: env.STAGE_TO,
      actor: env.ACTOR,
      runUrl: env.RUN_URL,
      detail: parseDetail(env.DETAIL),
    });
    const fields = parseJsonObject(env.RECEIPT, 'receipt');
    const receipt = fields ? buildReceipt({ issue: env.ISSUE, runUrl: env.RUN_URL, createdAt: now, fields }) : null;
    const sha = await record({ github, repo, branch: env.BRANCH || DEFAULT_BRANCH, activity, receipt, runId: env.RUN_ID });
    core.setOutput('commit', sha);
    core.info(`Recorded ${activity.event} for #${activity.issue}${receipt ? ' with a receipt' : ''} in commit ${sha}`);
  } catch (e) {
    core.setFailed(e.message);
  }
}

module.exports = {
  buildActivityRecord,
  parseDetail,
  activityPath,
  appendLine,
  receiptPath,
  buildReceipt,
  writeData,
  record,
  main,
};
