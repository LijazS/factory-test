// Pure logic for the dashboard: board grouping, routes, filters, request forms and report tiles.
// It works on the snapshot (data/snapshot.json, CONTRACTS.md section 42); nothing here touches the DOM or the network,
// so everything is tested with node --test.

// Stages that wait for a person (gates 1 to 3, see labels.json).
export const GATE_STAGES = ['spec-review', 'code-review', 'ready-to-release'];

// Stage keys in the order labels.json lists them.
export function stageOrder(labelsJson) {
  return Object.keys(labelsJson.stage.values);
}

// Snapshot items -> {columns, apps, types, total}. Columns follow labels.json stage order and are always all present.
// An item with no (or an unknown) stage goes to the first column. filters: {app, type}; empty means all.
export function groupBoard(items, labelsJson, filters = {}) {
  const order = stageOrder(labelsJson);
  const all = (items || []).filter((i) => i && (i.type || i.stage)).map((i) => ({
    number: i.number,
    title: i.title || '',
    url: i.url || '',
    state: i.state || 'open',
    updatedAt: i.updated_at || null,
    type: i.type || null,
    stage: i.stage || null,
    app: i.app || null,
    tier: i.tier === undefined ? null : i.tier,
    needsHuman: Boolean(i.needs_human),
    blocked: Boolean(i.blocked),
    proof: i.proof || null,
  }));
  const apps = [...new Set(all.map((i) => i.app).filter(Boolean))].sort();
  const types = [...new Set(all.map((i) => i.type).filter(Boolean))].sort();
  const shown = all.filter((i) => (!filters.app || i.app === filters.app) && (!filters.type || i.type === filters.type));
  const columns = order.map((stage) => ({
    stage,
    description: labelsJson.stage.values[stage],
    gate: GATE_STAGES.includes(stage),
    items: [],
    count: 0,
  }));
  const byStage = new Map(columns.map((c) => [c.stage, c]));
  for (const item of shown) (byStage.get(item.stage) || columns[0]).items.push(item);
  for (const col of columns) {
    col.items.sort((a, b) => b.number - a.number);
    col.count = col.items.length;
  }
  return { columns, apps, types, total: shown.length };
}

// Open items at stage ready-to-release -> {groups: [{app, items: [{number, title}]}], unassigned}. A release is per app.
export function readyByApp(items) {
  const byApp = new Map();
  const unassigned = [];
  for (const i of items || []) {
    if (!i || i.state === 'closed' || i.stage !== 'ready-to-release') continue;
    const item = { number: i.number, title: String(i.title || '') };
    if (i.app && APP_RE.test(i.app)) {
      if (!byApp.has(i.app)) byApp.set(i.app, []);
      byApp.get(i.app).push(item);
    } else unassigned.push(item);
  }
  const groups = [...byApp].map(([app, list]) => ({ app, items: list.sort((a, b) => a.number - b.number) }));
  return { groups: groups.sort((a, b) => a.app.localeCompare(b.app)), unassigned };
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

export const refKey = (ref) => `${ref.repo}#${ref.number}`;

// ---------- New request (the issue forms of the template) ----------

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

// ---------- Security, QA, runs, activity ----------

export const SEVERITIES = ['critical', 'high', 'medium', 'low'];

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

// "owner/name" from config.holdout_repo -> its GitHub URL, or '' when missing or malformed.
export const holdoutUrl = (repo) => (typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}` : '');

// ---------- Deployments ----------

export const RELEASE_WORKFLOW = 'factory-release.yml';
export const OPS_WORKFLOW = 'factory-ops.yml';
const APP_RE = /^[\w.-]{1,80}$/;

// ---------- Weekly report ----------

// Weekly report (the JSON object, or its text) -> {week, tiles: [{key, label, value, title, computable, note}]} or {error}.
// The report is shown as the report workflow wrote it: any metric it has becomes a tile, so new metrics need no change here.
// metrics may be an object keyed by name or a list of {name, ...}; each has value, numerator, denominator, note.
export function parseReport(text) {
  let r = text;
  if (typeof text === 'string') {
    try {
      r = JSON.parse(text);
    } catch (e) {
      return { error: 'The report file is not valid JSON.' };
    }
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

// Events -> JSON lines text (oldest first, one object per line, trailing newline).
export const toJsonLines = (events) => [...events].reverse().map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : '');

// ---------- Items and runs ----------

// Types that skip the spec stage (labels.json: bug starts at bugfix, vuln and pentest at fix).
export const NO_SPEC_TYPES = ['bug', 'vuln', 'pentest'];
export const hasSpecStage = (type) => !NO_SPEC_TYPES.includes(type);


// Run title "... #12 ..." -> 12, else null.
export function runItemNumber(title) {
  const m = /(?:^|[^\w&])#([1-9]\d{0,8})\b/.exec(String(title || ''));
  return m ? Number(m[1]) : null;
}

// rows: summarizeRun results. Skipped runs are hidden unless showSkipped; workflow '' = all.
export function filterRuns(rows, { workflow = '', showSkipped = false } = {}) {
  return rows.filter((r) => (showSkipped || r.outcome !== 'skipped') && (!workflow || r.workflow === workflow));
}

// The /factory verb that starts the stage an item is stuck in again, or null when the engine has none for it.
// Same table as retryTarget in engine/actions/command/grammar.js (a test compares them). Fix types skip the spec.
export function retryTarget(stage, type) {
  const fix = !hasSpecStage(type);
  if (!fix && ['intake', 'spec-drafting', 'spec-review'].includes(stage)) return 'spec';
  if (!fix && stage === 'building') return 'build';
  if (fix && ['intake', 'fixing'].includes(stage)) return 'fix';
  return null;
}

export const PR_CHECKS_LABEL = { passing: 'Checks passing', failing: 'Checks failing', pending: 'Checks running', none: 'No checks', unknown: 'Checks unknown' };
export const PR_STATE_LABEL = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };
