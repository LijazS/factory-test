'use strict';
// factory-setup, I/O part (CONTRACTS.md section 35). Run from engine-setup.yml through actions/github-script.
// Modes: apply (create what is missing) and check (report only). Never commits to the default branch: the draft
// factory.yml goes in a pull request. Each step is best effort: a step that cannot finish becomes a report item with
// how to fix it, and the other steps still run.

const fs = require('fs');
const path = require('path');
const plan = require('./plan.js');
const { loadLabels } = require('../set-status/set_status.js');
const { writeData } = require('../record-activity/record_activity.js');

const DATA_BRANCH = 'factory-data';
const SETUP_BRANCH = 'setup/factory-yml';
const MODES = ['apply', 'check'];

const status = (e) => (e && e.status) || 0;
const item = (id, title, st, detail = '', fix = '', url = '') => ({ id, title, status: st, detail, fix, ...(url ? { url } : {}) });
// ADR-038, ADR-040: the identity never has `administration`. Pages uses the identity's own token (PAGES_TOKEN; the App one has `pages: write`, minted in its own
// workflow step); only the ruleset needs the optional admin token.
const NEEDS_PAGES = 'This identity may lack the Pages permission (the built-in token might not be allowed to manage Pages, to verify; a client identity with the Pages permission is): set FACTORY_IDENTITY to client-app or client-token and run setup again, or do it by hand';
const NEEDS_ADMIN = 'Needs a token with repository administration, which neither the built-in token nor the factory App has. Add the optional secret FACTORY_SETUP_TOKEN (a fine-grained token with Administration write on this repo) and run setup again, or do it by hand';

// ---------- steps ----------

async function stepLabels({ github, repo, mode }) {
  const existing = (await github.paginate(github.rest.issues.listLabelsForRepo, { ...repo, per_page: 100 })).map((l) => l.name);
  const { create, present } = plan.planLabels(loadLabels(), existing);
  if (!create.length) return item('labels', 'Labels', 'ok', `${present} factory labels present`);
  if (mode === 'check') return item('labels', 'Labels', 'missing', `${create.length} missing: ${create.map((l) => l.name).join(', ')}`, 'Run factory-setup in apply mode.');
  for (const label of create) await github.rest.issues.createLabel({ ...repo, ...label });
  return item('labels', 'Labels', 'changed', `created ${create.length}, ${present} already there`);
}

async function stepDataBranch({ github, repo, mode }) {
  try {
    await github.rest.git.getRef({ ...repo, ref: `heads/${DATA_BRANCH}` });
    return item('data-branch', 'Branch factory-data', 'ok', 'exists');
  } catch (e) {
    if (status(e) !== 404) throw e;
  }
  if (mode === 'check') return item('data-branch', 'Branch factory-data', 'missing', 'does not exist', 'Run factory-setup in apply mode (the first activity record creates it too).');
  await writeData({
    github, repo, branch: DATA_BRANCH, message: 'Create the factory-data branch',
    build: async () => [{ path: 'README.md', content: 'Data written by the factory: activity log, receipts, findings, reports, onboarding. Do not edit by hand.\n' }],
  });
  return item('data-branch', 'Branch factory-data', 'changed', 'created');
}

// Pages item, plus (ADR-039) a dashboard-domain item once the address is known.
async function stepPages(ctx) {
  const { item: pagesItem, url } = await enablePages(ctx);
  const domain = plan.planDashboardDomain(url);
  return domain ? [pagesItem, domain] : [pagesItem];
}

// A private repository with a public Pages site publishes the dashboard snapshot (item and pull request titles, run names) to the internet.
// The Pages API field `public` says whether the site is reachable without access control; when it cannot be read, a person must confirm.
async function stepPagesVisibility({ pages, github, repo }) {
  const info = (await github.rest.repos.get(repo)).data;
  if (info.private !== true) return [];
  let site = null;
  try {
    site = (await pages.request('GET /repos/{owner}/{repo}/pages', repo)).data;
  } catch (e) {
    if (status(e) === 404) return [];
  }
  const fix = 'Settings, Pages, Visibility: Private (GitHub Enterprise Cloud), so only people with access to the repository can open the dashboard; or confirm that this audience may read it. Until then set dashboard.show_finding_titles to false (the default).';
  if (site && site.public === true) {
    return [item('pages-visibility', 'Pages visibility', 'warn', 'this repository is private but its GitHub Pages site is PUBLIC: anyone on the internet can read the dashboard snapshot (item, pull request and run titles)', fix)];
  }
  if (site && site.public === false) return [item('pages-visibility', 'Pages visibility', 'ok', 'the Pages site is private (access-controlled)')];
  return [item('pages-visibility', 'Pages visibility', 'warn', 'this repository is private and the factory cannot tell who can open its Pages site: the client must confirm Pages access control', fix)];
}

// Returns {item, url}: the Pages report item and the dashboard address when it is known.
async function enablePages({ pages, repo, mode }) {
  const fix = 'Settings, Pages, Source: GitHub Actions.';
  let site = null;
  try {
    site = (await pages.request('GET /repos/{owner}/{repo}/pages', repo)).data;
  } catch (e) {
    if (![404].includes(status(e))) return { item: item('pages', 'GitHub Pages', 'warn', `could not read the Pages settings (HTTP ${status(e) || 'error'})`, `${NEEDS_PAGES}: ${fix}`), url: '' };
  }
  const known = site && site.html_url ? site.html_url : '';
  if (site && site.build_type === 'workflow') return { item: item('pages', 'GitHub Pages', 'ok', site.html_url || 'enabled with GitHub Actions', '', site.html_url || ''), url: known };
  if (mode === 'check') return { item: item('pages', 'GitHub Pages', 'missing', site ? 'enabled, but not built from GitHub Actions' : 'not enabled', 'Run factory-setup in apply mode, or ' + fix), url: known };
  try {
    if (site) await pages.request('PUT /repos/{owner}/{repo}/pages', { ...repo, build_type: 'workflow' });
    else await pages.request('POST /repos/{owner}/{repo}/pages', { ...repo, build_type: 'workflow' });
    // A new Pages site starts on the shared address; a custom domain is set later by a person.
    return { item: item('pages', 'GitHub Pages', 'changed', 'enabled with GitHub Actions'), url: known || `https://${repo.owner.toLowerCase()}.github.io/${repo.repo}/` };
  } catch (e) {
    return { item: item('pages', 'GitHub Pages', 'warn', `could not enable Pages (HTTP ${status(e) || 'error'}: ${e.message})`, `${NEEDS_PAGES}: ${fix} Private-repo Pages needs GitHub Team or Enterprise.`), url: known };
  }
}

async function stepRuleset({ admin, repo, mode }) {
  const fix = 'Settings, Rules, New branch ruleset: target the default branch, require a pull request with "Require review from Code Owners".';
  let rulesets;
  try {
    rulesets = (await admin.request('GET /repos/{owner}/{repo}/rulesets', repo)).data;
  } catch (e) {
    return item('ruleset', 'Review rule for specs/', 'warn', `could not read rulesets (HTTP ${status(e) || 'error'})`, `${NEEDS_ADMIN}: ${fix}`);
  }
  if (rulesets.some((r) => r.name === plan.RULESET_NAME)) return item('ruleset', 'Review rule for specs/', 'ok', `ruleset ${plan.RULESET_NAME} exists`);
  if (mode === 'check') return item('ruleset', 'Review rule for specs/', 'missing', `no ruleset ${plan.RULESET_NAME}`, `Run factory-setup in apply mode, or ${fix}`);
  try {
    await admin.request('POST /repos/{owner}/{repo}/rulesets', { ...repo, ...plan.rulesetBody() });
    return item('ruleset', 'Review rule for specs/', 'changed', `created ruleset ${plan.RULESET_NAME} (code-owner review on the default branch)`);
  } catch (e) {
    return item('ruleset', 'Review rule for specs/', 'warn', `could not create the ruleset (HTTP ${status(e) || 'error'}: ${e.message})`, `${NEEDS_ADMIN}: ${fix}`);
  }
}

async function readFileText(github, repo, filePath, ref) {
  try {
    const res = await github.rest.repos.getContent({ ...repo, path: filePath, ...(ref ? { ref } : {}) });
    if (Array.isArray(res.data) || res.data.encoding !== 'base64') return null;
    return Buffer.from(res.data.content, 'base64').toString('utf8');
  } catch (e) {
    if (status(e) === 404) return null;
    throw e;
  }
}

async function stepCodeowners({ github, repo }) {
  for (const p of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) {
    const text = await readFileText(github, repo, p);
    if (text === null) continue;
    const fix = 'In CODEOWNERS add a line like "/specs/ @your-org/spec-approvers".';
    if (!plan.codeownersCoversSpecs(text)) return item('codeowners', 'CODEOWNERS for specs/', 'warn', `${p} has no entry for specs/`, fix);
    if (plan.codeownersHasPlaceholder(text)) return item('codeowners', 'CODEOWNERS for specs/', 'warn', `${p} still names the placeholder team @OWNER/...`, 'Replace OWNER/spec-approvers with your real team.');
    return item('codeowners', 'CODEOWNERS for specs/', 'ok', p);
  }
  return item('codeowners', 'CODEOWNERS for specs/', 'missing', 'no CODEOWNERS file', 'Add .github/CODEOWNERS with "/specs/ @your-org/spec-approvers" (the template has one).');
}

function stepSecrets({ env }) {
  const present = {};
  for (const s of plan.SECRETS) present[s.name] = env[`HAS_${s.name}`] === 'true';
  return plan.planSecrets(present);
}

async function listInstalled({ read, repo }) {
  try {
    return await read.paginate(read.rest.apps.listReposAccessibleToInstallation, { per_page: 100 });
  } catch (e) {
    // Not an installation token (no App): fall back to the owner's repos, then to nothing.
    try {
      return await read.paginate(read.rest.repos.listForOrg, { org: repo.owner, per_page: 100 });
    } catch (e2) {
      return [];
    }
  }
}

async function guessFor({ read, r }) {
  const [owner, name] = r.full_name.split('/');
  let files = [];
  let scripts = {};
  try {
    const root = (await read.rest.repos.getContent({ owner, repo: name, path: '' })).data;
    files = Array.isArray(root) ? root.map((f) => f.name) : [];
    if (files.includes('package.json')) {
      const text = await readFileText(read, { owner, repo: name }, 'package.json');
      try { scripts = (JSON.parse(text) || {}).scripts || {}; } catch (e) { scripts = {}; }
    }
  } catch (e) {
    files = []; // an unreadable repo is still listed, with the language only
  }
  return plan.guessStack({ language: r.language, files, scripts });
}

async function stepFactoryYml({ github, read, repo, mode, configPath, engineRef, defaultBranch }) {
  const title = `${configPath}`;
  if (await readFileText(github, repo, configPath, defaultBranch) !== null) return item('factory-yml', title, 'ok', 'present on the default branch');

  const open = await github.rest.pulls.list({ ...repo, state: 'open', head: `${repo.owner}:${SETUP_BRANCH}` });
  if (open.data.length) {
    const pr = open.data[0];
    return item('factory-yml', title, 'missing', `draft pull request #${pr.number} is open`, `Review and merge pull request #${pr.number}.`, pr.html_url);
  }
  if (mode === 'check') return item('factory-yml', title, 'missing', 'not found', 'Run factory-setup in apply mode: it opens a pull request with a draft.');

  const factoryRepo = `${repo.owner}/${repo.repo}`;
  let picked = plan.pickRepos(await listInstalled({ read, repo }), factoryRepo);
  const note = picked.length ? '' : ' No other repo was visible, so the draft lists this repo; replace it with your app repos.';
  if (!picked.length) picked = [{ full_name: factoryRepo, language: null }];
  const repos = [];
  for (const r of picked) repos.push({ name: r.full_name, stack: await guessFor({ read, r }) });
  const content = plan.draftFactoryYml({ repos, engineRef });

  const head = (await github.rest.repos.getBranch({ ...repo, branch: defaultBranch })).data.commit.sha;
  try {
    await github.rest.git.createRef({ ...repo, ref: `refs/heads/${SETUP_BRANCH}`, sha: head });
  } catch (e) {
    if (status(e) !== 422) throw e; // the branch is left from an earlier run: reuse it
  }
  let sha;
  try {
    sha = (await github.rest.repos.getContent({ ...repo, path: configPath, ref: SETUP_BRANCH })).data.sha;
  } catch (e) {
    if (status(e) !== 404) throw e;
  }
  await github.rest.repos.createOrUpdateFileContents({
    ...repo, path: configPath, branch: SETUP_BRANCH, message: `Add a draft ${configPath}`, content: Buffer.from(content, 'utf8').toString('base64'), ...(sha ? { sha } : {}),
  });
  const body = [
    `Draft \`${configPath}\` written by factory-setup. Detected from the repos the identity can see:`,
    '',
    ...repos.map((r) => `- \`${r.name}\`: ${r.stack.stack || 'stack not detected'}${r.stack.test ? `, test \`${r.stack.test}\`` : ', no test command found'}`),
    '',
    'Before merging, check build and test commands, merge repos that belong to one product into one app, and add staging URLs and bundles.',
    note.trim(),
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
  const pr = await github.rest.pulls.create({ ...repo, title: `Add a draft ${configPath}`, head: SETUP_BRANCH, base: defaultBranch, body, draft: true });
  return item('factory-yml', title, 'changed', `opened draft pull request #${pr.data.number} with ${repos.length} repo(s)`, `Review and merge pull request #${pr.data.number}.`, pr.data.html_url);
}

// ---------- main ----------

async function run({ github, read, admin, pages, repo, env, now = new Date().toISOString() }) {
  const mode = String(env.MODE || 'apply').trim();
  if (!MODES.includes(mode)) throw new Error(`mode must be one of ${MODES.join(', ')}, got "${mode}"`);
  const configPath = env.CONFIG_PATH || 'factory.yml';
  const engineRef = env.ENGINE_REF || 'v1';
  const defaultBranch = (await github.rest.repos.get(repo)).data.default_branch;
  const ctx = { github, read: read || github, admin: admin || github, pages: pages || github, repo, mode, env, configPath, engineRef, defaultBranch };

  const items = [];
  async function step(id, title, fn) {
    try {
      const out = await fn(ctx);
      items.push(...(Array.isArray(out) ? out : [out]));
    } catch (e) {
      items.push(item(id, title, 'failed', `${e.message}${status(e) ? ` (HTTP ${status(e)})` : ''}`, 'Read the job log, fix the cause and run factory-setup again.'));
    }
  }
  await step('labels', 'Labels', stepLabels);
  await step('data-branch', 'Branch factory-data', stepDataBranch);
  await step('pages', 'GitHub Pages', stepPages);
  await step('pages-visibility', 'Pages visibility', stepPagesVisibility);
  await step('ruleset', 'Review rule for specs/', stepRuleset);
  await step('codeowners', 'CODEOWNERS for specs/', stepCodeowners);
  await step('secrets', 'Secrets', stepSecrets);
  await step('factory-yml', configPath, stepFactoryYml);

  const runUrl = env.RUN_URL || '';
  return plan.buildReport({ mode, repo: `${repo.owner}/${repo.repo}`, items, now, runUrl });
}

async function main({ github, context, core, getOctokit }) {
  try {
    const env = process.env;
    const read = env.READ_TOKEN && getOctokit ? getOctokit(env.READ_TOKEN) : github;
    const admin = env.ADMIN_TOKEN && getOctokit ? getOctokit(env.ADMIN_TOKEN) : github;
    const pages = env.PAGES_TOKEN && getOctokit ? getOctokit(env.PAGES_TOKEN) : github;
    const report = await run({ github, read, admin, pages, repo: context.repo, env });
    const summary = plan.renderSummary(report);
    if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary + '\n');
    const out = env.REPORT_PATH || path.join(env.RUNNER_TEMP || '.', 'setup-report.json');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
    core.info(summary);
    if (report.counts.failed) core.setFailed(`${report.counts.failed} setup step(s) failed; see the summary table.`);
  } catch (e) {
    core.setFailed(e.message);
  }
}

module.exports = { run, main, stepLabels, stepDataBranch, stepPages, stepRuleset, stepCodeowners, stepSecrets, stepFactoryYml };
