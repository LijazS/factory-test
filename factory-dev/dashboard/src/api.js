// Tiny GitHub REST client. The token is sent only to api.github.com and is never logged or put in errors.

import { isFactoryRun } from './model.js';

const API_BASE = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const REVIEW_EVENTS = ['APPROVE', 'COMMENT', 'REQUEST_CHANGES'];

export class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'GitHubError';
    this.status = status; // 0 = network error
  }
}

// Link header -> url of rel="next", or null.
export function parseLinkNext(header) {
  if (!header) return null;
  for (const part of header.split(',')) {
    const m = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (m) return m[1];
  }
  return null;
}

function describeError(status, headers, what) {
  if (status === 401) return 'GitHub rejected the token (expired, revoked or mistyped). Sign out and paste a new one.';
  if (status === 403 || status === 429) {
    const remaining = headers.get('x-ratelimit-remaining');
    const reset = headers.get('x-ratelimit-reset');
    if (remaining === '0' || status === 429 || headers.get('retry-after')) {
      const when = reset ? ` Resets at ${new Date(Number(reset) * 1000).toLocaleTimeString()}.` : '';
      return `GitHub rate limit reached.${when}`;
    }
    return `No permission to read ${what}. The token needs read access to this repository (Contents, Issues, Pull requests, Checks).`;
  }
  if (status === 404) return `Not found: ${what}. It may not exist, or the token has no access to it.`;
  return `GitHub returned ${status} for ${what}.`;
}

// UTF-8 text -> base64, as the contents API wants.
export function toBase64(text) {
  let bin = '';
  for (const b of new TextEncoder().encode(String(text))) bin += String.fromCharCode(b);
  return btoa(bin);
}

// Message for a failed write: GitHub's own text, so the person sees why (403 and 404 usually mean no permission).
function describeWriteError(status, headers, body, path) {
  if (status === 401 || status === 429 || (status === 403 && headers.get('x-ratelimit-remaining') === '0')) return describeError(status, headers, path);
  const parts = [];
  if (body && typeof body.message === 'string') parts.push(body.message);
  if (body && Array.isArray(body.errors)) {
    for (const e of body.errors) parts.push(typeof e === 'string' ? e : (e && (e.message || e.code)) || '');
  }
  const said = parts.filter(Boolean).join('; ').slice(0, 400);
  const hint = status === 403 || status === 404 ? ' Your account or token may not be allowed to do this.' : '';
  return `GitHub refused this (${status}).${said ? ` GitHub said: ${said}.` : ''}${hint}`;
}

function checkRepo(repo) {
  const parts = String(repo).split('/');
  if (parts.length !== 2 || parts.some((p) => !/^[\w.-]+$/.test(p) || p === '.' || p === '..')) throw new GitHubError(0, `Not a repository name: ${repo}`);
  return `/repos/${repo}`;
}
function checkNumber(n) {
  if (!Number.isInteger(n) || n <= 0) throw new GitHubError(0, `Not an issue or pull request number: ${n}`);
  return n;
}
const encodePath = (p) => String(p).split('/').map(encodeURIComponent).join('/');

// opts: {token, fetchImpl, base}. fetchImpl is injectable for tests.
export function createApi({ token, fetchImpl, base = API_BASE } = {}) {
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const cache = new Map(); // `${accept}|${url}` -> {etag, value}
  const api = { rateLimit: null };

  function urlFor(path) {
    const url = /^https?:\/\//i.test(path) ? path : base + path;
    // Never send the token anywhere else, even if a Link header or a caller asks to.
    if (!url.startsWith(base + '/')) throw new GitHubError(0, 'Refusing to send the token to a non-GitHub address.');
    return url;
  }

  const headersFor = (accept) => ({ Accept: accept, Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': API_VERSION });
  function noteRateLimit(res) {
    const remaining = res.headers.get('x-ratelimit-remaining');
    if (remaining !== null) api.rateLimit = { remaining: Number(remaining), reset: Number(res.headers.get('x-ratelimit-reset')) || null };
  }

  // Returns {value, next}. accept 'raw' returns text; default returns JSON.
  async function request(path, { raw = false } = {}) {
    const url = urlFor(path);
    const accept = raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json';
    const key = `${accept}|${url}`;
    const hit = cache.get(key);
    const headers = headersFor(accept);
    if (hit && hit.etag) headers['If-None-Match'] = hit.etag;
    let res;
    try {
      res = await doFetch(url, { headers });
    } catch (e) {
      throw new GitHubError(0, 'Could not reach api.github.com. Check your connection.');
    }
    noteRateLimit(res);
    if (res.status === 304 && hit) return { value: hit.value, next: hit.next };
    if (!res.ok) throw new GitHubError(res.status, describeError(res.status, res.headers, path.replace(/\?.*$/, '').replace(base, '')));
    const value = raw ? await res.text() : await res.json();
    const next = parseLinkNext(res.headers.get('link'));
    const etag = res.headers.get('etag');
    if (etag) cache.set(key, { etag, value, next });
    return { value, next };
  }

  api.get = async (path, opts) => (await request(path, opts)).value;
  api.getText = async (path) => (await request(path, { raw: true })).value;

  // Follows Link rel=next up to maxPages. For endpoints that return an array.
  api.getAll = async (path, { maxPages = 5 } = {}) => {
    const items = [];
    let next = path;
    for (let page = 0; next && page < maxPages; page++) {
      const { value, next: n } = await request(next);
      items.push(...value);
      next = n;
    }
    return items;
  };

  // ---------- writes: never cached; failures carry GitHub's message ----------

  async function send(method, path, body) {
    const url = urlFor(path);
    const headers = headersFor('application/vnd.github+json');
    const init = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await doFetch(url, init);
    } catch (e) {
      throw new GitHubError(0, 'Could not reach api.github.com. Check your connection.');
    }
    noteRateLimit(res);
    const text = res.status === 204 ? '' : await res.text();
    let value = null;
    try {
      value = text ? JSON.parse(text) : null;
    } catch (e) { // slop-guard: allow swallowed-exceptions
      value = null; // a non-JSON body: the status code still decides success
    }
    if (!res.ok) throw new GitHubError(res.status, describeWriteError(res.status, res.headers, value, path.replace(base, '')));
    return value;
  }

  api.createIssue = async (repo, { title, body, labels }) => send('POST', `${checkRepo(repo)}/issues`, { title, body, labels });
  api.comment = async (repo, number, body) => send('POST', `${checkRepo(repo)}/issues/${checkNumber(number)}/comments`, { body });
  api.closeIssue = async (repo, number) => send('PATCH', `${checkRepo(repo)}/issues/${checkNumber(number)}`, { state: 'closed' });
  api.reviewPr = async (repo, number, event, body = '') => {
    if (!REVIEW_EVENTS.includes(event)) throw new GitHubError(0, `Not a review event: ${event}`);
    return send('POST', `${checkRepo(repo)}/pulls/${checkNumber(number)}/reviews`, body ? { event, body } : { event });
  };
  // A draft PR can't be merged. Mark it ready first (GraphQL; the REST API has no endpoint for it). No-op when not a draft.
  api.markReady = async (repo, number) => {
    const pr = await send('GET', `${checkRepo(repo)}/pulls/${checkNumber(number)}`);
    if (!pr || !pr.draft) return false;
    const res = await send('POST', '/graphql', {
      query: 'mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }',
      variables: { id: pr.node_id },
    });
    if (res && Array.isArray(res.errors) && res.errors.length) throw new GitHubError(200, `GitHub said: ${String(res.errors[0].message || 'could not mark the pull request ready')}`);
    return true;
  };
  api.mergePr = async (repo, number, { method } = {}) => send('PUT', `${checkRepo(repo)}/pulls/${checkNumber(number)}/merge`, method ? { merge_method: method } : {});
  // sha is the blob sha of the file now on the branch (see fileSha).
  api.updateFile = async (repo, path, { branch, sha, content, message }) =>
    send('PUT', `${checkRepo(repo)}/contents/${encodePath(path)}`, { message, content: toBase64(content), sha, branch });
  api.dispatchWorkflow = async (repo, file, ref, inputs) => {
    if (!/^[\w.-]+\.ya?ml$/.test(file)) throw new GitHubError(0, `Not a workflow file name: ${file}`);
    return send('POST', `${checkRepo(repo)}/actions/workflows/${file}/dispatches`, inputs && Object.keys(inputs).length ? { ref, inputs } : { ref });
  };

  // Approve or reject the pending environment deployments of one run. state: approved | rejected.
  api.reviewPendingDeployments = async (repo, runId, { environmentIds, state, comment }) => {
    if (!['approved', 'rejected'].includes(state)) throw new GitHubError(0, `Not a deployment review state: ${state}`);
    if (!Array.isArray(environmentIds) || !environmentIds.length || !environmentIds.every((n) => Number.isInteger(n) && n > 0)) throw new GitHubError(0, 'No environment to review.');
    return send('POST', `${checkRepo(repo)}/actions/runs/${checkNumber(runId)}/pending_deployments`, { environment_ids: environmentIds, state, comment: comment || '' });
  };

  api.cancelRun = async (repo, runId) => send('POST', `${checkRepo(repo)}/actions/runs/${checkNumber(runId)}/cancel`);

  // ---------- reads for the new screens ----------

  api.fileSha = async (repo, path, ref) => (await api.get(`${checkRepo(repo)}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`)).sha;
  // File text from a branch or sha; null when the file or the branch does not exist.
  api.readFile = async (repo, path, ref) => {
    try {
      return await api.getText(`${checkRepo(repo)}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`);
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return null;
      throw e;
    }
  };
  // Recent workflow runs, newest first, only for factory-*.yml workflows.
  api.listRuns = async (repo, { perPage = 100 } = {}) =>
    (await api.get(`${checkRepo(repo)}/actions/runs?per_page=${perPage}`)).workflow_runs.filter(isFactoryRun);
  // Recent runs of one workflow file (e.g. factory-pentest.yml), newest first.
  api.listWorkflowRuns = async (repo, file, { perPage = 20 } = {}) => {
    if (!/^[\w.-]+\.ya?ml$/.test(file)) throw new GitHubError(0, `Not a workflow file name: ${file}`);
    return (await api.get(`${checkRepo(repo)}/actions/workflows/${file}/runs?per_page=${perPage}`)).workflow_runs;
  };
  // Open and closed issues with one label (pull requests are left out).
  api.listIssuesByLabel = async (repo, label, { maxPages = 3 } = {}) =>
    (await api.getAll(`${checkRepo(repo)}/issues?state=all&per_page=100&labels=${encodeURIComponent(label)}`, { maxPages })).filter((i) => !i.pull_request);
  api.pendingDeployments = async (repo, runId) => api.get(`${checkRepo(repo)}/actions/runs/${checkNumber(runId)}/pending_deployments`);
  // Directory listing from the contents API on a branch; [] when the folder or branch does not exist.
  api.listDir = async (repo, path, ref) => {
    try {
      const v = await api.get(`${checkRepo(repo)}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`);
      return Array.isArray(v) ? v : [];
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return [];
      throw e;
    }
  };

  // ---------- v4: setup, settings, engine, stop the line (CONTRACTS.md sections 35 to 38) ----------

  api.listRunArtifacts = async (repo, runId) => (await api.get(`${checkRepo(repo)}/actions/runs/${checkNumber(runId)}/artifacts?per_page=30`)).artifacts || [];
  // Latest published release of a repository; null when it has none or cannot be seen.
  api.latestRelease = async (repo) => {
    try {
      return await api.get(`${checkRepo(repo)}/releases/latest`);
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return null;
      throw e;
    }
  };
  api.listOpenPulls = async (repo) => api.get(`${checkRepo(repo)}/pulls?state=open&per_page=50`);
  api.branchSha = async (repo, branch) => (await api.get(`${checkRepo(repo)}/git/ref/heads/${encodePath(branch)}`)).object.sha;
  api.createBranch = async (repo, name, sha) => {
    if (!/^[\w.-]+(\/[\w.-]+)*$/.test(name) || name.includes('..')) throw new GitHubError(0, `Not a branch name: ${name}`);
    if (!/^[0-9a-f]{40}$/.test(String(sha))) throw new GitHubError(0, 'Not a commit sha.');
    return send('POST', `${checkRepo(repo)}/git/refs`, { ref: `refs/heads/${name}`, sha });
  };
  api.createPullRequest = async (repo, { title, head, base, body }) => send('POST', `${checkRepo(repo)}/pulls`, { title, head, base, body });

  // Repository variables (Actions). getVariable returns the value, or null when the variable does not exist.
  const checkVar = (name) => {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) throw new GitHubError(0, `Not a variable name: ${name}`);
    return name;
  };
  api.getVariable = async (repo, name) => {
    try {
      return (await api.get(`${checkRepo(repo)}/actions/variables/${checkVar(name)}`)).value;
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return null;
      throw e;
    }
  };
  // Lists at most one variable: succeeds only for people who may read variables (403 or 404 otherwise).
  api.probeVariables = async (repo) => { await api.get(`${checkRepo(repo)}/actions/variables?per_page=1`); };
  api.createVariable = async (repo, name, value) => send('POST', `${checkRepo(repo)}/actions/variables`, { name: checkVar(name), value });
  api.updateVariable = async (repo, name, value) => send('PATCH', `${checkRepo(repo)}/actions/variables/${checkVar(name)}`, { name, value });
  api.deleteVariable = async (repo, name) => send('DELETE', `${checkRepo(repo)}/actions/variables/${checkVar(name)}`);
  api.defaultBranch = async (repo) => (await api.get(checkRepo(repo))).default_branch;
  return api;
}
