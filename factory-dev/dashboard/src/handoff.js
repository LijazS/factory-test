// Every action the dashboard offers is a hand-off to GitHub (ADR-041): a link that opens in a new tab, and for a comment
// command the exact text to paste. The dashboard holds no token and calls no API, so the person confirms on GitHub and
// GitHub records the action under their own name. Pure functions; no DOM here.
//
// What GitHub can pre-fill by URL: a new issue (title, body, template, and for issue forms the field ids), the "Run workflow"
// page of a workflow (no inputs), a file's edit page. What it cannot: a comment. So a command is copied to the clipboard and
// the link opens the issue or pull request where the person pastes it.

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const WORKFLOW = /^[A-Za-z0-9_.-]+\.ya?ml$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;
const FILE = /^[A-Za-z0-9_./-]{1,200}$/;
export const MAX_URL = 7000;          // GitHub rejects very long query strings; stay well under it
const FIELD_MAX = 1500;

export const ISSUE_FORMS = { feature: 'feature.yml', bug: 'bug.yml' };

function repoBase(repo) {
  if (typeof repo !== 'string' || !REPO.test(repo) || repo.split('/').some((p) => p === '.' || p === '..')) throw new Error(`Not a repository: ${repo}`);
  return `https://github.com/${repo}`;
}
function positive(n, what) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1) throw new Error(`Not a ${what} number: ${n}`);
  return v;
}

export const issueUrl = (repo, n) => `${repoBase(repo)}/issues/${positive(n, 'issue')}`;
export const pullUrl = (repo, n) => `${repoBase(repo)}/pull/${positive(n, 'pull request')}`;
export const pullFilesUrl = (repo, n) => `${pullUrl(repo, n)}/files`;
export const actionsUrl = (repo) => `${repoBase(repo)}/actions`;
export const variablesUrl = (repo) => `${repoBase(repo)}/settings/variables/actions`;
export function workflowUrl(repo, file) {
  if (!WORKFLOW.test(String(file))) throw new Error(`Not a workflow file: ${file}`);
  return `${repoBase(repo)}/actions/workflows/${file}`;
}
export function editFileUrl(repo, branch, path) {
  if (!BRANCH.test(String(branch)) || !FILE.test(String(path)) || String(path).includes('..')) throw new Error('Not a file on a branch');
  return `${repoBase(repo)}/edit/${branch}/${path}`;
}

// ---------- /factory commands (the grammar is in engine/actions/command/grammar.js; a test keeps them in step) ----------

export const COMMANDS = {
  spec: (n) => `/factory spec ${positive(n, 'issue')}`,
  build: (n) => `/factory build ${positive(n, 'issue')}`,
  retry: (n) => `/factory retry ${positive(n, 'issue')}`,
  investigate: (n) => `/factory investigate ${positive(n, 'issue')}`,
  qa: (n) => `/factory qa ${positive(n, 'issue')}`,
  revise: () => '/factory revise',
  stop: () => '/factory stop',
  resumeLine: () => '/factory resume-line',
};

// {href, copy, note, label}: open `href` in a new tab and put `copy` on the clipboard first. A comment cannot be pre-filled.
export function commentHandoff({ repo, number, kind = 'issue', command, label }) {
  const href = kind === 'pull' ? pullUrl(repo, number) : issueUrl(repo, number);
  return { href: `${href}#issuecomment-new`, copy: command, label: label || command, note: `Copied: ${command} — paste it as a comment` };
}

// A link to read or act on GitHub, nothing to copy.
export const linkHandoff = (href, label, note = '') => ({ href, copy: '', label, note });

// New order: the issue form of the template, with the title and the form's field ids filled in. Long values are cut so the
// address stays short enough for GitHub; the person sees the cut text and can paste the rest.
export function newOrderHandoff(repo, type, values) {
  const template = ISSUE_FORMS[type];
  if (!template) throw new Error(`Not an order type: ${type}`);
  const params = new URLSearchParams({ template });
  const title = String((values && values.title) || '').trim().slice(0, 200);
  if (title) params.set('title', title);
  for (const [k, v] of Object.entries(values || {})) {
    if (k === 'title' || !/^[a-z_]+$/.test(k)) continue;
    const text = String(v || '').trim();
    if (text) params.set(k, text.slice(0, FIELD_MAX));
  }
  let href = `${repoBase(repo)}/issues/new?${params}`;
  let cut = false;
  while (href.length > MAX_URL) {
    const longest = [...params.entries()].filter(([k]) => k !== 'template' && k !== 'title').sort((a, b) => b[1].length - a[1].length)[0];
    if (!longest || longest[1].length === 0) break;
    params.set(longest[0], longest[1].slice(0, Math.max(0, Math.floor(longest[1].length / 2))));
    cut = true;
    href = `${repoBase(repo)}/issues/new?${params}`;
  }
  return { href, copy: '', label: 'Open the form on GitHub', note: cut ? 'Some long answers were shortened to fit the address; paste the rest on GitHub.' : '' };
}

// Run a workflow: GitHub's "Run workflow" page. Inputs cannot be pre-filled, so the values to type are shown.
export function runWorkflowHandoff(repo, file, inputs = {}) {
  const typed = Object.entries(inputs).map(([k, v]) => `${k} = ${v}`).join(', ');
  return { href: workflowUrl(repo, file), copy: '', label: `Run ${file}`, note: typed ? `On GitHub choose "Run workflow" and enter: ${typed}` : 'On GitHub choose "Run workflow"' };
}

// Stop the line and resume. The repository variable page works in every identity mode (admins only); the command needs a client identity.
export function stopHandoff(repo) {
  return {
    href: variablesUrl(repo), copy: '', label: 'Stop the line on GitHub',
    note: 'Add the repository variable FACTORY_STOP with any value (for example the reason). Every factory workflow then exits at its first job.',
    command: COMMANDS.stop(),
  };
}
export function resumeHandoff(repo) {
  return {
    href: variablesUrl(repo), copy: '', label: 'Resume on GitHub',
    note: 'Delete the repository variable FACTORY_STOP. Factory workflows run again from their next trigger.',
    command: COMMANDS.resumeLine(),
  };
}
