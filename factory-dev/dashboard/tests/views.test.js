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
