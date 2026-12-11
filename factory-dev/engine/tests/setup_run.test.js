'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const setup = require(path.join(__dirname, '..', 'actions', 'setup', 'setup.js'));
const labelsJson = require(path.join(__dirname, '..', 'labels.json'));

const REPO = { owner: 'acme', repo: 'factory' };
const b64 = (s) => ({ encoding: 'base64', content: Buffer.from(s).toString('base64'), sha: 'filesha' });
const httpError = (status, message = 'x') => Object.assign(new Error(message), { status });

// A small fake of the octokit calls setup.js makes. `state` says what exists; `writes` records every change.
function fake(state = {}) {
  const writes = [];
  const s = {
    labels: [], hasDataBranch: false, pages: null, pagesError: 0, rulesets: [], rulesetsError: 0, files: {}, openPrs: [],
    installed: [{ full_name: 'acme/web', language: 'JavaScript' }, { full_name: 'acme/factory' }, { full_name: 'acme/old', archived: true }],
    repoFiles: { 'acme/web': ['package.json', 'package-lock.json', 'src'] },
    packageJson: JSON.stringify({ scripts: { test: 'jest' } }),
    ...state,
  };
  const github = {
    paginate: async (fn, params) => fn(params),
    request: async (route, params) => {
      if (route === 'GET /repos/{owner}/{repo}/pages') {
        if (s.pagesError) throw httpError(s.pagesError);
        if (!s.pages) throw httpError(404);
        return { data: s.pages };
      }
      if (route.startsWith('POST /repos/{owner}/{repo}/pages') || route.startsWith('PUT /repos/{owner}/{repo}/pages')) {
        writes.push([route, params.build_type]);
        if (s.pagesWriteError) throw httpError(s.pagesWriteError, 'Resource not accessible');
        return { data: {} };
      }
      if (route === 'GET /repos/{owner}/{repo}/rulesets') {
        if (s.rulesetsError) throw httpError(s.rulesetsError);
        return { data: s.rulesets };
      }
      if (route === 'POST /repos/{owner}/{repo}/rulesets') {
        writes.push(['ruleset', params.name]);
        return { data: {} };
      }
      throw new Error(`unexpected ${route}`);
    },
    rest: {
      repos: {
        get: async () => ({ data: { default_branch: 'main', private: s.private } }),
        getBranch: async () => ({ data: { commit: { sha: 'head1' } } }),
        getContent: async ({ owner, repo, path: p, ref }) => {
          if (p === '') {
            const files = s.repoFiles[`${owner}/${repo}`];
            if (!files) throw httpError(404);
            return { data: files.map((name) => ({ name })) };
          }
          if (p === 'package.json') return { data: b64(s.packageJson) };
          const key = ref && ref !== 'main' ? `${ref}:${p}` : p;
          if (s.files[key] === undefined) throw httpError(404);
          return { data: b64(s.files[key]) };
        },
        createOrUpdateFileContents: async (a) => { writes.push(['file', a.branch, a.path, Buffer.from(a.content, 'base64').toString()]); return { data: {} }; },
      },
      issues: {
        listLabelsForRepo: async () => s.labels.map((name) => ({ name })),
        createLabel: async (l) => { writes.push(['label', l.name]); return { data: {} }; },
      },
      git: {
        getRef: async () => { if (!s.hasDataBranch) throw httpError(404); return { data: {} }; },
        createRef: async (a) => { writes.push(['ref', a.ref]); return { data: {} }; },
        createBlob: async () => ({ data: { sha: 'b' } }),
        createTree: async () => ({ data: { sha: 't' } }),
        createCommit: async () => ({ data: { sha: 'c' } }),
        getCommit: async () => ({ data: { tree: { sha: 't' } } }),
        updateRef: async () => ({ data: {} }),
      },
      pulls: {
        list: async () => ({ data: s.openPrs }),
        create: async (a) => { writes.push(['pr', a.head, a.base, a.draft]); return { data: { number: 7, html_url: 'https://pr/7' } }; },
      },
      apps: { listReposAccessibleToInstallation: async () => s.installed },
    },
  };
  return { github, writes, state: s };
}

const ENV = { HAS_ANTHROPIC_API_KEY: 'true' };
const item = (report, id) => report.items.find((i) => i.id === id);
const go = (f, env = {}) => setup.run({ github: f.github, repo: REPO, env: { ...ENV, ...env }, now: '2026-12-07T00:00:00Z' });

test('check mode changes nothing and reports every missing piece', async () => {
  const f = fake();
  const r = await go(f, { MODE: 'check' });
  assert.deepStrictEqual(f.writes, []);
  assert.strictEqual(r.mode, 'check');
  assert.strictEqual(item(r, 'labels').status, 'missing');
  assert.strictEqual(item(r, 'data-branch').status, 'missing');
  assert.strictEqual(item(r, 'pages').status, 'missing');
  assert.strictEqual(item(r, 'ruleset').status, 'missing');
  assert.strictEqual(item(r, 'codeowners').status, 'missing');
  assert.strictEqual(item(r, 'factory-yml').status, 'missing');
  assert.strictEqual(item(r, 'secret-FACTORY_APP_ID'), undefined, 'the App secrets are optional now');
  assert.strictEqual(item(r, 'secret-model').status, 'ok');
  assert.strictEqual(r.done, false);
});

test('apply mode creates labels, branch, Pages, ruleset and opens a draft PR from a side branch', async () => {
  const f = fake();
  const r = await go(f, { MODE: 'apply', ENGINE_REF: 'v1' });
  const names = f.writes.filter((w) => w[0] === 'label').map((w) => w[1]);
  const all = Object.keys(labelsJson.type.values).length + Object.keys(labelsJson.stage.values).length + Object.keys(labelsJson.source.values).length + Object.keys(labelsJson.overlay.values).length + Object.keys(labelsJson.override.values).length;
  assert.strictEqual(names.length, all);
  assert.ok(f.writes.some((w) => w[0] === 'ref' && w[1] === 'refs/heads/factory-data'));
  assert.ok(f.writes.some((w) => w[0] === 'POST /repos/{owner}/{repo}/pages' && w[1] === 'workflow'));
  assert.ok(f.writes.some((w) => w[0] === 'ruleset' && w[1] === 'factory-specs'));
  const file = f.writes.find((w) => w[0] === 'file');
  assert.strictEqual(file[1], 'setup/factory-yml');
  assert.match(file[3], /- name: acme\/web\n\s+stack: "node"\n\s+build: "npm ci"\n\s+test: "npm test"/);
  assert.ok(!file[3].includes('acme/factory\n') && !file[3].includes('acme/old'), 'the factory repo and archived repos are left out');
  const pr = f.writes.find((w) => w[0] === 'pr');
  assert.deepStrictEqual(pr.slice(1), ['setup/factory-yml', 'main', true]);
  assert.ok(f.writes.every((w) => w[0] !== 'file' || w[1] !== 'main'), 'never writes to the default branch');
  assert.strictEqual(item(r, 'factory-yml').status, 'changed');
  assert.strictEqual(item(r, 'factory-yml').url, 'https://pr/7');
  assert.strictEqual(item(r, 'labels').status, 'changed');
  assert.strictEqual(r.counts.failed, 0);
});

test('apply mode on a set-up repo changes nothing', async () => {
  const f = fake({
    labels: [...Object.keys(labelsJson.type.values).map((v) => `type:${v}`), ...Object.keys(labelsJson.stage.values).map((v) => `stage:${v}`),
      ...Object.keys(labelsJson.source.values).map((v) => `source:${v}`), ...Object.keys(labelsJson.overlay.values), ...Object.keys(labelsJson.override.values)],
    hasDataBranch: true, pages: { build_type: 'workflow', html_url: 'https://factory.acme.example/' },
    rulesets: [{ name: 'factory-specs' }],
    files: { 'factory.yml': 'version: 1', '.github/CODEOWNERS': '/specs/ @acme/approvers\n' },
  });
  const r = await go(f, { MODE: 'apply' });
  assert.deepStrictEqual(f.writes, []);
  assert.ok(r.items.every((i) => i.status === 'ok'), JSON.stringify(r.items.filter((i) => i.status !== 'ok')));
  assert.strictEqual(r.done, true);
  assert.strictEqual(item(r, 'pages').url, 'https://factory.acme.example/');
  assert.strictEqual(item(r, 'dashboard-domain').status, 'ok');
});

test('a github.io dashboard address gets a warn item that recommends a custom domain (ADR-039)', async () => {
  const f = fake({ hasDataBranch: true, pages: { build_type: 'workflow', html_url: 'https://acme.github.io/factory/' } });
  const r = await go(f, { MODE: 'check' });
  const domain = item(r, 'dashboard-domain');
  assert.strictEqual(domain.status, 'warn');
  assert.match(domain.detail, /acme\.github\.io/);
  assert.match(domain.fix, /Recommended, not required/);
  assert.match(domain.fix, /Custom domain/);
  assert.doesNotMatch(domain.fix, /DASHBOARD_ORIGIN|sign-in/);
});

test('a freshly enabled Pages site is on github.io, so setup warns; an unreadable or absent site gives no domain item', async () => {
  const applied = await go(fake(), { MODE: 'apply' });
  assert.strictEqual(item(applied, 'dashboard-domain').status, 'warn');
  assert.match(item(applied, 'dashboard-domain').detail, /acme\.github\.io/);
  const absent = await go(fake(), { MODE: 'check' });
  assert.strictEqual(item(absent, 'dashboard-domain'), undefined);
  const unreadable = await go(fake({ pagesError: 403 }), { MODE: 'check' });
  assert.strictEqual(item(unreadable, 'dashboard-domain'), undefined);
});

test('Pages needs the App permission, the ruleset needs the optional admin token; both end as warnings with a fix, not failures', async () => {
  const f = fake({ pagesError: 403, rulesetsError: 403 });
  const r = await go(f, { MODE: 'apply' });
  assert.strictEqual(item(r, 'pages').status, 'warn');
  assert.match(item(r, 'pages').fix, /Pages permission/);
  assert.doesNotMatch(item(r, 'pages').fix, /FACTORY_SETUP_TOKEN/);
  assert.strictEqual(item(r, 'ruleset').status, 'warn');
  assert.match(item(r, 'ruleset').fix, /FACTORY_SETUP_TOKEN/);
  assert.strictEqual(r.counts.failed, 0);
  f.state.pagesError = 0;
  f.state.pagesWriteError = 403;
  const again = await go(f, { MODE: 'apply' });
  assert.strictEqual(item(again, 'pages').status, 'warn');
  assert.match(item(again, 'pages').fix, /Pages permission/);
});

test('Pages is enabled with its own App token; the admin token is only used for the ruleset', async () => {
  const app = fake();
  const pages = fake();
  const admin = fake();
  const r = await setup.run({ github: app.github, pages: pages.github, admin: admin.github, repo: REPO, env: { ...ENV, MODE: 'apply' }, now: '2026-12-07T00:00:00Z' });
  assert.ok(pages.writes.some((w) => w[0] === 'POST /repos/{owner}/{repo}/pages' && w[1] === 'workflow'));
  assert.ok(![...app.writes, ...admin.writes].some((w) => String(w[0]).includes('/pages')));
  assert.ok(admin.writes.some((w) => w[0] === 'ruleset' && w[1] === 'factory-specs'));
  assert.ok(!app.writes.some((w) => w[0] === 'ruleset'));
  assert.strictEqual(item(r, 'pages').status, 'changed');
});

test('an open setup PR is reported, not opened twice', async () => {
  const f = fake({ openPrs: [{ number: 5, html_url: 'https://pr/5' }] });
  const r = await go(f, { MODE: 'apply' });
  assert.ok(!f.writes.some((w) => w[0] === 'pr' || w[0] === 'file'));
  assert.match(item(r, 'factory-yml').fix, /#5/);
});

test('a CODEOWNERS with the template placeholder is a warning', async () => {
  const f = fake({ files: { '.github/CODEOWNERS': '/specs/ @OWNER/spec-approvers\n' } });
  const r = await go(f, { MODE: 'check' });
  assert.strictEqual(item(r, 'codeowners').status, 'warn');
});

test('one failing step does not stop the others', async () => {
  const f = fake();
  f.github.rest.issues.listLabelsForRepo = async () => { throw httpError(500, 'boom'); };
  const r = await go(f, { MODE: 'check' });
  assert.strictEqual(item(r, 'labels').status, 'failed');
  assert.match(item(r, 'labels').detail, /boom/);
  assert.strictEqual(item(r, 'data-branch').status, 'missing');
  assert.strictEqual(r.counts.failed, 1);
});

test('an unknown mode is refused', async () => {
  await assert.rejects(go(fake(), { MODE: 'wipe' }), /mode must be one of/);
});

test('without any visible repo the draft lists the factory repo itself', async () => {
  const f = fake({ installed: [] });
  await go(f, { MODE: 'apply' });
  const file = f.writes.find((w) => w[0] === 'file');
  assert.match(file[3], /- name: acme\/factory/);
});

test('a private repository with a public Pages site is warned about loudly; private or unknown is handled', async () => {
  const site = { build_type: 'workflow', html_url: 'https://acme.github.io/factory/' };
  const pub = await go(fake({ private: true, hasDataBranch: true, pages: { ...site, public: true } }), { MODE: 'check' });
  assert.strictEqual(item(pub, 'pages-visibility').status, 'warn');
  assert.match(item(pub, 'pages-visibility').detail, /PUBLIC/);
  const priv = await go(fake({ private: true, hasDataBranch: true, pages: { ...site, public: false } }), { MODE: 'check' });
  assert.strictEqual(item(priv, 'pages-visibility').status, 'ok');
  const unknown = await go(fake({ private: true, hasDataBranch: true, pages: site }), { MODE: 'check' });
  assert.strictEqual(item(unknown, 'pages-visibility').status, 'warn');
  assert.match(item(unknown, 'pages-visibility').detail, /client must confirm/);
  const open = await go(fake({ hasDataBranch: true, pages: { ...site, public: true } }), { MODE: 'check' });
  assert.strictEqual(open.items.find((i) => i.id === 'pages-visibility'), undefined, 'a public repository has nothing to warn about');
});
