// Pure logic for the dashboard: labels, status-comment meta, board grouping, PR summary, routes.
// No DOM and no network here, so everything is tested with node --test.

const STATUS_MARKER = '<!-- factory:status -->';
const META_PREFIX = '<!-- factory:meta ';
const META_SUFFIX = ' -->';
const OVERLAY_NEEDS_HUMAN = 'stage:needs-human';
const OVERLAY_BLOCKED = 'stage:blocked';
const REPO_RE = /^(?!\.{1,2}\/)[A-Za-z0-9_.-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/; // not ./ or ../ or a . or .. name

// Stages that wait for a person (gates 1 to 3, see labels.json).
export const GATE_STAGES = ['spec-review', 'code-review', 'ready-to-release'];

// Label objects or plain names -> names.
export function labelNames(labels) {
  return (labels || []).map((l) => (typeof l === 'string' ? l : l && l.name)).filter(Boolean);
}

// Issue labels -> {type, stage, app, tier, needsHuman, blocked}. Overlays are not stages.
export function parseLabels(labels) {
  const out = { type: null, stage: null, app: null, tier: null, needsHuman: false, blocked: false };
  for (const name of labelNames(labels)) {
    if (name === OVERLAY_NEEDS_HUMAN) out.needsHuman = true;
    else if (name === OVERLAY_BLOCKED) out.blocked = true;
    else if (name.startsWith('stage:')) out.stage = out.stage || name.slice(6);
    else if (name.startsWith('type:')) out.type = out.type || name.slice(5);
    else if (name.startsWith('app:')) out.app = out.app || name.slice(4);
    else if (name.startsWith('tier:')) {
      const v = name.slice(5);
      out.tier = out.tier === null ? (/^\d+$/.test(v) ? Number(v) : v) : out.tier;
    }
  }
  return out;
}

// Returns the stored meta object; {} if missing or not valid JSON. Same rules as set_status.js.
export function parseMeta(body) {
  if (typeof body !== 'string') return {};
  const start = body.lastIndexOf(META_PREFIX);
  if (start === -1) return {};
  const end = body.indexOf(META_SUFFIX, start);
  if (end === -1) return {};
  try {
    const value = JSON.parse(body.slice(start + META_PREFIX.length, end));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (e) {
    return {};
  }
}

// Only a bot may write the status comment; a person can paste the marker, so people are ignored.
export function isBotStatusComment(comment) {
  return Boolean(
    comment && comment.user && comment.user.type === 'Bot' &&
      typeof comment.body === 'string' && comment.body.includes(STATUS_MARKER),
  );
}

// comments -> {comment, meta, body} for the first trusted status comment, or null.
export function parseStatusMeta(comments) {
  const comment = (comments || []).find(isBotStatusComment);
  if (!comment) return null;
  return { comment, meta: parseMeta(comment.body), body: stripStatusMarkup(comment.body) };
}

// Removes the marker and the meta comment so the rest can be shown as markdown.
export function stripStatusMarkup(body) {
  let text = String(body || '').replace(STATUS_MARKER, '');
  const start = text.lastIndexOf(META_PREFIX);
  if (start !== -1) {
    const end = text.indexOf(META_SUFFIX, start);
    if (end !== -1) text = text.slice(0, start) + text.slice(end + META_SUFFIX.length);
  }
  return text.trim();
}

function asRef(value, defaultRepo) {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return { repo: defaultRepo, number: value };
  if (typeof value === 'string') {
    const m = /^(?:([^#\s]+)#|#)?(\d+)$/.exec(value.trim());
    if (m && Number(m[2]) > 0 && (!m[1] || REPO_RE.test(m[1]))) return { repo: m[1] || defaultRepo, number: Number(m[2]) };
    return null;
  }
  if (value && typeof value === 'object') {
    const number = Number(value.number);
    const repo = value.repo === undefined ? defaultRepo : value.repo;
    if (Number.isInteger(number) && number > 0 && typeof repo === 'string' && REPO_RE.test(repo)) return { repo, number };
  }
  return null;
}

// meta -> {spec: {repo, number}|null, code: [{repo, number}]}. Bare numbers belong to the factory repo.
// Code PR keys read: prs (array, written by engine-build/engine-fix), code_prs (array) and code_pr (one). Invalid entries are dropped.
export function prRefs(meta, defaultRepo) {
  const m = meta || {};
  const spec = m.spec_pr === undefined ? null : asRef(m.spec_pr, defaultRepo);
  const raw = [].concat(m.prs === undefined ? [] : m.prs, m.code_prs === undefined ? [] : m.code_prs, m.code_pr === undefined ? [] : m.code_pr);
  const seen = new Set();
  const code = [];
  for (const item of raw) {
    const ref = asRef(item, defaultRepo);
    if (!ref) continue;
    const key = `${ref.repo}#${ref.number}`;
    if (seen.has(key)) continue;
    seen.add(key);
    code.push(ref);
  }
  return { spec, code };
}

// Stage keys in the order labels.json lists them.
export function stageOrder(labelsJson) {
  return Object.keys(labelsJson.stage.values);
}

function toItem(issue) {
  return {
    number: issue.number,
    title: issue.title || '',
    url: issue.html_url || '',
    state: issue.state || 'open',
    updatedAt: issue.updated_at || null,
    ...parseLabels(issue.labels),
  };
}

// Issues -> {columns, apps, types, total}. Columns follow labels.json stage order and are always all present.
// PRs are skipped. An issue counts as a factory item when it has a type or stage label; one with no
// (or an unknown) stage goes to the first column. filters: {app, type}; empty means all.
export function groupBoard(issues, labelsJson, filters = {}) {
  const order = stageOrder(labelsJson);
  const items = (issues || [])
    .filter((i) => i && !i.pull_request)
    .map(toItem)
    .filter((i) => i.type || i.stage);
  const apps = [...new Set(items.map((i) => i.app).filter(Boolean))].sort();
  const types = [...new Set(items.map((i) => i.type).filter(Boolean))].sort();
  const shown = items.filter(
    (i) => (!filters.app || i.app === filters.app) && (!filters.type || i.type === filters.type),
  );
  const columns = order.map((stage) => ({
    stage,
    description: labelsJson.stage.values[stage],
    gate: GATE_STAGES.includes(stage),
    items: [],
    count: 0,
  }));
  const byStage = new Map(columns.map((c) => [c.stage, c]));
  for (const item of shown) {
    const col = byStage.get(item.stage) || columns[0];
    col.items.push(item);
  }
  for (const col of columns) {
    col.items.sort((a, b) => b.number - a.number);
    col.count = col.items.length;
  }
  return { columns, apps, types, total: shown.length };
}

// Stage timeline for one item: [{stage, description, state: 'done'|'current'|'todo'}].
// Fix types (bug, vuln, pentest) show "fixing" instead of "building"; rejected shows only when current.
export function stageTimeline(stage, type, labelsJson) {
  const order = stageOrder(labelsJson);
  const fixType = ['bug', 'vuln', 'pentest'].includes(type);
  const skip = new Set(['rejected', fixType ? 'building' : 'fixing']);
  const path = order.filter((s) => s === stage || !skip.has(s));
  const at = path.indexOf(stage);
  return path.map((s, i) => ({
    stage: s,
    description: labelsJson.stage.values[s],
    state: at === -1 ? 'todo' : i < at ? 'done' : i === at ? 'current' : 'todo',
  }));
}

const FAILING = new Set(['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale']);
const PASSING = new Set(['success', 'neutral', 'skipped']);

// check_runs: array from the check-runs API, or null when it could not be read.
// -> 'passing' | 'failing' | 'pending' | 'none' | 'unknown'
export function summarizeChecks(checkRuns) {
  if (!Array.isArray(checkRuns)) return 'unknown';
  if (checkRuns.length === 0) return 'none';
  if (checkRuns.some((c) => c.status === 'completed' && FAILING.has(c.conclusion))) return 'failing';
  if (checkRuns.some((c) => c.status !== 'completed')) return 'pending';
  return checkRuns.every((c) => PASSING.has(c.conclusion)) ? 'passing' : 'failing';
}

// Pull request (REST shape) + check runs -> {number, title, url, state, stateLabel, checks, checksLabel}.
export function summarizePr(pr, checkRuns) {
  let state = 'open';
  if (pr.merged || pr.merged_at) state = 'merged';
  else if (pr.state === 'closed') state = 'closed';
  else if (pr.draft) state = 'draft';
  const stateLabel = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' }[state];
  const checks = summarizeChecks(checkRuns);
  const checksLabel = {
    passing: 'Checks passing',
    failing: 'Checks failing',
    pending: 'Checks running',
    none: 'No checks',
    unknown: 'Checks unknown',
  }[checks];
  return { number: pr.number, title: pr.title || '', url: pr.html_url || '', state, stateLabel, checks, checksLabel };
}

// location.hash -> {view: 'board'|'new'|'runs'|'activity'|'qa'|'pentest'} | {view: 'security'|'deployments', app} | {view: 'item'|'spec', number}
// Anything else is {view: 'notfound'}.
export function parseRoute(hash) {
  const path = String(hash || '').replace(/^#/, '');
  let m = /^\/item\/([1-9][0-9]*)\/spec\/?$/.exec(path);
  if (m) return { view: 'spec', number: Number(m[1]) };
  m = /^\/item\/([1-9][0-9]*)\/?$/.exec(path);
  if (m) return { view: 'item', number: Number(m[1]) };
  m = /^\/(new|runs|activity|qa|pentest|setup|settings|engine)\/?$/.exec(path);
  if (m) return { view: m[1] };
  m = /^\/(security|deployments)\/?(?:\?(.*))?$/.exec(path);
  if (m) return { view: m[1], app: new URLSearchParams(m[2] || '').get('app') || '' };
  if (/^\/?(\?.*)?$/.test(path)) return { view: 'board' };
  return { view: 'notfound' };
}

// Checks a spec folder from meta or a PR file list. Returns 'specs/0042-x' or null.
export function specDirFrom(metaDir, filenames) {
  const re = /^(specs\/[A-Za-z0-9_.-]+)\//;
  if (typeof metaDir === 'string' && /^specs\/[A-Za-z0-9_.-]+$/.test(metaDir)) return metaDir;
  for (const name of filenames || []) {
    const m = re.exec(name);
    if (m && name === `${m[1]}/spec.md`) return m[1];
  }
  return null;
}

// slices.json text -> {rows} or {error}. Each row is normalised so the table can print it.
export function parseSlices(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return { error: 'slices.json is not valid JSON' };
  }
  if (!Array.isArray(value)) return { error: 'slices.json is not a list' };
  const list = (v) => (Array.isArray(v) ? v.map(String) : []);
  return {
    rows: value.map((s) => ({
      id: s && s.id !== undefined ? String(s.id) : '',
      repo: s && typeof s.repo === 'string' ? s.repo : '',
      title: s && typeof s.title === 'string' ? s.title : '',
      acceptance: list(s && s.acceptance),
      dependsOn: list(s && s.depends_on),
    })),
  };
}

// ---------- Proof (CONTRACTS section 22) ----------

const PROOF_START = '<!-- factory:proof -->';
const PROOF_END = '<!-- /factory:proof -->';

// PR body -> the markdown between the proof markers, without the markers and without hidden comments
// (the line keys). '' when the body has no complete block. The result still goes through the safe renderer.
export function proofText(body) {
  const text = String(body || '');
  const start = text.indexOf(PROOF_START);
  const end = start === -1 ? -1 : text.indexOf(PROOF_END, start);
  if (end === -1) return '';
  return text.slice(start + PROOF_START.length, end).replace(/<!--[\s\S]*?-->/g, '').trim();
}

// Status meta -> {text: 'proof 3/4', kind} for the board chip, or null when meta.proof is missing or malformed.
export function proofChip(meta) {
  const p = meta && typeof meta.proof === 'object' && meta.proof !== null ? meta.proof : null;
  if (!p || !Number.isInteger(p.checks_passed) || !Number.isInteger(p.checks_total) || p.checks_passed < 0 || p.checks_total < p.checks_passed) return null;
  const kind = p.checks_total === 0 ? 'plain' : p.checks_passed === p.checks_total ? 'done' : 'bad';
  return { text: `proof ${p.checks_passed}/${p.checks_total}`, kind };
}

// ---------- Phase 3: writes, runs and activity ----------

export const refKey = (ref) => `${ref.repo}#${ref.number}`;

// Comment bodies the factory workflows listen for (factory-spec.yml, factory-build.yml, factory-fix.yml).
export const SPEC_COMMAND = '/factory spec';
export function reviseCommand(text) {
  const t = String(text || '').trim();
  return t ? `/factory revise ${t}` : '';
}

const PRIORITIES = ['low', 'normal', 'high', 'urgent'];

// The new-request forms. Labels match factory-dev/template/.github/ISSUE_TEMPLATE/*.yml (a test checks that),
// and the issue body uses the same "### Label" sections GitHub writes for an issue form, which intake reads.
export const REQUEST_FORMS = {
  feature: {
    name: 'Feature request',
    labels: ['type:feature', 'stage:intake'],
    fields: [
      { id: 'app', label: 'App', kind: 'input', required: true, help: 'The app name from factory.yml' },
      { id: 'problem', label: 'What problem are we solving, and for whom?', kind: 'textarea', required: true },
      { id: 'acceptance', label: 'How will we know it works?', kind: 'textarea', required: true, help: 'One testable statement per line.' },
      { id: 'out_of_scope', label: 'Out of scope (optional)', kind: 'textarea', required: false },
      { id: 'priority', label: 'Priority', kind: 'dropdown', options: PRIORITIES, value: 'normal', required: false },
    ],
  },
  bug: {
    name: 'Bug report',
    labels: ['type:bug', 'stage:intake'],
    fields: [
      { id: 'app', label: 'App', kind: 'input', required: true, help: 'The app name from factory.yml' },
      { id: 'what_happened', label: 'What happened, and what did you expect?', kind: 'textarea', required: true },
      { id: 'steps', label: 'Steps to reproduce', kind: 'textarea', required: true, help: 'The factory writes a failing test from these before fixing.' },
      { id: 'evidence', label: 'Logs, error IDs or links (optional)', kind: 'textarea', required: false },
      { id: 'severity', label: 'Severity', kind: 'dropdown', options: PRIORITIES, value: 'normal', required: false },
    ],
  },
};

// values: {title, <field id>: text}. Returns a list of problems (empty = ok).
export function validateRequest(type, values) {
  const form = REQUEST_FORMS[type];
  if (!form) return ['Choose feature or bug.'];
  const v = values || {};
  const problems = [];
  if (!String(v.title || '').trim()) problems.push('Title is required.');
  for (const f of form.fields) {
    if (f.required && !String(v[f.id] || '').trim()) problems.push(`${f.label} is required.`);
  }
  return problems;
}

// -> {title, body, labels} for POST /issues.
export function buildIssue(type, values) {
  const form = REQUEST_FORMS[type];
  const v = values || {};
  const body = form.fields
    .map((f) => `### ${f.label}\n\n${String(v[f.id] || '').trim() || '_No response_'}`)
    .join('\n\n');
  return { title: String(v.title || '').trim(), body, labels: [...form.labels] };
}

const FACTORY_RUN_PATH = /^\.github\/workflows\/factory-[A-Za-z0-9_.-]+\.ya?ml(@|$)/;
export const isFactoryRun = (run) => Boolean(run && typeof run.path === 'string' && FACTORY_RUN_PATH.test(run.path));

// Workflow run (REST shape) -> row for the Runs tab.
export function summarizeRun(run) {
  const done = run.status === 'completed';
  const outcome = done ? run.conclusion || 'unknown' : run.status === 'queued' || run.status === 'waiting' || run.status === 'pending' ? 'queued' : 'running';
  const kind = outcome === 'success' ? 'done' : ['running', 'queued'].includes(outcome) ? 'run'
    : ['failure', 'timed_out', 'startup_failure', 'action_required'].includes(outcome) ? 'bad' : 'plain';
  return {
    id: run.id,
    workflow: String(run.path).replace(/^\.github\/workflows\//, '').replace(/@.*$/, '').replace(/\.ya?ml$/, ''),
    title: run.display_title || run.name || '',
    outcome: outcome.replace(/_/g, ' '),
    kind,
    branch: run.head_branch || '',
    event: run.event || '',
    actor: run.actor ? run.actor.login : '',
    url: run.html_url || '',
    createdAt: run.created_at || null,
  };
}

// 'YYYY-MM' keys for the month of `now` and the one before it, newest first.
export function activityMonths(now = new Date()) {
  const key = (y, m) => `${y}-${String(m + 1).padStart(2, '0')}`;
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return [key(y, m), m === 0 ? key(y - 1, 11) : key(y, m - 1)];
}

// jsonl text -> events, newest first. Lines that are not JSON objects are skipped and counted.
export function parseActivity(text) {
  const events = [];
  let skipped = 0;
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e === 'object' && !Array.isArray(e)) events.push(e);
      else skipped++;
    } catch (err) {
      skipped++;
    }
  }
  events.sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || '')));
  return { events, skipped };
}

// ---------- Security findings (CONTRACTS section 17 index) ----------

export const SEVERITIES = ['critical', 'high', 'medium', 'low'];

// factory-data/findings/index.json text -> {findings: [...]} or {error}. Each finding is normalised for the table.
export function parseFindings(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return { error: 'findings/index.json is not valid JSON' };
  }
  if (!value || typeof value.findings !== 'object' || value.findings === null) return { error: 'findings/index.json has no findings list' };
  const str = (v) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
  const entries = Array.isArray(value.findings) ? value.findings.map((f) => [f && f.fingerprint, f]) : Object.entries(value.findings);
  const findings = entries.filter(([, f]) => f && typeof f === 'object').map(([key, f]) => ({
    fingerprint: str(f.fingerprint || key),
    tool: str(f.tool),
    severity: SEVERITIES.includes(f.severity) ? f.severity : 'low',
    title: str(f.title),
    repo: str(f.repo),
    app: str(f.app),
    path: str(f.path),
    line: Number.isInteger(f.line) ? f.line : null,
    package: str(f.package),
    installedVersion: str(f.installed_version),
    fixedVersion: str(f.fixed_version),
    status: f.status === 'fixed' ? 'fixed' : 'open',
    issue: Number.isInteger(f.issue) && f.issue > 0 ? f.issue : null,
  }));
  findings.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.title.localeCompare(b.title));
  return { findings, updatedAt: typeof value.updated_at === 'string' ? value.updated_at : null };
}

// Empty filter value = no filter. status defaults to 'open'. app matches the finding's app, or its repo name.
export function filterFindings(findings, { severity = '', status = 'open', tool = '', repo = '', app = '' } = {}) {
  const inApp = (f) => !app || f.app === app || f.repo === app || f.repo.split('/').pop() === app;
  return findings.filter((f) => (!severity || f.severity === severity) && (!status || f.status === status)
    && (!tool || f.tool === tool) && (!repo || f.repo === repo) && inApp(f));
}

// Open findings per severity: {critical, high, medium, low}.
export function countBySeverity(findings) {
  const counts = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  for (const f of findings) if (f.status === 'open') counts[f.severity] += 1;
  return counts;
}

export const distinct = (findings, key) => [...new Set(findings.map((f) => f[key]).filter(Boolean))].sort();

// ---------- QA: the factory/verify check ----------

export const VERIFY_CHECK = 'factory/verify';

// Latest check run named factory/verify (by completed_at, then started_at), or null.
export function pickVerifyCheck(checkRuns) {
  if (!Array.isArray(checkRuns)) return null;
  const stamp = (c) => String(c.completed_at || c.started_at || '');
  const runs = checkRuns.filter((c) => c && c.name === VERIFY_CHECK).sort((a, b) => stamp(b).localeCompare(stamp(a)));
  return runs[0] || null;
}

// check run (or null) -> {label, kind, title, url}. kind is a chip kind; no check = "not run".
export function verifyState(check) {
  if (!check) return { label: 'not run', kind: 'plain', title: '', url: '' };
  const title = check.output && typeof check.output.title === 'string' ? check.output.title : '';
  const url = typeof check.html_url === 'string' ? check.html_url : '';
  if (check.status !== 'completed') return { label: 'running', kind: 'run', title, url };
  const label = check.conclusion || 'unknown';
  const kind = label === 'success' ? 'done' : label === 'neutral' || label === 'skipped' ? 'plain' : 'bad';
  return { label, kind, title, url };
}

// "owner/name" from config.holdout_repo -> its GitHub URL, or '' when missing or malformed.
export const holdoutUrl = (repo) => (typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}` : '');

// ---------- Deployments (CONTRACTS section 33) ----------

export const RELEASE_WORKFLOW = 'factory-release.yml';
export const OPS_WORKFLOW = 'factory-ops.yml';
const APP_RE = /^[\w.-]{1,80}$/;

// Open issues labelled stage:ready-to-release -> [{app, items: [{number, title}]}] sorted by app.
// Items without an app label are returned as `unassigned` (a release is per app).
export function readyByApp(issues) {
  const byApp = new Map();
  const unassigned = [];
  for (const i of issues || []) {
    if (!i || i.pull_request || i.state === 'closed') continue;
    const p = parseLabels(i.labels);
    if (p.stage !== 'ready-to-release') continue;
    const item = { number: i.number, title: String(i.title || '') };
    if (p.app && APP_RE.test(p.app)) {
      if (!byApp.has(p.app)) byApp.set(p.app, []);
      byApp.get(p.app).push(item);
    } else unassigned.push(item);
  }
  const groups = [...byApp].map(([app, items]) => ({ app, items: items.sort((a, b) => a.number - b.number) }));
  return { groups: groups.sort((a, b) => a.app.localeCompare(b.app)), unassigned };
}

// Inputs for the factory-release.yml dispatch: the app and the listed items (comma-separated numbers).
export function releaseInputs(app, items) {
  if (!APP_RE.test(String(app))) throw new Error(`Not an app name: ${app}`);
  const numbers = (items || []).map((i) => (typeof i === 'object' ? i.number : i));
  if (!numbers.length || !numbers.every((n) => Number.isInteger(n) && n > 0)) throw new Error('Pick at least one item to release.');
  return { app, issues: numbers.join(',') };
}

// config.runbooks -> [{name, description}]; anything malformed is dropped. Names are only sent back as the `runbook` input.
export function runbooksFrom(config) {
  const list = config && Array.isArray(config.runbooks) ? config.runbooks : [];
  return list
    .filter((r) => r && typeof r.name === 'string' && r.name.trim() && r.name.length <= 100)
    .map((r) => ({ name: r.name.trim(), description: typeof r.description === 'string' ? r.description.slice(0, 300) : '' }));
}

// Inputs for the factory-ops.yml dispatch. reason is required; issue is optional (a positive integer).
export function opsInputs(runbook, reason, issue) {
  const why = String(reason || '').trim();
  if (!runbook) throw new Error('No runbook chosen.');
  if (!why) throw new Error('A reason is required.');
  const out = { runbook, reason: why };
  const n = String(issue === undefined || issue === null ? '' : issue).trim().replace(/^#/, '');
  if (n) {
    if (!/^[1-9][0-9]*$/.test(n)) throw new Error('The issue must be a number, such as 42.');
    out.issue = n;
  }
  return out;
}

// Runs of factory-release / factory-ops that wait (for an environment approval).
export const isWaitingRun = (run) => Boolean(run) && run.status === 'waiting' && /^factory-(release|ops)\.ya?ml(@|$)/.test(String(run.path || '').replace(/^\.github\/workflows\//, ''));

// Pending deployment (REST shape) -> {id, name, canApprove}.
export function summarizePending(p) {
  const env = (p && p.environment) || {};
  return { id: env.id, name: String(env.name || ''), canApprove: Boolean(p && p.current_user_can_approve) };
}

// Release file JSON -> {version, items: [number], approvedBy, createdAt, runUrl, notes} or {error}.
export function parseRelease(text) {
  let r;
  try {
    r = JSON.parse(text);
  } catch (e) {
    return { error: 'not JSON' };
  }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { error: 'not an object' };
  const items = (Array.isArray(r.items) ? r.items : []).map((i) => (i && typeof i === 'object' ? i.number : i)).filter((n) => Number.isInteger(n) && n > 0);
  return {
    version: String(r.version || ''), items, approvedBy: Array.isArray(r.approved_by) ? r.approved_by.join(', ') : String(r.approved_by || ''),
    createdAt: r.created_at || null, runUrl: typeof r.run_url === 'string' ? r.run_url : '', notes: typeof r.notes === 'string' ? r.notes : '',
  };
}

// Contents-API listing -> names of .json files, newest (highest name) first. Versions sort by date.
export const newestJson = (entries, limit = 5) => (entries || [])
  .filter((e) => e && e.type === 'file' && /^[\w.+-]+\.json$/.test(e.name))
  .map((e) => e.name).sort().reverse().slice(0, limit);

// ---------- Weekly report (CONTRACTS section 30) ----------

// Newest report file name (YYYY-Www.json), or null.
export const newestReport = (entries) => (entries || [])
  .filter((e) => e && e.type === 'file' && /^\d{4}-W\d{2}\.json$/.test(e.name)).map((e) => e.name).sort().pop() || null;

// Report JSON text -> {week, tiles: [{key, label, value, title, computable, note}]} or {error}.
// metrics may be an object keyed by name or a list of {name, ...}; each has value, numerator, denominator, note.
export function parseReport(text) {
  let r;
  try {
    r = JSON.parse(text);
  } catch (e) {
    return { error: 'The report file is not valid JSON.' };
  }
  if (!r || typeof r !== 'object' || !r.metrics || typeof r.metrics !== 'object') return { error: 'The report file has no metrics.' };
  const entries = Array.isArray(r.metrics) ? r.metrics.map((m) => [m && m.name, m]) : Object.entries(r.metrics);
  const tiles = entries.filter(([k, m]) => k && m && typeof m === 'object').map(([k, m]) => {
    const has = (v) => v !== null && v !== undefined && v !== '';
    const computable = has(m.value) && !(typeof m.value === 'number' && Number.isNaN(m.value));
    const value = !computable ? '—' : typeof m.value === 'number' ? String(Math.round(m.value * 100) / 100) : String(m.value);
    const parts = [];
    if (has(m.numerator) || has(m.denominator)) parts.push(`${has(m.numerator) ? m.numerator : '?'} / ${has(m.denominator) ? m.denominator : '?'}`);
    if (has(m.note)) parts.push(String(m.note));
    return { key: String(k), label: String(k).replace(/[_-]+/g, ' '), value, computable, note: has(m.note) ? String(m.note) : '', title: parts.join(' · ') };
  });
  return { week: String(r.week || ''), generatedAt: r.generated_at || null, tiles };
}

// ---------- Activity filter and export ----------

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// Events whose ts date (UTC, YYYY-MM-DD prefix) is within [from, to]; either end may be empty. Events without a ts are dropped when a range is set.
export function filterActivity(events, { from = '', to = '' } = {}) {
  const lo = DAY.test(from) ? from : '';
  const hi = DAY.test(to) ? to : '';
  if (!lo && !hi) return events;
  return events.filter((e) => {
    const d = String(e.ts || '').slice(0, 10);
    return DAY.test(d) && (!lo || d >= lo) && (!hi || d <= hi);
  });
}

// 'YYYY-MM' keys to read: this month and last by default; with a `from` date, every month from it to `to` (or now), at most 12.
export function activityMonthsFor({ from = '', to = '' } = {}, now = new Date()) {
  if (!DAY.test(from)) return activityMonths(now);
  const end = DAY.test(to) ? new Date(`${to}T00:00:00Z`) : now;
  const keys = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7)) - 1;
  while ((y < end.getUTCFullYear() || (y === end.getUTCFullYear() && m <= end.getUTCMonth())) && keys.length < 12) {
    keys.push(`${y}-${String(m + 1).padStart(2, '0')}`);
    if (++m > 11) { m = 0; y++; }
  }
  return keys.reverse();
}

// Events -> JSON lines text (oldest first, one object per line, trailing newline).
export const toJsonLines = (events) => [...events].reverse().map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : '');

// ---------- fixes from the browser test ----------

// Types that skip the spec stage (labels.json: bug starts at bugfix, vuln and pentest at fix).
export const NO_SPEC_TYPES = ['bug', 'vuln', 'pentest'];
export const hasSpecStage = (type) => !NO_SPEC_TYPES.includes(type);

// PR summary -> {text, danger} for the Merge dialog. Failing checks make it dangerous (the dialog then asks for a typed "merge").
export function mergeNotice(summary) {
  const checks = { passing: 'passing', failing: 'FAILING', pending: 'still running', none: 'none reported', unknown: 'unknown' }[summary.checks] || 'unknown';
  const draft = summary.state === 'draft' ? 'This pull request is a draft; it will be marked ready first.' : 'Not a draft.';
  return { text: `Checks: ${checks}. ${draft}`, danger: summary.checks === 'failing' };
}

// The /factory comment that re-starts the stage an item is stuck in, or null when the engine has no comment for it.
// Real commands only (see the issue_comment triggers of factory-spec.yml and factory-build.yml): fix runs start from /factory revise on a PR.
export function retryCommand(stage, type) {
  if (!hasSpecStage(type)) return null;
  if (['intake', 'spec-drafting', 'spec-review'].includes(stage)) return SPEC_COMMAND;
  if (stage === 'building') return '/factory build';
  return null;
}

const toLocal = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

// The factory's status comment (markup already stripped) -> {text, message}.
// text: the same markdown with the Updated time in local time and the run link called "View run".
// message: what the factory wrote under the table (the question or reason), '' if nothing.
export function statusParts(body, fmt = toLocal) {
  const lines = String(body || '').split('\n');
  const out = lines.map((line) => {
    const t = /^\|\s*Updated\s*\|\s*(\S+)\s*\|$/.exec(line);
    if (t) return `| Updated | ${fmt(t[1])} |`;
    const r = /^\|\s*Run\s*\|\s*\[run\]\(([^)\s]+)\)\s*\|$/.exec(line);
    return r ? `| Run | [View run](${r[1]}) |` : line;
  });
  let last = -1;
  lines.forEach((line, i) => { if (/^\|/.test(line)) last = i; });
  return { text: out.join('\n'), message: lines.slice(last + 1).join('\n').trim() };
}

// Run title "... #12 ..." -> 12, else null.
export function runItemNumber(title) {
  const m = /(?:^|[^\w&])#([1-9]\d{0,8})\b/.exec(String(title || ''));
  return m ? Number(m[1]) : null;
}

// rows: summarizeRun results. Skipped runs are hidden unless showSkipped; workflow '' = all.
export function filterRuns(rows, { workflow = '', showSkipped = false } = {}) {
  return rows.filter((r) => (showSkipped || r.outcome !== 'skipped') && (!workflow || r.workflow === workflow));
}

// QA lists code PRs of work items that are being built or reviewed, at most max items (each costs a few requests).
export const QA_STAGES = ['building', 'fixing', 'code-review'];
export function qaCandidates(issues, max = 30) {
  return issues.filter((i) => !i.pull_request && QA_STAGES.includes(parseLabels(i.labels).stage)).slice(0, max);
}
