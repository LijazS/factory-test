'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const inv = require(path.join(__dirname, '..', 'bundles', 'investigate', 'investigate.js'));

const config = {
  apps: [{ name: 'shop', repos: [{ name: 'acme/shop' }, { name: 'acme/api' }] }, { name: 'docs', repos: [{ name: 'acme/docs' }] }],
  ops: { runbooks: [
    { name: 'restart-api', description: 'Restart the API', repo: 'acme/infra', workflow: 'restart.yml' },
    { name: 'rollback-shop', repo: 'acme/infra', workflow: 'rollback.yml', environment: 'prod-ops' },
  ] },
};

test('runbookList gives name, description and environment (default production-ops)', () => {
  assert.deepStrictEqual(inv.runbookList(config), [
    { name: 'restart-api', description: 'Restart the API', environment: 'production-ops' },
    { name: 'rollback-shop', description: '', environment: 'prod-ops' },
  ]);
  assert.deepStrictEqual(inv.runbookList({}), []);
});

test('appsFor follows the app label, else every app', () => {
  assert.deepStrictEqual(inv.appsFor(config, ['incident', 'app:docs']).map((a) => a.name), ['docs']);
  assert.deepStrictEqual(inv.appsFor(config, ['incident']).map((a) => a.name), ['shop', 'docs']);
  assert.deepStrictEqual(inv.appsFor(config, ['app:nope']).map((a) => a.name), ['shop', 'docs']);
  assert.deepStrictEqual(inv.reposOf(inv.appsFor(config, ['app:shop'])), ['acme/shop', 'acme/api']);
});

const good = (over = {}) => ({
  status: 'success',
  summary: 's',
  outputs: { analysis: 'Likely the release.', evidence: [{ source: 'release r1', detail: 'Shipped before the report.' }], runbooks: ['rollback-shop', 'restart-api'], ...over },
});

test('renderComment shows analysis, evidence and the runbooks that exist, and says nothing was run', () => {
  const text = inv.renderComment(good(), config, 'https://x/run/1');
  assert.ok(text.startsWith(inv.MARKER));
  assert.match(text, /Likely the release\./);
  assert.match(text, /- \*\*release r1\*\*: Shipped before the report\./);
  assert.match(text, /- `rollback-shop` \(approval in environment `prod-ops`\)/);
  assert.match(text, /- `restart-api`: Restart the API \(approval in environment `production-ops`\)/);
  assert.match(text, /Nothing was run/);
  assert.match(text, /\[Run\]\(https:\/\/x\/run\/1\)/);
});

test('renderComment drops a name that is not in config and says so when none is left', () => {
  const text = inv.renderComment(good({ runbooks: ['drop-database'] }), config, '');
  assert.ok(!text.includes('drop-database'));
  assert.match(text, /None fits\./);
  assert.ok(!text.includes('Nothing was run'));
});

test('renderComment for a run that could not finish lists the questions; mentions are muted', () => {
  const text = inv.renderComment({ status: 'needs_human', summary: 'No text in the issue.', questions: ['What failed? cc @bob'] }, config, '');
  assert.match(text, /could not finish\. No text in the issue\./);
  assert.match(text, /- What failed\? cc @​bob/);
  assert.match(inv.renderComment(null, config, ''), /No result was produced/);
  assert.ok(!inv.renderComment(good({ analysis: 'ping @ana' }), config, '').includes('@ana'));
});

// ---- collectFacts against a fake API ----

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
function fakeGitHub({ files, pulls, runs, failRepo }) {
  const notFound = () => Object.assign(new Error('Not Found'), { status: 404 });
  return {
    rest: {
      repos: {
        getContent: async ({ path: p }) => {
          if (p === 'releases/shop') return { data: Object.keys(files).map((name) => ({ name })) };
          if (p.startsWith('releases/shop/')) return { data: { content: b64(files[p.split('/').pop()]) } };
          throw notFound();
        },
      },
      pulls: { list: async ({ owner, repo }) => { if (`${owner}/${repo}` === failRepo) throw new Error('forbidden'); return { data: pulls[`${owner}/${repo}`] || [] }; } },
      actions: { listWorkflowRunsForRepo: async ({ owner, repo }) => ({ data: { workflow_runs: runs[`${owner}/${repo}`] || [] } }) },
    },
  };
}
const warnings = [];
const core = { warning: (m) => warnings.push(m) };
const context = { repo: { owner: 'acme', repo: 'factory' } };

test('collectFacts reads the newest releases, merged factory PRs and failed runs of the app', async () => {
  const files = {};
  for (let i = 1; i <= 7; i++) files[`release-2026120${i}-1000.json`] = { version: `release-2026120${i}-1000`, app: 'shop', created_at: `2026-12-0${i}T10:00:00Z`, items: [i], prs: [], approved_by: [], notes: 'long' };
  const github = fakeGitHub({
    files,
    pulls: {
      'acme/shop': [
        { number: 1, title: 'a', merged_at: '2026-12-05T00:00:00Z', head: { ref: 'factory/1-a' }, html_url: 'u1' },
        { number: 2, title: 'human', merged_at: '2026-12-06T00:00:00Z', head: { ref: 'feature/x' }, html_url: 'u2' },
        { number: 3, title: 'closed', merged_at: null, head: { ref: 'factory/3-c' }, html_url: 'u3' },
      ],
      'acme/api': [{ number: 9, title: 'b', merged_at: '2026-12-07T00:00:00Z', head: { ref: 'factory/9-b' }, html_url: 'u9' }],
    },
    runs: { 'acme/shop': [{ name: 'deploy', head_branch: 'main', created_at: '2026-12-07T10:00:00Z', html_url: 'r1' }] },
  });
  const facts = await inv.collectFacts({ github, context, core, config, labels: ['app:shop'] });
  assert.deepStrictEqual(facts.releases.map((r) => r.version), ['release-20261207-1000', 'release-20261206-1000', 'release-20261205-1000', 'release-20261204-1000', 'release-20261203-1000']);
  assert.ok(!('notes' in facts.releases[0]));
  assert.deepStrictEqual(facts.merged_prs.map((p) => [p.repo, p.number]), [['acme/api', 9], ['acme/shop', 1]]);
  assert.deepStrictEqual(facts.failed_runs, [{ repo: 'acme/shop', name: 'deploy', branch: 'main', created_at: '2026-12-07T10:00:00Z', url: 'r1' }]);
});

test('collectFacts: no factory-data branch gives no releases; an unreadable repo is skipped with a warning', async () => {
  warnings.length = 0;
  const github = fakeGitHub({ files: {}, pulls: { 'acme/api': [{ number: 9, title: 'b', merged_at: '2026-12-07T00:00:00Z', head: { ref: 'factory/9-b' }, html_url: 'u9' }] }, runs: {}, failRepo: 'acme/shop' });
  github.rest.repos.getContent = async () => { throw Object.assign(new Error('Not Found'), { status: 404 }); };
  const facts = await inv.collectFacts({ github, context, core, config, labels: ['app:shop'] });
  assert.deepStrictEqual(facts.releases, []);
  assert.deepStrictEqual(facts.merged_prs.map((p) => p.number), [9]);
  assert.match(warnings.join(), /Could not read acme\/shop: forbidden/);
});
