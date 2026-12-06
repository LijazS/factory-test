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

// location.hash -> {view: 'board'} | {view: 'item', number} | {view: 'spec', number}
export function parseRoute(hash) {
  const path = String(hash || '').replace(/^#/, '');
  let m = /^\/item\/([1-9][0-9]*)\/spec\/?$/.exec(path);
  if (m) return { view: 'spec', number: Number(m[1]) };
  m = /^\/item\/([1-9][0-9]*)\/?$/.exec(path);
  if (m) return { view: 'item', number: Number(m[1]) };
  return { view: 'board' };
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
