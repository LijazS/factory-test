// Dashboard v4 screens (CONTRACTS.md sections 35 to 38): Setup, Settings, Engine, and the stop-the-line controls.
// Each screen takes ctx = {api, config, rerender} and returns a DOM node. Text from GitHub goes in as text;
// release notes go through the escaping markdown renderer.
import { GitHubError } from './api.js';
import * as A from './admin-model.js';
import { h, markdown, ext, chip, note, panel } from './dom.js';
import { confirmDialog, flash } from './actions.js';

const factoryRepo = (ctx) => `${ctx.config.owner}/${ctx.config.repo}`;
const when = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString() : iso || '';
};
const head = (title, sub) => h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, title), sub && h('div', { class: 'sub' }, sub)));
const missing = (e) => e instanceof GitHubError && e.status === 404;

// ---------- Setup ----------

export async function setupView(ctx) {
  const repo = factoryRepo(ctx);
  let runs = [];
  try {
    runs = await ctx.api.listWorkflowRuns(repo, A.SETUP_WORKFLOW, { perPage: 5 });
  } catch (e) {
    if (!missing(e)) throw e; // no factory-setup workflow in this repo yet
  }
  const run = A.pickSetupRun(runs);
  const workflowUrl = `https://github.com/${repo}/actions/workflows/${A.SETUP_WORKFLOW}`;
  if (!run) {
    return h('div', { class: 'stack' }, head('Setup', 'Is this factory ready to run?'),
      note('', 'No factory-setup run found. Run the ', ext(workflowUrl, 'factory-setup workflow'), ' (mode check to only look, apply to fix what it can). Its summary lists each item, its status and how to fix it.'));
  }
  let artifact = null;
  try {
    artifact = A.setupArtifact(await ctx.api.listRunArtifacts(repo, run.id));
  } catch (e) { // slop-guard: allow swallowed-exceptions
    artifact = null; // the run page link below still works
  }
  const kind = run.status === 'completed' ? (run.conclusion === 'success' ? 'done' : 'bad') : 'run';
  return h('div', { class: 'stack' }, head('Setup', 'The latest factory-setup run'),
    panel('Latest run', h('div', { class: 'panel-body stack' },
      h('div', {}, chip(A.runState(run), kind), ' ', h('span', { class: 'small muted' }, `${run.event || ''} ${when(run.created_at)}`.trim())),
      h('p', {}, ext(run.html_url, 'Open the run page'), ' to read the checklist (item, status, how to fix) in its job summary.'),
      artifact && h('p', { class: 'small muted' }, artifact.found
        ? (artifact.expired ? 'The setup-report artifact has expired. Run the check again to get a new one.' : `The run has a setup-report artifact (${artifact.size} bytes); download it from the run page.`)
        : 'This run has no setup-report artifact.'),
      h('p', {}, ext(workflowUrl, 'Run factory-setup again'), ' from the Actions tab (mode check only looks).'))),
    note('', h('b', {}, 'Why the checklist is not shown here. '), 'GitHub serves artifacts as zip files from a different address that a web page is not allowed to fetch (browser cross-origin rules), and the job summary has no API. So the dashboard shows the run and links to its summary instead.'));
}

// ---------- Settings ----------

function editor(ctx, base, original, path) {
  const repo = factoryRepo(ctx);
  const area = h('textarea', { class: 'input mono', id: 'config-edit', rows: 24, spellcheck: 'false', 'aria-label': path });
  area.value = original;
  const result = h('div', { role: 'status' });
  const propose = () => {
    const problem = A.checkConfigEdit(original, area.value);
    if (problem) { result.replaceChildren(note('bad', problem)); return; }
    result.replaceChildren();
    confirmDialog({
      title: 'Open a pull request with this change?',
      body: `Creates a branch ${A.configBranchName()} from ${base}, commits ${path} on it and opens a pull request into ${base}. Nothing changes on ${base} until the pull request is merged.`,
      confirmLabel: 'Open pull request',
      run: () => A.proposeConfigChange(ctx.api, repo, { text: area.value, path }),
      onDone: (pr) => {
        flash('Opened a pull request for the change.');
        result.replaceChildren(note('', 'Pull request opened: ', ext(pr && pr.html_url, `#${pr && pr.number}`), '. Review and merge it to apply the change.'));
      },
    });
  };
  return h('details', { class: 'panel edit' },
    h('summary', { class: 'panel-head' }, h('h2', {}, 'Edit via PR')),
    h('div', { class: 'panel-body stack' },
      h('p', { class: 'small muted' }, `The editor never writes to ${base}: it opens a pull request from a config/ branch. The token needs write access to Contents and Pull requests.`),
      area, result,
      h('div', { class: 'btns' }, h('button', { class: 'btn primary', type: 'button', onclick: propose }, 'Propose change'))));
}

export async function settingsView(ctx) {
  const repo = factoryRepo(ctx);
  const path = A.configPath(ctx.config);
  const base = await ctx.api.defaultBranch(repo);
  const text = await ctx.api.readFile(repo, path, base);
  if (text === null) {
    return h('div', { class: 'stack' }, head('Settings'), note('', `No ${path} on ${base}. Add one (the template has an example), then it shows up here. If the file lives elsewhere, set config_path in config.json.`));
  }
  return h('div', { class: 'stack' }, head('Settings', `${path} on ${base}`),
    panel(`${path} (read-only)`, h('div', { class: 'panel-body' }, h('pre', { class: 'config-text' }, text))),
    editor(ctx, base, text, path));
}

// ---------- Engine ----------

const STATUS_TEXT = {
  current: ['done', 'Up to date'],
  behind: ['gate', 'A newer engine release is available'],
  ahead: ['', 'Ahead of the latest release'],
  unknown: ['', 'Cannot compare'],
};

export async function engineView(ctx) {
  const repo = factoryRepo(ctx);
  const base = await ctx.api.defaultBranch(repo);
  const current = A.versionFromFile(await ctx.api.readFile(repo, 'VERSION', base));
  const upstream = A.upstreamFrom(ctx.config);

  let release = null;
  let releaseError = '';
  if (upstream) {
    try {
      release = await ctx.api.latestRelease(upstream);
    } catch (e) {
      releaseError = e.message;
    }
  }
  const status = release ? A.engineStatus(current, release.tag_name) : 'unknown';
  const [kind, text] = STATUS_TEXT[status];

  const pulls = A.pickSyncPrs(await ctx.api.listOpenPulls(repo));
  const searchUrl = `https://github.com/${repo}/pulls?${new URLSearchParams({ q: 'is:pr is:open sync-engine' })}`;

  return h('div', { class: 'stack' }, head('Engine', 'The engine version this factory runs'),
    panel('Version', h('div', { class: 'panel-body stack' },
      h('p', {}, 'In this repository (VERSION): ', h('b', {}, current || 'not found')),
      !upstream && note('', 'No upstream set. Add ', h('code', {}, 'engine_upstream'), ' (owner/name of the engine repository) to config.json to compare with its latest release.'),
      upstream && !release && !releaseError && note('', `${upstream} has no published release the dashboard can see.`),
      releaseError && note('bad', releaseError),
      release && h('div', {},
        h('p', {}, `Latest release of ${upstream}: `, ext(release.html_url, release.tag_name || release.name || 'release'), release.published_at ? ` (${when(release.published_at)})` : ''),
        h('p', {}, chip(text, kind)),
        release.body && h('details', {}, h('summary', {}, 'Release notes'), markdown(String(release.body).slice(0, 4000)))))),
    panel('Engine update pull requests', h('div', { class: 'panel-body stack' },
      pulls.length
        ? h('ul', { class: 'list' }, pulls.map((p) => h('li', {}, ext(p.html_url, `#${p.number} ${p.title}`))))
        : h('p', { class: 'small muted' }, 'No open sync-engine pull request.'),
      h('p', { class: 'small' }, ext(searchUrl, 'Search for sync-engine pull requests on GitHub')))));
}

// ---------- Stop the line ----------

// Shows or hides the banner and the Stop button for the signed-in person. Hidden when the variable cannot be read
// (403 or 404: not an admin) or on any other failure; the controls are never worth breaking a page for.
export async function updateStopLine(ctx, { banner, button }) {
  const repo = factoryRepo(ctx);
  let state;
  try {
    state = await A.stopLineState(ctx.api, repo);
  } catch (e) { // slop-guard: allow swallowed-exceptions
    state = { access: false, stopped: false, value: '' };
  }
  button.hidden = !(state.access && !state.stopped);
  banner.hidden = !(state.access && state.stopped);
  if (!state.access) return;

  const done = (text) => () => { flash(text); ctx.rerender(); };
  button.onclick = () => confirmDialog({
    title: 'Stop the line?',
    body: `Sets the repository variable ${A.STOP_VARIABLE}. Every factory workflow then exits at its first job until you resume. Jobs that are already running are not cancelled.`,
    confirmLabel: 'Stop the line',
    run: () => A.stopLine(ctx.api, repo),
    onDone: done('The line is stopped.'),
  });
  banner.replaceChildren(note('bad',
    h('b', {}, 'The factory is stopped. '), `Workflows exit at their first job until someone resumes it (${A.STOP_VARIABLE}: ${state.value}). `,
    h('button', { class: 'btn sm', type: 'button', onclick: () => confirmDialog({
      title: 'Resume the factory?',
      body: `Deletes the repository variable ${A.STOP_VARIABLE}. Factory workflows run again from their next trigger.`,
      confirmLabel: 'Resume',
      run: () => A.resumeLine(ctx.api, repo),
      onDone: done('The factory is running again.'),
    }) }, 'Resume')));
}
