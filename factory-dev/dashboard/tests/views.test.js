// Views read only the snapshot (ADR-041). A tiny fake DOM stands in for the browser (no jsdom, no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

class FakeNode {}
class FakeText extends FakeNode {
  constructor(text) { super(); this.text = text; }
}
const toKid = (k) => (k instanceof FakeNode ? k : new FakeText(String(k)));
class FakeEl extends FakeNode {
  constructor(tag) {
    super();
    this.tag = tag; this.attrs = {}; this.children = []; this.listeners = {}; this.className = ''; this.value = ''; this.hidden = false; this.open = false;
  }
  setAttribute(k, v) { this.attrs[k] = v; if (k === 'hidden') this.hidden = true; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  // Like the real DOM: anything that is not a node becomes text, so an array turns into "[object Object]".
  append(...kids) { this.children.push(...kids.map(toKid)); }
  replaceChildren(...kids) { this.children = kids.map(toKid); }
  showModal() { this.open = true; }
  close() { this.open = false; }
  remove() { const p = this.parent; if (p) p.children = p.children.filter((c) => c !== this); }
  focus() { globalThis.focused = this; }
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

const V = await import('../src/views.js');
const A = await import('../src/admin.js');
const labels = JSON.parse(readFileSync(new URL('../labels.json', import.meta.url), 'utf8'));

const snap = (over = {}) => ({
  version: 1, generated_at: '2026-12-10T09:00:00Z', schedule_minutes: 15,
  repo: { owner: 'acme', name: 'factory', default_branch: 'main', url: 'https://github.com/acme/factory' },
  stop: { stopped: false, value: '' },
  items: [
    { number: 12, title: 'Add CSV export', url: 'https://github.com/acme/factory/issues/12', state: 'open', type: 'feature', stage: 'spec-review', app: 'shop', tier: 1, needs_human: true, blocked: false, labels: ['type:feature'], prs: [{ repo: 'acme/factory', number: 5, role: 'spec' }], proof: { text: 'checks passing', kind: 'ok' } },
    { number: 13, title: 'Fix login', url: 'https://github.com/acme/factory/issues/13', state: 'open', type: 'bug', stage: 'building', app: 'shop', tier: 0, labels: [], prs: [] },
  ],
  pulls: [{ repo: 'acme/factory', number: 5, item: 12, role: 'spec', state: 'open', title: 'Spec', url: 'https://github.com/acme/factory/pull/5', checks: { state: 'passing', text: '3 of 3 passing' } }],
  runs: [{ id: 1, workflow: 'factory-build.yml', title: 'Build for #12', url: 'https://github.com/acme/factory/actions/runs/1', outcome: 'success', kind: 'ok', branch: 'main', actor: 'bot', created_at: '2026-12-10T08:00:00Z' }],
  waiting_runs: [], security: null, pentest: null, releases: [], report: null, receipts: null, activity: [], runbooks: [],
  settings: { found: false, path: 'factory.yml' }, engine: {}, ...over,
});
const ctx = (s = snap()) => ({ config: { owner: 'acme', repo: 'factory', title: 'F' }, labels, snap: s, filters: {}, rerender() {} });
const links = (root) => { const a = []; walk(root, (e) => { if (e.tag === 'a') a.push(e); }); return a; };
const hrefs = (root) => links(root).map((a) => a.attrs.href);

test('board: shows items by stage with the proof chip', () => {
  const v = V.boardView(ctx());
  assert.match(v.textContent, /Add CSV export/);
  assert.match(v.textContent, /checks passing/);
  assert.match(v.textContent, /2 work items/);
  assert.ok(hrefs(v).includes('#/item/12'));
});

test('board: an empty snapshot says so', () => {
  assert.match(V.boardView(ctx(snap({ items: [] }))).textContent, /No work items/);
});

test('item page: every action is an external link that opens safely', () => {
  const v = V.itemView(ctx(), 12);
  const external = links(v).filter((a) => /^https:\/\/github\.com/.test(a.attrs.href));
  assert.ok(external.length >= 3);
  for (const a of external) { assert.equal(a.attrs.target, '_blank'); assert.match(a.attrs.rel, /noopener/); }
  assert.ok(hrefs(v).includes('https://github.com/acme/factory/pull/5/files'));
  assert.ok(hrefs(v).includes('https://github.com/acme/factory/issues/12#issuecomment-new'));
});

test('item page: an unknown item is a friendly page', () => {
  assert.match(V.itemView(ctx(), 999).textContent, /not found/);
});

test('new request: a live link to the prefilled issue form', async () => {
  const v = V.newRequestView(ctx());
  assert.ok(v.textContent.length > 0);
  const typeIn = (id, value) => { const el = find(v, (e) => e.attrs.id === id); el.value = value; return el.fire('input'); };
  await typeIn('req-title', 'Add CSV export');
  for (const id of ['req-app', 'req-problem', 'req-acceptance']) if (find(v, (e) => e.attrs.id === id)) await typeIn(id, 'shop');
  const hit = links(v).find((a) => /issues\/new\?template=feature\.yml/.test(a.attrs.href || ''));
  assert.ok(hit, hrefs(v).join('\n'));
  assert.match(hit.attrs.rel, /noopener/);
});

test('runs: lists the runs and links to the run page', () => {
  const v = V.runsView(ctx());
  assert.match(v.textContent, /factory-build\.yml/);
  assert.ok(hrefs(v).includes('https://github.com/acme/factory/actions/runs/1'));
});

test('activity, security and qa views render without a network', () => {
  for (const view of [V.activityView, V.securityView, V.qaView, V.deploymentsView, V.pentestView]) {
    const node = view(ctx());
    assert.ok(node.textContent.length > 0, view.name);
  }
});

test('pen test view shows the summary and nothing else from the authorization', () => {
  const s = snap({ pentest: { authorization: { authorized: true, window_end: '2026-12-24T00:00:00Z', targets: 2, owner: 'Pat Owner', emergency_contact: 'sos@example.com' }, runs: [], index_updated_at: null } });
  const text = V.pentestView(ctx(s)).textContent;
  assert.match(text, /Authorized now\?/);
  assert.match(text, /2026-12-24/);
  assert.match(text, /2 targets/);
  assert.doesNotMatch(text, /Pat Owner|sos@example\.com/);
});

test('security view lists findings from the snapshot', () => {
  const s = snap({ security: { findings: [{ number: 3, title: 'XSS in search', url: 'https://github.com/acme/factory/issues/3', severity: 'high', status: 'open', tool: 'zap', app: 'shop', repo: 'acme/shop' }], updated_at: '2026-12-10T08:00:00Z' } });
  assert.match(V.securityView(ctx(s)).textContent, /XSS in search/);
});

test('security view shows counts only when the snapshot holds no titles', () => {
  const s = snap({ security: { titles_shown: false, counts: { critical: 1, high: 4, medium: 0, low: 2 }, findings: [], updated_at: '2026-12-10T08:00:00Z' } });
  const text = V.securityView(ctx(s)).textContent;
  assert.match(text, /high: 4/);
  assert.match(text, /Titles are not published/);
  assert.doesNotMatch(text, /No findings match/);
});

test('settings view does not show the raw factory.yml', () => {
  const s = snap({ settings: { found: true, path: 'factory.yml', show_finding_titles: false, identity: 'github-token', mode: 'standard', engine_ref: 'v1', apps: [], limits: {}, budgets: {} } });
  assert.doesNotMatch(A.settingsView(ctx(s)).textContent, /read-only/);
});

test('stop line: a running line links to the variables page; a stopped line shows a resume link', () => {
  const banner = new FakeEl('div'); const button = new FakeEl('a');
  A.updateStopLine(ctx(), { banner, button });
  assert.equal(button.attrs.href, 'https://github.com/acme/factory/settings/variables/actions');
  assert.equal(banner.hidden, true);
  const stopped = snap({ stop: { stopped: true, value: 'true' } });
  A.updateStopLine(ctx(stopped), { banner, button });
  assert.equal(button.hidden, true);
  assert.match(banner.textContent, /stopped/);
  assert.ok(hrefs(banner).includes('https://github.com/acme/factory/settings/variables/actions'));
});

test('settings and engine views render from the snapshot', () => {
  const s = snap({ settings: { found: true, path: 'factory.yml', show_finding_titles: false, identity: 'github-token', mode: 'standard', engine_ref: 'v1', apps: [{ name: 'shop', criticality: 'low', autonomy: 'ask', repos: ['acme/shop'] }], limits: {}, budgets: {} }, engine: { version: 'v1.2.0', upstream: 'acme/factory-engine', sync_prs: [] } });
  assert.ok(A.settingsView(ctx(s)).textContent.length > 0);
  assert.ok(A.engineView(ctx(s)).textContent.length > 0);
  assert.ok(A.setupView(ctx(s)).textContent.length > 0);
});

test('the dashboard source holds no token, sign-in or API call (ADR-041)', () => {
  const dir = new URL('../src/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.js'))) {
    const text = readFileSync(new URL(f, dir), 'utf8');
    assert.doesNotMatch(text, /api\.github\.com/, f);
    assert.doesNotMatch(text, /sessionStorage/, f);
    if (!['app.js', 'theme.js'].includes(f)) assert.doesNotMatch(text, /localStorage/, f); // only the theme choice is remembered
    assert.doesNotMatch(text, /Bearer |headers\s*:/, f);
    if (f !== 'app.js') assert.doesNotMatch(text, /\bfetch\(/, f);
  }
  const app = readFileSync(new URL('app.js', dir), 'utf8');
  for (const m of app.matchAll(/fetch\(([^)]*)\)/g)) assert.doesNotMatch(m[1], /https?:/, m[0]);
  assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /connect-src 'self'/);
});
