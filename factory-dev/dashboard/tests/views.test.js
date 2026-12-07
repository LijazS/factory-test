// Smoke tests for the write flows, using a tiny fake DOM (no browser, no jsdom).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GitHubError } from '../src/api.js';

class FakeNode {}
class FakeText extends FakeNode {
  constructor(text) { super(); this.text = text; }
}
class FakeEl extends FakeNode {
  constructor(tag) {
    super();
    this.tag = tag; this.attrs = {}; this.children = []; this.listeners = {}; this.className = ''; this.value = ''; this.hidden = false; this.open = false;
  }
  setAttribute(k, v) { this.attrs[k] = v; if (k === 'hidden') this.hidden = true; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  append(...kids) { this.children.push(...kids); }
  replaceChildren(...kids) { this.children = kids.flat(); }
  showModal() { this.open = true; }
  close() { this.open = false; }
  remove() { const p = this.parent; if (p) p.children = p.children.filter((c) => c !== this); }
  focus() {}
  set textContent(t) { this.children = [new FakeText(t)]; }
  get textContent() { return this.children.map((c) => (c instanceof FakeText ? c.text : c.textContent)).join(''); }
  async fire(type, event = {}) { for (const fn of this.listeners[type] || []) await fn({ preventDefault() {}, ...event }); }
}
const walk = (el, fn) => { fn(el); for (const c of el.children || []) if (c instanceof FakeEl) { c.parent = el; walk(c, fn); } };
const find = (root, pred) => { let hit = null; walk(root, (e) => { if (!hit && pred(e)) hit = e; }); return hit; };
const byTag = (root, tag, text) => find(root, (e) => e.tag === tag && (text === undefined || e.textContent === text));
const byId = (root, id) => find(root, (e) => e.attrs.id === id);

const body = new FakeEl('body');
globalThis.Node = FakeNode;
globalThis.document = {
  createElement: (t) => new FakeEl(t),
  createTextNode: (t) => new FakeText(t),
  getElementById: () => null,
  body,
};
globalThis.location = { hash: '' };

const { newRequestView, activityView, runsView } = await import('../src/views.js');
const { prButtons } = await import('../src/actions.js');

const config = { owner: 'acme', repo: 'factory', title: 'F' };
const openDialog = () => find(body, (e) => e.tag === 'dialog');
const dialogForm = () => byTag(openDialog(), 'form');

test('new request: validates, asks for confirmation, then creates the issue', async () => {
  const calls = [];
  const ctx = { config, api: { createIssue: async (repo, issue) => { calls.push({ repo, issue }); return { number: 77 }; } }, rerender() {} };
  const view = newRequestView(ctx);
  const form = byTag(view, 'form');

  await form.fire('submit');
  assert.equal(openDialog(), null, 'nothing is sent or confirmed while the form is invalid');
  const problems = find(view, (e) => e.attrs.role === 'alert');
  assert.equal(problems.hidden, false);
  assert.match(problems.textContent, /Title is required/);

  const set = async (id, value) => { const el = byId(view, id); el.value = value; await el.fire('input'); };
  await set('req-title', 'Add CSV export');
  await set('req-app', 'shop');
  await set('req-problem', 'Ops need CSV');
  await set('req-acceptance', 'A button');
  await form.fire('submit');
  assert.equal(calls.length, 0, 'the confirmation comes first');
  assert.ok(openDialog() && openDialog().open);

  await dialogForm().fire('submit');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].repo, 'acme/factory');
  assert.equal(calls[0].issue.title, 'Add CSV export');
  assert.deepEqual(calls[0].issue.labels, ['type:feature', 'stage:intake']);
  assert.match(calls[0].issue.body, /### App\n\nshop/);
  assert.equal(openDialog(), null, 'dialog closes on success');
  assert.equal(location.hash, '#/item/77');
});

test('a failed write keeps the dialog open and shows the API message', async () => {
  const ctx = { config, api: { comment: async () => { throw new GitHubError(403, 'GitHub refused this (403). GitHub said: Resource not accessible.'); } }, rerender() {} };
  const entry = { ref: { repo: 'acme/shop', number: 5 }, raw: {}, summary: { state: 'open' } };
  const buttons = prButtons(ctx, entry, 'code');
  const revise = byTag(buttons, 'button', 'Revise');
  assert.ok(byTag(buttons, 'button', 'Approve') && byTag(buttons, 'button', 'Merge'));
  await revise.fire('click');

  await dialogForm().fire('submit'); // no text yet
  assert.match(find(openDialog(), (e) => e.attrs.role === 'alert').textContent, /required/);

  const area = byTag(openDialog(), 'textarea');
  area.value = 'use a queue';
  await dialogForm().fire('submit');
  const err = find(openDialog(), (e) => e.attrs.role === 'alert');
  assert.equal(err.hidden, false);
  assert.match(err.textContent, /Resource not accessible/);
  assert.ok(openDialog().open, 'dialog stays open so the person can read the error');
  openDialog().remove();
});

test('code PR Revise posts /factory revise to the PR in its own repo', async () => {
  const seen = [];
  const ctx = { config, api: { comment: async (...a) => { seen.push(a); return {}; } }, rerender() {} };
  const entry = { ref: { repo: 'acme/shop', number: 5 }, raw: {}, summary: { state: 'draft' } };
  await byTag(prButtons(ctx, entry, 'code'), 'button', 'Revise').fire('click');
  byTag(openDialog(), 'textarea').value = '  handle empty carts ';
  await dialogForm().fire('submit');
  assert.deepEqual(seen, [['acme/shop', 5, '/factory revise handle empty carts']]);
});

test('merged or errored PR entries get no action buttons', () => {
  const ctx = { config, api: {}, rerender() {} };
  assert.equal(prButtons(ctx, { ref: { repo: 'a/b', number: 1 }, raw: {}, summary: { state: 'merged' } }, 'spec'), null);
  assert.equal(prButtons(ctx, { ref: { repo: 'a/b', number: 1 }, error: 'No access' }, 'code'), null);
});

test('activity: missing factory-data branch gives a friendly empty state', async () => {
  const ctx = { config, api: { readFile: async () => null } };
  const view = await activityView(ctx);
  assert.match(view.textContent, /No activity yet/);
});

test('activity: events are listed as text, newest first', async () => {
  const line = (o) => JSON.stringify(o);
  const ctx = { config, api: { readFile: async (repo, path, ref) => {
    assert.equal(repo, 'acme/factory'); assert.equal(ref, 'factory-data');
    return path.endsWith(new Date().toISOString().slice(0, 7) + '.jsonl')
      ? [line({ ts: '2026-12-01T10:00:00Z', issue: 4, event: 'spec-ready' }), line({ ts: '2026-12-02T10:00:00Z', issue: 4, event: '<img src=x onerror=alert(1)>' }), 'garbage'].join('\n')
      : null;
  } } };
  const view = await activityView(ctx);
  const rows = []; walk(view, (e) => { if (e.tag === 'tr') rows.push(e); });
  assert.ok(rows.length >= 2);
  assert.match(view.textContent, /<img src=x onerror=alert\(1\)>/); // shown as text, never parsed as HTML
  assert.equal(find(view, (e) => e.tag === 'img'), null);
  assert.match(view.textContent, /1 line in the log could not be read/);
});

test('runs: lists factory runs, or says there are none', async () => {
  const run = { id: 1, path: '.github/workflows/factory-spec.yml', display_title: '/factory spec', status: 'completed', conclusion: 'failure', actor: { login: 'eve' }, html_url: 'https://github.com/acme/factory/actions/runs/1' };
  const view = await runsView({ config, api: { listRuns: async () => [run] } });
  assert.match(view.textContent, /factory-spec/);
  assert.match(view.textContent, /failure/);
  assert.match((await runsView({ config, api: { listRuns: async () => [] } })).textContent, /No factory runs yet/);
});

test('security view: empty state, and findings render as text with "—" placeholders', async () => {
  const { securityView, qaView } = await import('../src/views.js');
  const empty = await securityView({ config, api: { readFile: async () => null }, rerender() {} });
  assert.match(empty.textContent, /No findings yet/);
  assert.match(empty.textContent, /Trivy image scans/);
  const text = JSON.stringify({ findings: { a: { fingerprint: 'a', tool: 'osv-scanner', severity: 'high', title: '<img onerror=x>', repo: 'acme/shop', package: 'lodash', installed_version: '1', fixed_version: '2', status: 'open', issue: 9 } } });
  const view = await securityView({ config, api: { readFile: async () => text }, rerender() {} });
  assert.match(view.textContent, /<img onerror=x>/);
  assert.match(view.textContent, /lodash@1/);
  assert.match(find(view, (e) => e.attrs.id === 'sec-counts').textContent, /high: 1/);
  assert.ok(find(view, (e) => e.tag === 'a' && e.attrs.href === '#/item/9'));

  const comments = [{ user: { type: 'Bot' }, body: '<!-- factory:status -->\n<!-- factory:meta {"code_prs":[5]} -->' }];
  const qa = await qaView({ config: { ...config, holdout_repo: 'acme/holdout' }, rerender() {}, api: {
    getAll: async (p) => (p.includes('/comments') ? comments : [{ number: 1, title: 'x' }]),
    get: async (p) => (p.includes('check-runs') ? { check_runs: [] } : { number: 5, title: 'pr', state: 'open', html_url: 'https://github.com/acme/factory/pull/5', head: { sha: 'abc' } }),
  } });
  assert.match(qa.textContent, /not run/);
  assert.ok(find(qa, (e) => e.tag === 'a' && e.attrs.href === 'https://github.com/acme/holdout'));
});

// ---------- proof ----------

const { boardView, itemView } = await import('../src/views.js');
const { readFileSync } = await import('node:fs');
const labels = JSON.parse(readFileSync(new URL('../labels.json', import.meta.url), 'utf8'));
const statusComment = (meta) => ({ user: { type: 'Bot' }, body: `<!-- factory:status -->\nReady.\n<!-- factory:meta ${JSON.stringify(meta)} -->` });

test('board: a card shows "proof n/m" when the status meta has proof, and not otherwise', async () => {
  const issues = [
    { number: 1, title: 'With proof', labels: [{ name: 'type:feature' }, { name: 'stage:code-review' }] },
    { number: 2, title: 'Plain', labels: [{ name: 'type:feature' }, { name: 'stage:code-review' }] },
    { number: 3, title: 'Broken', labels: [{ name: 'type:feature' }, { name: 'stage:ready-to-release' }] },
    { number: 4, title: 'Early', labels: [{ name: 'type:feature' }, { name: 'stage:intake' }] },
  ];
  const asked = [];
  const metas = { 1: { proof: { pr: 'acme/shop#5', checks_passed: 3, checks_total: 4 } }, 2: {} };
  const api = { getAll: async (path) => {
    if (path.includes('/comments')) {
      const n = Number(/issues\/(\d+)\/comments/.exec(path)[1]);
      asked.push(n);
      if (n === 3) throw new Error('boom');
      return [statusComment(metas[n])];
    }
    return issues;
  } };
  const view = await boardView({ config, api, labels, filters: {}, rerender() {} });
  const cards = {};
  walk(view, (e) => { if (e.tag === 'a' && e.className === 'item') cards[e.attrs.href] = e.textContent; });
  assert.match(cards['#/item/1'], /proof 3\/4/);
  assert.doesNotMatch(cards['#/item/2'], /proof/);
  assert.doesNotMatch(cards['#/item/3'], /proof/);
  assert.doesNotMatch(cards['#/item/4'], /proof/);
  assert.deepEqual(asked.sort(), [1, 2, 3], 'only items in code-review and ready-to-release are read');
  const chip = find(view, (e) => e.tag === 'span' && e.textContent === 'proof 3/4');
  assert.match(chip.className, /\bbad\b/);
});

test('work item page shows the proof block from the code PR body through the safe renderer', async () => {
  const body = 'Intro\n<!-- factory:proof -->\n## Proof\n\n- `repro_check`: **passed**. <img src=x onerror=alert(1)>\n- <!-- proof:review -->Factory review: approve\n<!-- /factory:proof -->\nPart of #7';
  const api = {
    getAll: async (path) => (path.includes('/comments') ? [statusComment({ prs: ['acme/shop#5'] })] : []),
    get: async (path) => {
      if (path.endsWith('/issues/7')) return { number: 7, title: 'Coupons', state: 'open', html_url: 'https://github.com/acme/factory/issues/7', labels: [{ name: 'type:feature' }, { name: 'stage:code-review' }], user: { login: 'ann' }, body: 'req' };
      if (path.includes('check-runs')) return { check_runs: [] };
      return { number: 5, title: 'Coupons PR', state: 'open', html_url: 'https://github.com/acme/shop/pull/5', head: { sha: 'abc' }, body };
    },
  };
  const view = await itemView({ config, api, labels, filters: {}, rerender() {} }, 7);
  const panelOf = find(view, (e) => e.tag === 'h2' && e.textContent === 'Proof');
  assert.ok(panelOf, 'a Proof panel exists');
  const md = find(panelOf.parent.parent, (e) => e.className === 'md');
  assert.match(md.innerHTML, /<h2>Proof<\/h2>/);
  assert.match(md.innerHTML, /<strong>passed<\/strong>/);
  assert.match(md.innerHTML, /Factory review: approve/);
  assert.ok(!md.innerHTML.includes('<img') && !md.innerHTML.includes('proof:review') && !md.innerHTML.includes('Part of #7'));

  // no block in the PR body: no panel
  const plain = { ...api, get: async (path) => { const v = await api.get(path); return v.head ? { ...v, body: 'just text' } : v; } };
  const none = await itemView({ config, api: plain, labels, filters: {}, rerender() {} }, 7);
  assert.equal(find(none, (e) => e.tag === 'h2' && e.textContent === 'Proof'), null);
});

// ---------- Dashboard v3 ----------

test('deployments: release confirm lists the items and dispatches factory-release with app and issues', async () => {
  const { deploymentsView } = await import('../src/views.js');
  const dispatched = [];
  const api = {
    listIssuesByLabel: async () => [{ number: 3, title: 'Add <b>CSV</b>', state: 'open', labels: [{ name: 'stage:ready-to-release' }, { name: 'app:shop' }] }],
    listRuns: async () => [], listDir: async () => [], defaultBranch: async () => 'main',
    dispatchWorkflow: async (...a) => { dispatched.push(a); return null; },
  };
  const view = await deploymentsView({ config, api, rerender() {} });
  assert.match(view.textContent, /Add <b>CSV<\/b>/); // text, not HTML
  assert.match(view.textContent, /No release or ops run is waiting/);
  assert.match(view.textContent, /No runbooks listed/);
  await byTag(view, 'button', 'Release').fire('click');
  assert.match(openDialog().textContent, /#3 Add/);
  assert.equal(dispatched.length, 0, 'nothing is sent before the confirm');
  await dialogForm().fire('submit');
  assert.deepEqual(dispatched, [['acme/factory', 'factory-release.yml', 'main', { app: 'shop', issues: '3' }]]);
});

test('deployments: pending approvals approve and reject with a comment; runbook run needs a reason', async () => {
  const { deploymentsView } = await import('../src/views.js');
  const reviews = []; const dispatched = [];
  const api = {
    listIssuesByLabel: async () => [],
    listRuns: async () => [{ id: 44, path: '.github/workflows/factory-release.yml', status: 'waiting', display_title: 'Release shop', html_url: 'https://github.com/acme/factory/actions/runs/44' }],
    pendingDeployments: async () => [{ environment: { id: 7, name: 'production' }, current_user_can_approve: true }],
    listDir: async (repo, path) => (path === 'releases' ? [{ type: 'dir', name: 'shop' }] : [{ type: 'file', name: 'release-20261201-1000.json' }]),
    readFile: async () => JSON.stringify({ version: 'release-20261201-1000', items: [3], approved_by: ['ann'], created_at: '2026-12-01T10:00:00Z', notes: '<script>x</script>' }),
    defaultBranch: async () => 'main',
    reviewPendingDeployments: async (...a) => { reviews.push(a); return []; },
    dispatchWorkflow: async (...a) => { dispatched.push(a); return null; },
  };
  const ctx = { config: { ...config, runbooks: [{ name: 'restart-api', description: 'Restart pods' }] }, api, rerender() {} };
  const view = await deploymentsView(ctx);
  assert.match(view.textContent, /production/);
  assert.match(view.textContent, /release-20261201-1000/);
  assert.equal(find(view, (e) => e.tag === 'script'), null);

  await byTag(view, 'button', 'Reject').fire('click');
  await dialogForm().fire('submit'); // comment required for reject
  assert.match(find(openDialog(), (e) => e.attrs.role === 'alert').textContent, /required/);
  byTag(openDialog(), 'textarea').value = 'wrong build';
  await dialogForm().fire('submit');
  assert.deepEqual(reviews[0], ['acme/factory', 44, { environmentIds: [7], state: 'rejected', comment: 'wrong build' }]);

  await byTag(view, 'button', 'Approve').fire('click');
  await dialogForm().fire('submit');
  assert.equal(reviews[1][2].state, 'approved');

  await byTag(view, 'button', 'Run').fire('click');
  await dialogForm().fire('submit');
  assert.equal(dispatched.length, 0, 'a reason is required');
  byTag(openDialog(), 'textarea').value = 'pods stuck';
  byId(openDialog(), 'rb-issue').value = '42';
  await dialogForm().fire('submit');
  assert.deepEqual(dispatched, [['acme/factory', 'factory-ops.yml', 'main', { runbook: 'restart-api', reason: 'pods stuck', issue: '42' }]]);
});

test('home: latest weekly report tiles carry numerator/denominator in title and a note when not computable', async () => {
  const { boardView } = await import('../src/views.js');
  const api = {
    getAll: async () => [], listDir: async () => [{ type: 'file', name: '2026-W48.json' }, { type: 'file', name: '2026-W49.json' }],
    readFile: async (repo, path) => {
      assert.equal(path, 'reports/2026-W49.json');
      return JSON.stringify({ week: '2026-W49', metrics: { merge_rate: { value: 0.5, numerator: 1, denominator: 2 }, rework_rate: { value: null, note: '<i>no PRs</i>' } } });
    },
  };
  const labels = { stage: { values: { intake: 'x' } } };
  const view = await boardView({ config, api, labels, filters: { app: '', type: '' }, rerender() {} });
  const tile = find(view, (e) => e.className === 'metric');
  assert.equal(tile.attrs.title, '1 / 2');
  assert.match(view.textContent, /Weekly report 2026-W49/);
  assert.match(view.textContent, /Not computable: <i>no PRs<\/i>/);
  assert.equal(find(view, (e) => e.tag === 'i'), null);
});

const M_FIRST_MONTH = () => '2026-12'; // the range starts in 2026-12; the month read first is the only one with data

test('activity: date range filters the table and Export downloads JSON lines from a Blob', async () => {
  const lines = [{ ts: '2026-12-01T10:00:00Z', issue: 1, event: 'old' }, { ts: '2026-12-03T10:00:00Z', issue: 2, event: 'new' }].map((o) => JSON.stringify(o)).join('\n');
  const ctx = { config, api: { readFile: async (r, path) => (path === `activity/${M_FIRST_MONTH()}.jsonl` ? lines : null) }, rerender() {}, actRange: { from: '2026-12-02', to: '' } };
  const blobs = []; const clicks = [];
  globalThis.Blob = class { constructor(parts, opts) { blobs.push({ text: parts.join(''), opts }); } };
  globalThis.URL.createObjectURL = () => 'blob:x';
  globalThis.URL.revokeObjectURL = () => {};
  const view = await activityView(ctx);
  const orig = document.body.append.bind(document.body);
  document.body.append = (a) => { if (a.tag === 'a') a.click = () => clicks.push(a.attrs); orig(a); };
  assert.match(view.textContent, /new/);
  assert.doesNotMatch(view.textContent, /\bold\b/);
  await byTag(view, 'button', 'Export JSON lines').fire('click');
  assert.equal(blobs.length, 1);
  assert.deepEqual(blobs[0].text.trim().split('\n').map((l) => JSON.parse(l).event), ['new']);
  document.body.append = orig;
  assert.equal(clicks[0].download, 'activity-2026-12-02-now.jsonl');
});
