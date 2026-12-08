// Dashboard v4 pure parts (CONTRACTS.md sections 35 to 38): setup run, settings change, engine version, stop the line.
// Functions that take `api` only call methods of src/api.js, so tests can pass a fake.

export const SETUP_WORKFLOW = 'factory-setup.yml';
export const SETUP_ARTIFACT = 'setup-report';
export const CONFIG_FILE = 'factory.yml';

// Where factory.yml lives: config.json `config_path` (a plain relative path), else factory.yml at the root.
export function configPath(config) {
  const p = config && config.config_path;
  return typeof p === 'string' && /^[\w.-]+(\/[\w.-]+)*$/.test(p) && !p.split('/').includes('..') && /\.ya?ml$/.test(p) ? p : CONFIG_FILE;
}
export const STOP_VARIABLE = 'FACTORY_STOP';
export const MAX_CONFIG_CHARS = 200000;

// ---------- setup ----------

// Newest run first (as the API returns them). Returns the first one, or null.
export const pickSetupRun = (runs) => (Array.isArray(runs) && runs.length ? runs[0] : null);

// One line for the run: "completed: success", "in progress", ...
export function runState(run) {
  if (!run) return '';
  if (run.status === 'completed') return `completed: ${run.conclusion || 'unknown'}`;
  return String(run.status || 'unknown').replace(/_/g, ' ');
}

// Artifacts of the run -> {report, expired}. The report is the one named setup-report (the file inside is setup-report.json).
export function setupArtifact(artifacts) {
  const hit = (artifacts || []).find((a) => a && (a.name === SETUP_ARTIFACT || a.name === `${SETUP_ARTIFACT}.json`));
  return hit ? { found: true, expired: Boolean(hit.expired), size: Number(hit.size_in_bytes) || 0 } : { found: false, expired: false, size: 0 };
}

// ---------- settings ----------

const two = (n) => String(n).padStart(2, '0');
// config/yyyymmdd-hhmm in UTC.
export function configBranchName(now = new Date()) {
  const d = now;
  return `config/${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}-${two(d.getUTCHours())}${two(d.getUTCMinutes())}`;
}

// Edited text -> error text or ''. original is what the default branch has now.
export function checkConfigEdit(original, edited) {
  if (typeof edited !== 'string' || !edited.trim()) return 'factory.yml cannot be empty.';
  if (edited.length > MAX_CONFIG_CHARS) return 'factory.yml is too large for the dashboard editor.';
  if (edited.replace(/\r\n/g, '\n') === String(original).replace(/\r\n/g, '\n')) return 'Nothing changed.';
  return '';
}

// Branch from the default branch, commit factory.yml on it, open a pull request. Never writes to the default branch.
// Returns the pull request ({html_url, number}).
export async function proposeConfigChange(api, repo, { text, path = CONFIG_FILE, now = new Date() }) {
  const base = await api.defaultBranch(repo);
  const branch = configBranchName(now);
  if (branch === base || !branch.startsWith('config/')) throw new Error('Refusing to write to the default branch.');
  const sha = await api.branchSha(repo, base);
  await api.createBranch(repo, branch, sha);
  const fileSha = await api.fileSha(repo, path, branch);
  await api.updateFile(repo, path, { branch, sha: fileSha, content: text.replace(/\r\n/g, '\n'), message: `Update ${path} (from the dashboard)` });
  return api.createPullRequest(repo, {
    title: `Update ${path} (${branch.slice('config/'.length)})`,
    head: branch,
    base,
    body: `Proposed from the factory dashboard. Review the diff, then merge to apply it. Nothing changes until this pull request is merged.`,
  });
}

// ---------- engine ----------

// "v1.4.0", "1.4.0", "v1.4.0-rc1" -> {nums: [1,4,0], pre: 'rc1'} or null.
export function parseVersion(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(text || '').trim());
  return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || '' } : null;
}

// -1 when a is older than b, 0 same, 1 newer, null when either is not a version. A pre-release is older than its release.
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1;
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

// VERSION file text (first non-empty line) -> string, or ''.
export const versionFromFile = (text) => (String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '');

// {state: 'current' | 'behind' | 'ahead' | 'unknown', ...}. latestTag is the release's tag_name.
export function engineStatus(current, latestTag) {
  const c = compareVersions(current, latestTag);
  return c === null ? 'unknown' : c < 0 ? 'behind' : c > 0 ? 'ahead' : 'current';
}

// Open pull requests that look like the sync-engine workflow's: branch or title mentions sync-engine.
export function pickSyncPrs(pulls) {
  return (Array.isArray(pulls) ? pulls : []).filter((p) => p && (/sync[-_ ]engine/i.test(String(p.title || '')) || /sync[-_ ]engine/i.test(String(p.head && p.head.ref || ''))));
}

// config.json value -> 'owner/name' or ''.
export const upstreamFrom = (config) => (config && typeof config.engine_upstream === 'string' && /^[\w.-]+\/[\w.-]+$/.test(config.engine_upstream) ? config.engine_upstream : '');

// ---------- stop the line ----------

// {access, stopped, value}. access is false when the person may not read variables (403 or 404): hide the controls.
export async function stopLineState(api, repo) {
  let value;
  try {
    value = await api.getVariable(repo, STOP_VARIABLE);
    if (value === null) await api.probeVariables(repo); // 404 above can mean "not set" or "no access"; the list tells which
  } catch (e) {
    if (e && (e.status === 403 || e.status === 404)) return { access: false, stopped: false, value: '' };
    throw e;
  }
  return { access: true, stopped: typeof value === 'string' && value !== '', value: value || '' };
}

// Sets FACTORY_STOP (creates it, or updates it when it exists but is empty).
export async function stopLine(api, repo, now = new Date()) {
  const value = `stopped from the dashboard ${now.toISOString()}`;
  try {
    await api.createVariable(repo, STOP_VARIABLE, value);
  } catch (e) {
    if (e && (e.status === 409 || e.status === 422)) await api.updateVariable(repo, STOP_VARIABLE, value);
    else throw e;
  }
}

export const resumeLine = (api, repo) => api.deleteVariable(repo, STOP_VARIABLE);
