// Dashboard v4 (CONTRACTS.md sections 35 to 38): sign-in helpers, setup, settings, engine, stop the line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Auth from '../src/auth.js';
import * as A from '../src/admin-model.js';
import { parseRoute } from '../src/model.js';
import { createApi, GitHubError } from '../src/api.js';

// ---------- fake DOM (same idea as views.test.js) ----------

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
  focus() {}
  set innerHTML(html) { this.children = [new FakeText(html)]; }
  set textContent(t) { this.children = [new FakeText(t)]; }
  get textContent() { return this.children.map((c) => (c instanceof FakeText ? c.text : c.textContent)).join(''); }
  async fire(type, event = {}) { for (const fn of this.listeners[type] || []) await fn({ preventDefault() {}, ...event }); }
}
const walk = (el, fn) => { fn(el); for (const c of el.children || []) if (c instanceof FakeEl) { c.parent = el; walk(c, fn); } };
const find = (root, pred) => { let hit = null; walk(root, (e) => { if (!hit && pred(e)) hit = e; }); return hit; };
const byTag = (root, tag, text) => find(root, (e) => e.tag === tag && (text === undefined || e.textContent === text));
const body = new FakeEl('body');
globalThis.Node = FakeNode;
globalThis.document = { createElement: (t) => new FakeEl(t), createTextNode: (t) => new FakeText(t), getElementById: () => null, body };
const { setupView, settingsView, engineView, updateStopLine } = await import('../src/admin.js');
const openDialog = () => find(body, (e) => e.tag === 'dialog');

const config = { owner: 'acme', repo: 'factory', title: 'F', engine_upstream: 'lumen/factory-engine' };

// ---------- sign-in ----------

test('authConfig needs a usable helper URL and a client id', () => {
  assert.deepEqual(Auth.authConfig({ auth_helper_url: 'https://h.example/token', client_id: 'Iv1.abc' }), { helperUrl: 'https://h.example/token', clientId: 'Iv1.abc' });
  assert.ok(Auth.authConfig({ auth_helper_url: 'http://localhost:8787/', client_id: 'x' }));
  for (const bad of [null, {}, { client_id: 'x' }, { auth_helper_url: 'https://h.example' }, { auth_helper_url: 'http://h.example', client_id: 'x' },
    { auth_helper_url: 'nope', client_id: 'x' }, { auth_helper_url: 'https://u:p@h.example', client_id: 'x' }, { auth_helper_url: 'https://h.example', client_id: 'a b' }, { auth_helper_url: 5, client_id: 'x' }]) {
    assert.equal(Auth.authConfig(bad), null);
  }
});

test('newState is random hex and authorizeUrl carries only client_id and state', () => {
  const s = Auth.newState(() => Uint8Array.from({ length: 16 }, (_, i) => i * 16));
  assert.match(s, /^[0-9a-f]{32}$/);
  assert.notEqual(Auth.newState(), Auth.newState());
  const url = new URL(Auth.authorizeUrl('Iv1.abc', 'st ate'));
  assert.equal(url.origin + url.pathname, 'https://github.com/login/oauth/authorize');
  assert.deepEqual([...url.searchParams.keys()].sort(), ['client_id', 'state']);
  assert.equal(url.searchParams.get('state'), 'st ate');
});

test('parseReturn and checkReturn', () => {
  assert.equal(Auth.parseReturn(''), null);
  assert.equal(Auth.parseReturn('?owner=a&repo=b'), null);
  const ret = Auth.parseReturn('?owner=a&code=c0de&state=s1&repo=b');
  assert.deepEqual(ret, { code: 'c0de', state: 's1', error: '', rest: '?owner=a&repo=b' });
  assert.equal(Auth.parseReturn('?code=c&state=s').rest, '');
  assert.equal(Auth.checkReturn(ret, 's1'), '');
  assert.match(Auth.checkReturn(ret, 'other'), /state did not match/);
  assert.match(Auth.checkReturn(ret, ''), /state did not match/);
  assert.match(Auth.checkReturn({ ...ret, state: '' }, 's1'), /state did not match/);
  assert.match(Auth.checkReturn(Auth.parseReturn('?error=access_denied&state=s1'), 's1'), /cancelled/);
  assert.match(Auth.checkReturn(Auth.parseReturn('?error=other'), 's1'), /did not complete/);
});

test('exchangeCode sends the code only to the helper and returns the token', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ access_token: 'ghu_t' }) }; };
  assert.equal(await Auth.exchangeCode('https://h.example/', 'c0de', fetchImpl), 'ghu_t');
  assert.equal(calls[0].url, 'https://h.example/');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.credentials, 'omit');
  assert.deepEqual(JSON.parse(calls[0].init.body), { code: 'c0de' });
  assert.equal(calls[0].init.headers.Authorization, undefined);
});

test('exchangeCode errors have safe, short messages', async () => {
  const fail = (status, json) => async () => ({ ok: false, status, json: async () => { if (json === undefined) throw new Error('not json'); return json; } });
  await assert.rejects(Auth.exchangeCode('https://h.example/', 'c', fail(400, { error: 'invalid_code' })), /used twice or expired/);
  await assert.rejects(Auth.exchangeCode('https://h.example/', 'c', fail(403, { error: 'forbidden' })), /does not accept this dashboard/);
  await assert.rejects(Auth.exchangeCode('https://h.example/', 'c', fail(502, undefined)), /answered 502/);
  await assert.rejects(Auth.exchangeCode('https://h.example/', 'c', async () => ({ ok: true, status: 200, json: async () => ({}) })), /answered 200/);
  const down = Auth.exchangeCode('https://h.example/', 'secretcode', async () => { throw new TypeError('Failed to fetch secretcode'); });
  await assert.rejects(down, (e) => /Could not reach/.test(e.message) && !e.message.includes('secretcode'));
});

// ---------- pure admin parts ----------

test('routes for the v4 pages', () => {
  for (const v of ['setup', 'settings', 'engine']) assert.deepEqual(parseRoute(`#/${v}`), { view: v });
});

test('setup run helpers', () => {
  assert.equal(A.pickSetupRun([]), null);
  assert.equal(A.pickSetupRun([{ id: 2 }, { id: 1 }]).id, 2);
  assert.equal(A.runState({ status: 'completed', conclusion: 'failure' }), 'completed: failure');
  assert.equal(A.runState({ status: 'in_progress' }), 'in progress');
  assert.deepEqual(A.setupArtifact([{ name: 'x' }, { name: 'setup-report', size_in_bytes: 120, expired: false }]), { found: true, expired: false, size: 120 });
  assert.equal(A.setupArtifact([]).found, false);
  assert.equal(A.setupArtifact([{ name: 'setup-report', expired: true }]).expired, true);
});

test('configBranchName is config/yyyymmdd-hhmm in UTC', () => {
  assert.equal(A.configBranchName(new Date('2026-12-07T09:05:59Z')), 'config/20261207-0905');
  assert.equal(A.configBranchName(new Date('2026-01-02T23:59:00Z')), 'config/20260102-2359');
});

test('checkConfigEdit', () => {
  assert.match(A.checkConfigEdit('a: 1\n', '  '), /empty/);
  assert.match(A.checkConfigEdit('a: 1\n', 'a: 1\n'), /Nothing changed/);
  assert.match(A.checkConfigEdit('a: 1\r\n', 'a: 1\n'), /Nothing changed/);
  assert.match(A.checkConfigEdit('a', 'x'.repeat(A.MAX_CONFIG_CHARS + 1)), /too large/);
  assert.equal(A.checkConfigEdit('a: 1\n', 'a: 2\n'), '');
});

test('version helpers', () => {
  assert.equal(A.compareVersions('v1.4.0', '1.5.0'), -1);
  assert.equal(A.compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(A.compareVersions('v2.0.0', '2.0.0'), 0);
  assert.equal(A.compareVersions('1.0.0-rc1', '1.0.0'), -1);
  assert.equal(A.compareVersions('1.0.0', '1.0.0-rc1'), 1);
  assert.equal(A.compareVersions('1.0.0-rc1', '1.0.0-rc2'), -1);
  assert.equal(A.compareVersions('main', '1.0.0'), null);
  assert.equal(A.versionFromFile('\n  v1.4.0 \nignored'), 'v1.4.0');
  assert.equal(A.versionFromFile(null), '');
  assert.equal(A.engineStatus('v1.4.0', 'v1.5.0'), 'behind');
  assert.equal(A.engineStatus('v1.5.0', 'v1.5.0'), 'current');
  assert.equal(A.engineStatus('v1.6.0', 'v1.5.0'), 'ahead');
  assert.equal(A.engineStatus('', 'v1.5.0'), 'unknown');
  assert.equal(A.upstreamFrom({ engine_upstream: 'a/b' }), 'a/b');
  assert.equal(A.upstreamFrom({ engine_upstream: 'a/b/c' }), '');
  assert.equal(A.upstreamFrom({}), '');
});

test('pickSyncPrs matches sync-engine by title or branch', () => {
  const prs = [{ number: 1, title: 'Sync engine to v1.5.0', head: { ref: 'x' } }, { number: 2, title: 'Fix', head: { ref: 'sync-engine/v1.5.0' } }, { number: 3, title: 'Other', head: { ref: 'feat' } }, null];
  assert.deepEqual(A.pickSyncPrs(prs).map((p) => p.number), [1, 2]);
  assert.deepEqual(A.pickSyncPrs(null), []);
});

// ---------- api ----------

function res(status, body) {
  return { status, ok: status >= 200 && status < 300, headers: { get: () => null }, json: async () => body, text: async () => (body === null || body === undefined ? '' : JSON.stringify(body)) };
}
const recorder = (...responses) => {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => { calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null }); return responses.length > 1 ? responses.shift() : responses[0]; } };
};

test('variables api: get returns null for 404, writes use the right verbs', async () => {
  const r = recorder(res(200, { name: 'FACTORY_STOP', value: 'x' }));
  assert.equal(await createApi({ token: 't', fetchImpl: r.fetchImpl }).getVariable('o/f', 'FACTORY_STOP'), 'x');
  assert.equal(r.calls[0].url, 'https://api.github.com/repos/o/f/actions/variables/FACTORY_STOP');
  assert.equal(await createApi({ token: 't', fetchImpl: recorder(res(404, {})).fetchImpl }).getVariable('o/f', 'FACTORY_STOP'), null);
  await assert.rejects(createApi({ token: 't', fetchImpl: recorder(res(403, {})).fetchImpl }).getVariable('o/f', 'FACTORY_STOP'), (e) => e.status === 403);

  const w = recorder(res(201, null), res(204, null), res(204, null));
  const api = createApi({ token: 't', fetchImpl: w.fetchImpl });
  await api.createVariable('o/f', 'FACTORY_STOP', 'v');
  await api.updateVariable('o/f', 'FACTORY_STOP', 'v2');
  await api.deleteVariable('o/f', 'FACTORY_STOP');
  assert.deepEqual(w.calls.map((c) => [c.method, c.url.replace('https://api.github.com/repos/o/f', '')]),
    [['POST', '/actions/variables'], ['PATCH', '/actions/variables/FACTORY_STOP'], ['DELETE', '/actions/variables/FACTORY_STOP']]);
  assert.deepEqual(w.calls[0].body, { name: 'FACTORY_STOP', value: 'v' });
  await assert.rejects(api.deleteVariable('o/f', 'bad name'), GitHubError);
});

test('branch, pull request, release and artifact calls', async () => {
  const sha = 'a'.repeat(40);
  const r = recorder(res(200, { object: { sha } }), res(201, {}), res(201, { number: 9 }), res(200, { artifacts: [{ name: 'setup-report' }] }), res(404, {}), res(200, [{ number: 1 }]));
  const api = createApi({ token: 't', fetchImpl: r.fetchImpl });
  assert.equal(await api.branchSha('o/f', 'main'), sha);
  await api.createBranch('o/f', 'config/20261207-0905', sha);
  await api.createPullRequest('o/f', { title: 't', head: 'config/x', base: 'main', body: 'b' });
  assert.equal((await api.listRunArtifacts('o/f', 5)).length, 1);
  assert.equal(await api.latestRelease('up/engine'), null);
  assert.equal((await api.listOpenPulls('o/f')).length, 1);
  assert.deepEqual(r.calls.map((c) => [c.method, c.url.replace('https://api.github.com', '')]), [
    ['GET', '/repos/o/f/git/ref/heads/main'], ['POST', '/repos/o/f/git/refs'], ['POST', '/repos/o/f/pulls'],
    ['GET', '/repos/o/f/actions/runs/5/artifacts?per_page=30'], ['GET', '/repos/up/engine/releases/latest'], ['GET', '/repos/o/f/pulls?state=open&per_page=50']]);
  assert.deepEqual(r.calls[1].body, { ref: 'refs/heads/config/20261207-0905', sha });
  await assert.rejects(api.createBranch('o/f', 'a..b', sha), GitHubError);
  await assert.rejects(api.createBranch('o/f', 'ok', 'short'), GitHubError);
});

// ---------- flows with a fake api ----------

const fakeApi = (over = {}) => {
  const calls = [];
  const rec = (name, value) => async (...a) => { calls.push([name, ...a]); return typeof value === 'function' ? value(...a) : value; };
  const api = {
    calls,
    defaultBranch: rec('defaultBranch', 'main'),
    branchSha: rec('branchSha', 'b'.repeat(40)),
    createBranch: rec('createBranch', {}),
    fileSha: rec('fileSha', 'blob1'),
    updateFile: rec('updateFile', {}),
    createPullRequest: rec('createPullRequest', { number: 12, html_url: 'https://github.com/acme/factory/pull/12' }),
    readFile: rec('readFile', (repo, path) => (path === 'VERSION' ? 'v1.4.0\n' : 'stacks:\n  node: {}\n')),
    latestRelease: rec('latestRelease', { tag_name: 'v1.5.0', html_url: 'https://github.com/lumen/factory-engine/releases/tag/v1.5.0', body: '## Permission changes\nnone', published_at: '2026-12-01T00:00:00Z' }),
    listOpenPulls: rec('listOpenPulls', [{ number: 4, title: 'sync-engine: v1.5.0', html_url: 'https://github.com/acme/factory/pull/4', head: { ref: 'sync-engine/v1.5.0' } }]),
    listWorkflowRuns: rec('listWorkflowRuns', []),
    listRunArtifacts: rec('listRunArtifacts', []),
    ...over,
  };
  return api;
};

test('proposeConfigChange branches from the default branch, commits there and opens a PR into it', async () => {
  const api = fakeApi();
  const pr = await A.proposeConfigChange(api, 'acme/factory', { text: 'a: 2\r\n', now: new Date('2026-12-07T09:05:00Z') });
  assert.equal(pr.number, 12);
  assert.deepEqual(api.calls.map((c) => c[0]), ['defaultBranch', 'branchSha', 'createBranch', 'fileSha', 'updateFile', 'createPullRequest']);
  assert.deepEqual(api.calls[2], ['createBranch', 'acme/factory', 'config/20261207-0905', 'b'.repeat(40)]);
  const [, , path, opts] = api.calls[4];
  assert.equal(path, 'factory.yml');
  assert.equal(opts.branch, 'config/20261207-0905');
  assert.equal(opts.content, 'a: 2\n');
  assert.equal(opts.sha, 'blob1');
  assert.equal(api.calls[5][2].base, 'main');
  assert.equal(api.calls.some((c) => c[0] === 'updateFile' && c[3].branch === 'main'), false);
});

test('proposeConfigChange stops at the first failure (nothing is committed)', async () => {
  const api = fakeApi({ createBranch: async () => { throw new GitHubError(422, 'Reference already exists'); } });
  await assert.rejects(A.proposeConfigChange(api, 'acme/factory', { text: 'a: 2\n' }), /already exists/);
  assert.equal(api.calls.some((c) => c[0] === 'updateFile'), false);
});

test('stopLineState: set, not set, and no access', async () => {
  const state = (api) => A.stopLineState(api, 'o/f');
  assert.deepEqual(await state({ getVariable: async () => 'halt' }), { access: true, stopped: true, value: 'halt' });
  assert.deepEqual(await state({ getVariable: async () => '' }), { access: true, stopped: false, value: '' });
  assert.deepEqual(await state({ getVariable: async () => null, probeVariables: async () => {} }), { access: true, stopped: false, value: '' });
  assert.equal((await state({ getVariable: async () => null, probeVariables: async () => { throw new GitHubError(404, 'x'); } })).access, false);
  assert.equal((await state({ getVariable: async () => { throw new GitHubError(403, 'x'); } })).access, false);
  await assert.rejects(state({ getVariable: async () => { throw new GitHubError(500, 'x'); } }), (e) => e.status === 500);
});

test('stopLine creates the variable, or updates it when it exists; resumeLine deletes', async () => {
  const calls = [];
  const api = { createVariable: async (...a) => { calls.push(['create', ...a]); }, updateVariable: async (...a) => { calls.push(['update', ...a]); }, deleteVariable: async (...a) => { calls.push(['delete', ...a]); } };
  await A.stopLine(api, 'o/f', new Date('2026-12-07T00:00:00Z'));
  assert.deepEqual(calls[0].slice(0, 3), ['create', 'o/f', 'FACTORY_STOP']);
  assert.match(calls[0][3], /2026-12-07/);
  const exists = { ...api, createVariable: async () => { throw new GitHubError(409, 'Already exists'); } };
  await A.stopLine(exists, 'o/f');
  assert.equal(calls[1][0], 'update');
  await assert.rejects(A.stopLine({ ...api, createVariable: async () => { throw new GitHubError(403, 'no'); } }, 'o/f'), (e) => e.status === 403);
  await A.resumeLine(api, 'o/f');
  assert.deepEqual(calls[2], ['delete', 'o/f', 'FACTORY_STOP']);
});

// ---------- screens ----------

test('Settings: shows factory.yml as text and the editor only opens a PR after confirm', async () => {
  const api = fakeApi();
  const view = await settingsView({ config, api, rerender() {} });
  const pre = byTag(view, 'pre');
  assert.match(pre.textContent, /stacks:/);
  const area = find(view, (e) => e.attrs.id === 'config-edit');
  const propose = byTag(view, 'button', 'Propose change');

  await propose.fire('click'); // unchanged
  assert.equal(openDialog(), null);
  assert.match(view.textContent, /Nothing changed/);

  area.value = 'stacks:\n  node: {}\nextra: true\n';
  await propose.fire('click');
  assert.ok(openDialog() && openDialog().open, 'confirm first');
  assert.equal(api.calls.some((c) => c[0] === 'createBranch'), false);
  assert.match(openDialog().textContent, /Nothing changes on main until the pull request is merged/);
  await byTag(openDialog(), 'form').fire('submit');
  assert.ok(api.calls.some((c) => c[0] === 'createPullRequest'));
  assert.equal(openDialog(), null);
  assert.match(view.textContent, /Pull request opened/);
});

test('Settings: a missing factory.yml shows a note and no editor', async () => {
  const view = await settingsView({ config, api: fakeApi({ readFile: async () => null }), rerender() {} });
  assert.match(view.textContent, /No factory\.yml/);
  assert.equal(find(view, (e) => e.attrs.id === 'config-edit'), null);
});

test('Engine: compares VERSION with the latest upstream release and lists sync-engine PRs', async () => {
  const api = fakeApi();
  const view = await engineView({ config, api, rerender() {} });
  const text = view.textContent;
  assert.match(text, /v1\.4\.0/);
  assert.match(text, /v1\.5\.0/);
  assert.match(text, /A newer engine release is available/);
  assert.match(text, /#4 sync-engine: v1\.5\.0/);
  assert.deepEqual(api.calls.find((c) => c[0] === 'latestRelease').slice(1), ['lumen/factory-engine']);
});

test('Engine: no upstream configured, or a failing release lookup, is explained', async () => {
  const none = await engineView({ config: { owner: 'acme', repo: 'factory' }, api: fakeApi(), rerender() {} });
  assert.match(none.textContent, /engine_upstream/);
  const bad = await engineView({ config, api: fakeApi({ latestRelease: async () => { throw new GitHubError(403, 'No permission to read releases') } }), rerender() {} });
  assert.match(bad.textContent, /No permission to read releases/);
});

test('Setup: no run explains how to start one; a run links to its summary and says why the report is not shown', async () => {
  const none = await setupView({ config, api: fakeApi(), rerender() {} });
  assert.match(none.textContent, /No factory-setup run found/);
  const noWorkflow = await setupView({ config, api: fakeApi({ listWorkflowRuns: async () => { throw new GitHubError(404, 'nf'); } }), rerender() {} });
  assert.match(noWorkflow.textContent, /No factory-setup run found/);
  const run = { id: 7, status: 'completed', conclusion: 'success', event: 'workflow_dispatch', created_at: '2026-12-06T10:00:00Z', html_url: 'https://github.com/acme/factory/actions/runs/7' };
  const view = await setupView({ config, api: fakeApi({ listWorkflowRuns: async () => [run], listRunArtifacts: async () => [{ name: 'setup-report', size_in_bytes: 900 }] }), rerender() {} });
  assert.match(view.textContent, /completed: success/);
  assert.match(view.textContent, /setup-report artifact \(900 bytes\)/);
  assert.match(view.textContent, /Why the checklist is not shown here/);
  const link = find(view, (e) => e.tag === 'a' && e.textContent === 'Open the run page');
  assert.equal(link.attrs.href, run.html_url);
});

test('updateStopLine: shows Stop when running, the banner and Resume when stopped, nothing without access', async () => {
  const mk = () => ({ banner: new FakeEl('div'), button: { hidden: true } });
  const api = (over) => fakeApi({ getVariable: async () => null, probeVariables: async () => {}, ...over });

  let els = mk();
  await updateStopLine({ config, api: api(), rerender() {} }, els);
  assert.equal(els.button.hidden, false);
  assert.equal(els.banner.hidden, true);

  els = mk();
  const stopped = api({ getVariable: async () => 'halt now', deleteVariable: async () => {} });
  await updateStopLine({ config, api: stopped, rerender() {} }, els);
  assert.equal(els.button.hidden, true);
  assert.equal(els.banner.hidden, false);
  assert.match(els.banner.textContent, /stopped/);
  assert.match(els.banner.textContent, /halt now/);
  await byTag(els.banner, 'button', 'Resume').fire('click');
  assert.ok(openDialog().open, 'resume asks first');
  openDialog().remove();

  els = mk();
  await updateStopLine({ config, api: api({ getVariable: async () => { throw new GitHubError(403, 'no'); } }), rerender() {} }, els);
  assert.equal(els.button.hidden, true);
  assert.equal(els.banner.hidden, true);

  els = mk();
  await updateStopLine({ config, api: api({ getVariable: async () => null, probeVariables: async () => { throw new GitHubError(404, 'no'); } }), rerender() {} }, els);
  assert.equal(els.button.hidden, true);
});

test('Stop button asks first, then sets the variable', async () => {
  const created = [];
  const els = { banner: new FakeEl('div'), button: { hidden: true } };
  const api = fakeApi({ getVariable: async () => null, probeVariables: async () => {}, createVariable: async (...a) => { created.push(a); } });
  await updateStopLine({ config, api, rerender() {} }, els);
  els.button.onclick();
  assert.ok(openDialog().open);
  assert.equal(created.length, 0);
  await byTag(openDialog(), 'form').fire('submit');
  assert.equal(created.length, 1);
  assert.equal(created[0][1], 'FACTORY_STOP');
});

test('configPath reads config_path, else factory.yml', () => {
  assert.equal(A.configPath({}), 'factory.yml');
  assert.equal(A.configPath(null), 'factory.yml');
  assert.equal(A.configPath({ config_path: 'factory-dev/dogfood/factory.yml' }), 'factory-dev/dogfood/factory.yml');
  for (const bad of ['../x.yml', '/etc/x.yml', 'a/../b.yml', 'factory.txt', 5, 'a b.yml']) assert.equal(A.configPath({ config_path: bad }), 'factory.yml');
});

test('Settings: reads the file at config_path and commits the change there', async () => {
  const asked = [];
  const api = fakeApi({ readFile: async (repo, path) => { asked.push(path); return 'a: 1\n'; } });
  const view = await settingsView({ config: { ...config, config_path: 'factory-dev/dogfood/factory.yml' }, api, rerender() {} });
  assert.deepEqual(asked, ['factory-dev/dogfood/factory.yml']);
  assert.match(view.textContent, /factory-dev\/dogfood\/factory\.yml on main/);
});

test('proposeConfigChange commits the file at the given path', async () => {
  const api = fakeApi();
  await A.proposeConfigChange(api, 'acme/factory', { text: 'a: 2\n', path: 'factory-dev/dogfood/factory.yml' });
  assert.equal(api.calls.find((c) => c[0] === 'updateFile')[2], 'factory-dev/dogfood/factory.yml');
  assert.equal(api.calls.find((c) => c[0] === 'fileSha')[2], 'factory-dev/dogfood/factory.yml');
});
