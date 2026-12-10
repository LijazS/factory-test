import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as H from '../src/handoff.js';

const grammar = createRequire(import.meta.url)('../../engine/actions/command/grammar.js');
const REPO = 'acme/factory';

test('every command the dashboard copies is accepted by the engine grammar', () => {
  const commands = [H.COMMANDS.spec(12), H.COMMANDS.build(12), H.COMMANDS.retry(12), H.COMMANDS.investigate(12), H.COMMANDS.qa(12), H.COMMANDS.revise(), H.COMMANDS.stop(), H.COMMANDS.resumeLine()];
  for (const c of commands) assert.equal(grammar.parse(c).kind, 'ok', c);
  assert.equal(grammar.parse(H.COMMANDS.spec(12)).arg, '12');
});

test('commands refuse anything but a positive whole issue number', () => {
  for (const bad of [0, -1, 1.5, 'x', '12; id', undefined, null]) assert.throws(() => H.COMMANDS.spec(bad), /Not a/, String(bad));
});

test('comment hand-off: opens the issue or pull request and copies the exact command (a comment cannot be pre-filled)', () => {
  const issue = H.commentHandoff({ repo: REPO, number: 12, command: H.COMMANDS.spec(12) });
  assert.equal(issue.href, 'https://github.com/acme/factory/issues/12#issuecomment-new');
  assert.equal(issue.copy, '/factory spec 12');
  assert.equal(issue.note, 'Copied: /factory spec 12 — paste it as a comment');
  const pr = H.commentHandoff({ repo: 'acme/shop', number: 5, kind: 'pull', command: H.COMMANDS.revise() });
  assert.equal(pr.href, 'https://github.com/acme/shop/pull/5#issuecomment-new');
  assert.equal(pr.copy, '/factory revise');
});

test('new order: issue form with title and field ids pre-filled and encoded', () => {
  const r = H.newOrderHandoff(REPO, 'feature', { title: 'Add CSV & more', app: 'shop', problem: 'Ops need "CSV"\nnow', priority: 'high', 'bad key': 'x' });
  const url = new URL(r.href);
  assert.equal(url.origin + url.pathname, 'https://github.com/acme/factory/issues/new');
  assert.equal(url.searchParams.get('template'), 'feature.yml');
  assert.equal(url.searchParams.get('title'), 'Add CSV & more');
  assert.equal(url.searchParams.get('app'), 'shop');
  assert.equal(url.searchParams.get('problem'), 'Ops need "CSV"\nnow');
  assert.equal(url.searchParams.has('bad key'), false);
  assert.equal(H.newOrderHandoff(REPO, 'bug', { title: 't' }).href.includes('template=bug.yml'), true);
  assert.throws(() => H.newOrderHandoff(REPO, 'chore', {}), /Not an order type/);
});

test('new order: a very long answer is shortened so the address stays usable, and the note says so', () => {
  const r = H.newOrderHandoff(REPO, 'feature', { title: 't', app: 'a', problem: '&'.repeat(1500), acceptance: '&'.repeat(1500), out_of_scope: '&'.repeat(1500), context: '&'.repeat(1500) });
  assert.ok(r.href.length <= H.MAX_URL, String(r.href.length));
  assert.match(r.note, /shortened/);
});

test('run workflow: the Run workflow page, and the values to type', () => {
  const r = H.runWorkflowHandoff(REPO, 'factory-release.yml', { app: 'shop', issues: '3,4' });
  assert.equal(r.href, 'https://github.com/acme/factory/actions/workflows/factory-release.yml');
  assert.match(r.note, /Run workflow.*app = shop, issues = 3,4/);
  assert.equal(H.runWorkflowHandoff(REPO, 'factory-pages.yml').note, 'On GitHub choose "Run workflow"');
  assert.throws(() => H.workflowUrl(REPO, '../x.yml'), /Not a workflow/);
  assert.throws(() => H.workflowUrl(REPO, 'x.yml?a=b'), /Not a workflow/);
});

test('pull request, spec edit, stop and resume links', () => {
  assert.equal(H.pullUrl('acme/shop', 5), 'https://github.com/acme/shop/pull/5');
  assert.equal(H.pullFilesUrl('acme/shop', 5), 'https://github.com/acme/shop/pull/5/files');
  assert.equal(H.editFileUrl(REPO, 'spec/12-add', 'specs/0012-add/spec.md'), 'https://github.com/acme/factory/edit/spec/12-add/specs/0012-add/spec.md');
  assert.throws(() => H.editFileUrl(REPO, 'main', '../x'), /Not a file/);
  assert.equal(H.stopHandoff(REPO).href, 'https://github.com/acme/factory/settings/variables/actions');
  assert.match(H.stopHandoff(REPO).note, /FACTORY_STOP/);
  assert.equal(H.stopHandoff(REPO).command, '/factory stop');
  assert.equal(H.resumeHandoff(REPO).command, '/factory resume-line');
});

test('a malformed repository never becomes a link', () => {
  for (const bad of ['', 'acme', 'acme/../x', '../x/y', 'a b/c', 'https://evil/x', 'acme/x/y', undefined]) {
    assert.throws(() => H.issueUrl(bad, 1), /Not a repository/, String(bad));
  }
});
