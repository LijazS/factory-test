'use strict';
// factory-setup, pure part (CONTRACTS.md section 35): plans and renders. No network, no files.
// setup.js does the GitHub calls and feeds the results in here.

// Secrets the factory reads. setup checks names only, never values. engine-setup.yml must declare every name here
// (a test checks it) and passes each one on as HAS_<NAME>.
const SECRETS = [
  // ADR-040: no outside identity. The built-in token is the default; these three are for the client's own identity only
  // (variable FACTORY_IDENTITY = client-app or client-token).
  { name: 'FACTORY_APP_ID', need: 'optional', fix: 'Only for FACTORY_IDENTITY client-app: the id of the App the client owns.' },
  { name: 'FACTORY_APP_PRIVATE_KEY', need: 'optional', fix: 'Only for FACTORY_IDENTITY client-app: the private key of the App the client owns.' },
  { name: 'FACTORY_CLIENT_TOKEN', need: 'optional', fix: 'Only for FACTORY_IDENTITY client-token: a token the client owns, for example a service account fine-grained token.' },
  { name: 'ANTHROPIC_API_KEY', need: 'model', fix: 'Add ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN (personal testing with a Claude subscription), or FACTORY_AWS_ROLE_ARN for Bedrock over OIDC (CLIENT-SETUP.md step 4).' },
  { name: 'CLAUDE_CODE_OAUTH_TOKEN', need: 'model', fix: '' },
  { name: 'FACTORY_AWS_ROLE_ARN', need: 'model', fix: '' },
  { name: 'FACTORY_APP_CLIENT_ID', need: 'optional', fix: 'Dashboard sign-in (CLIENT-SETUP.md step 4b).' },
  { name: 'FACTORY_APP_CLIENT_SECRET', need: 'optional', fix: 'Dashboard sign-in (CLIENT-SETUP.md step 4b).' },
  { name: 'JIRA_BASE_URL', need: 'optional', fix: 'Jira comments.' },
  { name: 'JIRA_USER', need: 'optional', fix: 'Jira comments.' },
  { name: 'JIRA_TOKEN', need: 'optional', fix: 'Jira comments.' },
  { name: 'FACTORY_SLACK_WEBHOOK', need: 'optional', fix: 'Weekly report in Slack.' },
];

const STATUSES = ['ok', 'changed', 'missing', 'warn', 'failed'];

// ---------- labels ----------

// labels.json -> [{name, color, description}]. Overlay keys already are full label names.
function desiredLabels(labels) {
  const out = [];
  for (const group of ['type', 'stage', 'source']) {
    for (const [value, description] of Object.entries(labels[group].values)) {
      out.push({ name: `${group}:${value}`, color: labels[group].color, description });
    }
  }
  for (const [name, description] of Object.entries(labels.overlay.values)) {
    out.push({ name, color: labels.overlay.color, description });
  }
  return out;
}

// existing: label names already in the repo (case-insensitive, like GitHub).
function planLabels(labels, existing) {
  const have = new Set(existing.map((n) => n.toLowerCase()));
  const create = [];
  let present = 0;
  for (const label of desiredLabels(labels)) {
    if (have.has(label.name.toLowerCase())) present++;
    else create.push(label);
  }
  return { create, present };
}

// ---------- secrets ----------

// present: {NAME: true|false}. Returns report items.
function planSecrets(present) {
  const has = (name) => present[name] === true;
  const items = [];
  for (const s of SECRETS.filter((x) => x.need === 'required')) {
    items.push(has(s.name)
      ? { id: `secret-${s.name}`, title: `Secret ${s.name}`, status: 'ok', detail: 'set', fix: '' }
      : { id: `secret-${s.name}`, title: `Secret ${s.name}`, status: 'missing', detail: 'not set', fix: s.fix });
  }
  const model = SECRETS.filter((x) => x.need === 'model');
  const haveModel = model.filter((s) => has(s.name)).map((s) => s.name);
  items.push(haveModel.length
    ? { id: 'secret-model', title: 'Model access', status: 'ok', detail: `set: ${haveModel.join(', ')}`, fix: '' }
    : { id: 'secret-model', title: 'Model access', status: 'missing', detail: `none of ${model.map((s) => s.name).join(', ')} is set`, fix: model[0].fix });
  const optional = SECRETS.filter((x) => x.need === 'optional');
  const unset = optional.filter((s) => !has(s.name)).map((s) => s.name);
  items.push({ id: 'secret-optional', title: 'Optional secrets', status: 'ok', detail: unset.length ? `not set: ${unset.join(', ')}` : 'all set', fix: '' });
  return items;
}

// ---------- dashboard domain (ADR-039) ----------

// Every Pages site of an org shares one <org>.github.io origin (ISSUES #45), so a custom domain is recommended, never required.
// url: the dashboard's Pages address. Returns a report item, or null when the address is unknown.
function planDashboardDomain(url) {
  const known = String(url || '').trim();
  if (!known) return null;
  let host = '';
  try { host = new URL(known).hostname.toLowerCase(); } catch { return null; }
  const id = 'dashboard-domain';
  const title = 'Dashboard domain';
  if (!host.endsWith('.github.io')) return { id, title, status: 'ok', detail: `custom domain ${host}`, fix: '' };
  return {
    id, title, status: 'warn',
    detail: `the dashboard is served from ${host}; every GitHub Pages site of this organisation shares that origin`,
    fix: 'Recommended, not required: it keeps working as it is. To close the gap, give the dashboard a custom domain you control '
      + '(Settings, Pages, Custom domain; add the DNS record; tick Enforce HTTPS), then set the sign-in helper variable DASHBOARD_ORIGIN '
      + 'to the new origin and run engine-pages again.',
  };
}

// ---------- stack guess ----------

const NO_TEST_SCRIPT = /no test specified/i;

// language: GitHub's primary language (may be null); files: names in the repo root; scripts: package.json scripts.
// Returns {stack, build, test, lint}; a command is '' when it cannot be guessed.
function guessStack({ language, files = [], scripts = {} } = {}) {
  const has = (name) => files.includes(name);
  const hasAny = (...names) => names.some(has);
  const out = { stack: '', build: '', test: '', lint: '' };
  if (has('package.json')) {
    out.stack = 'node';
    out.build = has('package-lock.json') ? 'npm ci' : 'npm install';
    if (scripts.test && !NO_TEST_SCRIPT.test(scripts.test)) out.test = 'npm test';
    if (scripts.lint) out.lint = 'npm run lint';
  } else if (hasAny('pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile')) {
    out.stack = 'python';
    out.build = has('requirements.txt') ? 'pip install -r requirements.txt' : 'pip install .';
    if (hasAny('tests', 'test', 'pytest.ini', 'tox.ini', 'conftest.py')) out.test = 'python -m pytest';
  } else if (has('pom.xml')) {
    out.stack = 'java';
    out.build = 'mvn -B package -DskipTests';
    out.test = 'mvn -B test';
  } else if (hasAny('build.gradle', 'build.gradle.kts')) {
    out.stack = 'java';
    out.build = './gradlew build -x test';
    out.test = './gradlew test';
  } else if (has('go.mod')) {
    out.stack = 'go';
    out.build = 'go build ./...';
    out.test = 'go test ./...';
  } else if (has('Cargo.toml')) {
    out.stack = 'rust';
    out.build = 'cargo build';
    out.test = 'cargo test';
  } else if (has('Gemfile')) {
    out.stack = 'ruby';
    out.build = 'bundle install';
    if (has('spec')) out.test = 'bundle exec rspec';
    else if (has('test')) out.test = 'bundle exec rake test';
  } else if (files.some((f) => /\.(csproj|sln)$/.test(f))) {
    out.stack = 'dotnet';
    out.build = 'dotnet build';
    out.test = 'dotnet test';
  } else if (language) {
    out.stack = String(language).toLowerCase().replace(/[^a-z0-9+#.-]/g, '');
  }
  return out;
}

// ---------- draft factory.yml ----------

// "Acme Web_App" -> "acme-web-app"; the schema wants ^[a-z][a-z0-9-]*$.
function appName(repoShortName) {
  let name = String(repoShortName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!/^[a-z]/.test(name)) name = `app-${name}`.replace(/-+$/, '');
  return name === 'app' || name === '' ? 'app' : name;
}

// repos: [{name: 'owner/name', stack: {stack, build, test, lint}}]. One app per repo; the owner merges apps by hand.
function draftFactoryYml({ repos, engineRef = 'v1' }) {
  const q = (s) => JSON.stringify(String(s)); // a double-quoted string is always valid YAML
  const used = new Set();
  const lines = [
    '# Draft factory.yml written by factory-setup. Review before merging: build and test commands, one app per repo',
    '# (merge repos that belong to one product into one app), criticality, staging URLs and bundles.',
    '# Full example: software-factory/examples/factory.yml',
    '',
    'version: 1',
    '',
    'engine:',
    `  ref: ${q(engineRef)}`,
    '',
    'github_app:',
    '  app_id_secret: FACTORY_APP_ID',
    '  private_key_secret: FACTORY_APP_PRIVATE_KEY',
    '',
    'apps:',
  ];
  for (const repo of repos) {
    let name = appName(repo.name.split('/')[1]);
    for (let n = 2; used.has(name); n++) name = `${appName(repo.name.split('/')[1])}-${n}`;
    used.add(name);
    const s = repo.stack || {};
    lines.push(`  - name: ${name}`, '    criticality: medium', '    autonomy:', '      mode: watch', '    sensors: [alerts]', '    repos:', `      - name: ${repo.name}`);
    if (s.stack) lines.push(`        stack: ${q(s.stack)}`);
    for (const key of ['build', 'test', 'lint']) {
      if (s[key]) lines.push(`        ${key}: ${q(s[key])}`);
    }
    if (!s.test) lines.push('        # No test command found: add one, the factory needs tests to prove changes.');
  }
  lines.push('', 'policies:', '  mode: shadow                     # draft PRs only until the factory has a track record', '', 'runners:', '  verify: ubuntu-latest', '');
  return lines.join('\n');
}

// Repos worth listing in a draft: not archived, not the factory repo, not the engine or template repos.
function pickRepos(installed, factoryRepo, max = 25) {
  const skip = new Set([factoryRepo.toLowerCase()]);
  const out = [];
  for (const r of installed) {
    const full = String(r.full_name || '').toLowerCase();
    const short = full.split('/')[1] || '';
    if (!full || r.archived || skip.has(full) || short === 'factory-engine' || short === 'factory-template' || short === '.github') continue;
    out.push(r);
    if (out.length >= max) break;
  }
  return out;
}

// ---------- CODEOWNERS and ruleset ----------

// True when a CODEOWNERS line owns specs/ (or everything) for someone.
function codeownersCoversSpecs(text) {
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [pattern, ...owners] = line.split(/\s+/);
    if (!owners.length) continue;
    if (pattern === '*' || /^\/?specs(\/(\*\*)?)?$/.test(pattern)) return true;
  }
  return false;
}

// True when CODEOWNERS still holds the template placeholder OWNER/ (nobody real owns specs yet).
function codeownersHasPlaceholder(text) {
  return /@OWNER\//.test(String(text || ''));
}

const RULESET_NAME = 'factory-specs';

// Required code-owner review on the default branch. Zero required approvals: only files with a CODEOWNERS entry
// (specs/) wait for their owners. The factory-data branch is not the default branch, so the factory still writes it.
function rulesetBody() {
  return {
    name: RULESET_NAME,
    target: 'branch',
    enforcement: 'active',
    conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
    bypass_actors: [],
    rules: [{
      type: 'pull_request',
      parameters: {
        required_approving_review_count: 0,
        dismiss_stale_reviews_on_push: false,
        require_code_owner_review: true,
        require_last_push_approval: false,
        required_review_thread_resolution: false,
      },
    }],
  };
}

// ---------- report ----------

const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

function buildReport({ mode, repo, items, now, runUrl = '' }) {
  const counts = Object.fromEntries(STATUSES.map((s) => [s, items.filter((i) => i.status === s).length]));
  return {
    version: 1,
    mode,
    repo,
    generated_at: now,
    run_url: runUrl,
    // done: nothing left for a person to do
    done: counts.missing === 0 && counts.warn === 0 && counts.failed === 0,
    counts,
    items: items.map((i) => ({ id: i.id, title: i.title, status: i.status, detail: i.detail || '', fix: i.fix || '', ...(i.url ? { url: i.url } : {}) })),
  };
}

function renderSummary(report) {
  const head = report.mode === 'check' ? 'factory-setup (check: nothing was changed)' : 'factory-setup (apply)';
  const rows = report.items.map((i) => `| ${esc(i.title)} | ${i.status} | ${esc(i.detail)} | ${esc(i.fix)} |`);
  const c = report.counts;
  return [
    `### ${head}`,
    '',
    `${c.ok} ok, ${c.changed} changed, ${c.missing} missing, ${c.warn} to check, ${c.failed} failed.`,
    '',
    '| Item | Status | Detail | How to fix |',
    '|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}

module.exports = {
  SECRETS, STATUSES, RULESET_NAME, planDashboardDomain, desiredLabels, planLabels, planSecrets, guessStack, appName, draftFactoryYml, pickRepos,
  codeownersCoversSpecs, codeownersHasPlaceholder, rulesetBody, buildReport, renderSummary,
};
