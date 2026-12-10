// Dashboard v3 (CONTRACTS.md section 33): pure parts in model.js and the new api calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/model.js';
import { createApi, GitHubError } from '../src/api.js';

const issue = (number, labels, extra = {}) => ({ number, title: `T${number}`, state: 'open', labels: labels.map((name) => ({ name })), ...extra });

test('parseRoute: deployments with and without app', () => {
  assert.deepEqual(M.parseRoute('#/deployments'), { view: 'deployments', app: '' });
  assert.deepEqual(M.parseRoute('#/deployments?app=shop'), { view: 'deployments', app: 'shop' });
  assert.deepEqual(M.parseRoute('#/security?app=x'), { view: 'security', app: 'x' });
});

test('readyByApp groups open ready-to-release items by app and reports items without an app', () => {
  const r = M.readyByApp([
    issue(5, ['stage:ready-to-release', 'app:shop']), issue(3, ['stage:ready-to-release', 'app:shop']),
    issue(7, ['stage:ready-to-release', 'app:api']), issue(8, ['stage:ready-to-release']),
    issue(9, ['stage:released', 'app:shop']), issue(10, ['stage:ready-to-release', 'app:shop'], { state: 'closed' }),
    issue(11, ['stage:ready-to-release', 'app:shop'], { pull_request: {} }),
  ]);
  assert.deepEqual(r.groups.map((g) => [g.app, g.items.map((i) => i.number)]), [['api', [7]], ['shop', [3, 5]]]);
  assert.deepEqual(r.unassigned.map((i) => i.number), [8]);
});

test('releaseInputs and opsInputs validate', () => {
  assert.deepEqual(M.releaseInputs('shop', [{ number: 3 }, { number: 5 }]), { app: 'shop', issues: '3,5' });
  assert.throws(() => M.releaseInputs('shop', []), /at least one/);
  assert.throws(() => M.releaseInputs('../x', [1]), /app name/);
  assert.deepEqual(M.opsInputs('restart-api', ' db slow ', ''), { runbook: 'restart-api', reason: 'db slow' });
  assert.deepEqual(M.opsInputs('restart-api', 'x', '#42'), { runbook: 'restart-api', reason: 'x', issue: '42' });
  assert.throws(() => M.opsInputs('restart-api', '  ', ''), /reason/);
  assert.throws(() => M.opsInputs('restart-api', 'x', 'abc'), /number/);
});

test('runbooksFrom keeps only well-formed entries', () => {
  assert.deepEqual(M.runbooksFrom({ runbooks: [{ name: 'a', description: 'd' }, { name: '' }, null, { description: 'no name' }, { name: 'b' }] }),
    [{ name: 'a', description: 'd' }, { name: 'b', description: '' }]);
  assert.deepEqual(M.runbooksFrom({}), []);
  assert.deepEqual(M.runbooksFrom({ runbooks: 'x' }), []);
});

test('isWaitingRun only matches waiting release and ops runs', () => {
  const run = (path, status) => ({ path: `.github/workflows/${path}`, status });
  assert.ok(M.isWaitingRun(run('factory-release.yml', 'waiting')));
  assert.ok(M.isWaitingRun(run('factory-ops.yml@refs/heads/main', 'waiting')));
  assert.ok(!M.isWaitingRun(run('factory-release.yml', 'completed')));
  assert.ok(!M.isWaitingRun(run('factory-spec.yml', 'waiting')));
});

test('summarizePending, parseRelease and newestJson', () => {
  assert.deepEqual(M.summarizePending({ environment: { id: 7, name: 'production' }, current_user_can_approve: true }), { id: 7, name: 'production', canApprove: true });
  const r = M.parseRelease(JSON.stringify({ version: 'release-20261201-1000', items: [3, { number: 5 }, 'x'], approved_by: ['ann', 'bo'], created_at: '2026-12-01T10:00:00Z', run_url: 'https://github.com/a/b/actions/runs/1', notes: '# n' }));
  assert.deepEqual(r.items, [3, 5]);
  assert.equal(r.approvedBy, 'ann, bo');
  assert.ok(M.parseRelease('nope').error);
  assert.ok(M.parseRelease('[]').error);
  const names = M.newestJson([{ type: 'file', name: 'a.json' }, { type: 'file', name: 'c.json' }, { type: 'dir', name: 'z.json' }, { type: 'file', name: 'b.md' }, { type: 'file', name: 'b.json' }], 2);
  assert.deepEqual(names, ['c.json', 'b.json']);
});

test('newestReport picks the highest week', () => {
  const files = ['2026-W48.json', '2026-W49.json', '2025-W52.json', 'notes.md'].map((name) => ({ type: 'file', name }));
  assert.equal(M.newestReport(files), '2026-W49.json');
  assert.equal(M.newestReport([]), null);
});

test('parseReport: value, numerator/denominator title, and not-computable notes', () => {
  const r = M.parseReport(JSON.stringify({ week: '2026-W49', metrics: {
    spec_acceptance: { value: 0.8333333, numerator: 5, denominator: 6 },
    median_time_to_fix: { value: null, numerator: null, denominator: 0, note: 'no vulnerabilities fixed' },
  } }));
  assert.equal(r.week, '2026-W49');
  const [a, b] = r.tiles;
  assert.deepEqual([a.label, a.value, a.title, a.computable], ['spec acceptance', '0.83', '5 / 6', true]);
  assert.deepEqual([b.value, b.computable, b.note], ['—', false, 'no vulnerabilities fixed']);
  assert.match(b.title, /\? \/ 0 · no vulnerabilities fixed/);
  assert.equal(M.parseReport(JSON.stringify({ metrics: [{ name: 'x', value: 1 }] })).tiles[0].key, 'x');
  assert.ok(M.parseReport('{').error);
  assert.ok(M.parseReport('{}').error);
});

test('filterActivity, activityMonthsFor and toJsonLines', () => {
  const ev = [{ ts: '2026-12-03T10:00:00Z', event: 'c' }, { ts: '2026-12-02T23:59:00Z', event: 'b' }, { ts: '2026-11-30T01:00:00Z', event: 'a' }, { event: 'no-ts' }];
  assert.equal(M.filterActivity(ev, {}).length, 4);
  assert.deepEqual(M.filterActivity(ev, { from: '2026-12-02', to: '2026-12-02' }).map((e) => e.event), ['b']);
  assert.deepEqual(M.filterActivity(ev, { from: '2026-12-01' }).map((e) => e.event), ['c', 'b']);
  assert.deepEqual(M.filterActivity(ev, { to: '2026-11-30' }).map((e) => e.event), ['a']);
  assert.equal(M.filterActivity(ev, { from: 'garbage' }).length, 4);
  const now = new Date('2026-12-07T00:00:00Z');
  assert.deepEqual(M.activityMonthsFor({}, now), ['2026-12', '2026-11']);
  assert.deepEqual(M.activityMonthsFor({ from: '2026-10-15' }, now), ['2026-12', '2026-11', '2026-10']);
  assert.deepEqual(M.activityMonthsFor({ from: '2026-10-15', to: '2026-11-02' }, now), ['2026-11', '2026-10']);
  assert.equal(M.toJsonLines([]), '');
  const text = M.toJsonLines(ev.slice(0, 2));
  assert.equal(text.endsWith('\n'), true);
  assert.deepEqual(text.trim().split('\n').map((l) => JSON.parse(l).event), ['b', 'c']); // oldest first
});

// ---------- api ----------

function res(status, body) {
  return { status, ok: status >= 200 && status < 300, headers: { get: () => null }, json: async () => body, text: async () => (body === null ? '' : JSON.stringify(body)) };
}
const recorder = (...responses) => {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => { calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null }); return responses.shift() || responses[0] || res(200, {}); } };
};

test('reviewPendingDeployments posts environment_ids, state and comment', async () => {
  const r = recorder(res(200, []));
  const api = createApi({ token: 't', fetchImpl: r.fetchImpl });
  await api.reviewPendingDeployments('o/f', 12, { environmentIds: [3], state: 'approved', comment: 'ok' });
  assert.equal(r.calls[0].url, 'https://api.github.com/repos/o/f/actions/runs/12/pending_deployments');
  assert.equal(r.calls[0].method, 'POST');
  assert.deepEqual(r.calls[0].body, { environment_ids: [3], state: 'approved', comment: 'ok' });
  await assert.rejects(api.reviewPendingDeployments('o/f', 12, { environmentIds: [3], state: 'maybe' }), GitHubError);
  await assert.rejects(api.reviewPendingDeployments('o/f', 12, { environmentIds: [], state: 'rejected' }), GitHubError);
  await assert.rejects(api.reviewPendingDeployments('o/f', 0, { environmentIds: [1], state: 'rejected' }), GitHubError);
  assert.equal(r.calls.length, 1);
});

test('pendingDeployments reads the run endpoint; listDir returns [] for a missing folder or a file', async () => {
  const r = recorder(res(200, [{ environment: { id: 1 } }]));
  assert.equal((await createApi({ token: 't', fetchImpl: r.fetchImpl }).pendingDeployments('o/f', 9)).length, 1);
  assert.equal(r.calls[0].url, 'https://api.github.com/repos/o/f/actions/runs/9/pending_deployments');
  const missing = createApi({ token: 't', fetchImpl: recorder(res(404, { message: 'Not Found' })).fetchImpl });
  assert.deepEqual(await missing.listDir('o/f', 'releases/shop', 'factory-data'), []);
  const r2 = recorder(res(200, [{ name: 'a.json', type: 'file' }]));
  const api2 = createApi({ token: 't', fetchImpl: r2.fetchImpl });
  assert.equal((await api2.listDir('o/f', 'releases/shop', 'factory-data')).length, 1);
  assert.equal(r2.calls[0].url, 'https://api.github.com/repos/o/f/contents/releases/shop?ref=factory-data');
  const file = createApi({ token: 't', fetchImpl: recorder(res(200, { name: 'x' })).fetchImpl });
  assert.deepEqual(await file.listDir('o/f', 'reports', 'factory-data'), []);
  const denied = createApi({ token: 't', fetchImpl: recorder(res(500, {})).fetchImpl });
  await assert.rejects(denied.listDir('o/f', 'reports', 'factory-data'), GitHubError);
});
