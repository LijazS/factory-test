// Tiny GitHub REST client. The token is sent only to api.github.com and is never logged or put in errors.

const API_BASE = 'https://api.github.com';
const API_VERSION = '2022-11-28';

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

  // Returns {value, next}. accept 'raw' returns text; default returns JSON.
  async function request(path, { raw = false } = {}) {
    const url = urlFor(path);
    const accept = raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json';
    const key = `${accept}|${url}`;
    const hit = cache.get(key);
    const headers = {
      Accept: accept,
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': API_VERSION,
    };
    if (hit && hit.etag) headers['If-None-Match'] = hit.etag;
    let res;
    try {
      res = await doFetch(url, { headers });
    } catch (e) {
      throw new GitHubError(0, 'Could not reach api.github.com. Check your connection.');
    }
    const remaining = res.headers.get('x-ratelimit-remaining');
    if (remaining !== null) api.rateLimit = { remaining: Number(remaining), reset: Number(res.headers.get('x-ratelimit-reset')) || null };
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
  return api;
}
