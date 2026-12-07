// "Sign in with GitHub" (CONTRACTS.md section 38). Pure helpers plus one fetch to the sign-in helper.
// The code goes only to the helper (auth_helper_url); the token goes only to api.github.com. Nothing here logs either.

export const STATE_KEY = 'factory-dashboard-state';
const AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';

// {helperUrl, clientId} when config.json has both and they look right; otherwise null (token paste only).
export function authConfig(config) {
  if (!config || typeof config.auth_helper_url !== 'string' || typeof config.client_id !== 'string') return null;
  let url;
  try {
    url = new URL(config.auth_helper_url);
  } catch (e) { // slop-guard: allow swallowed-exceptions
    return null; // an unusable value just turns the button off
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  if (url.username || url.password || url.hash) return null;
  if (!/^[\w.-]+$/.test(config.client_id)) return null;
  return { helperUrl: url.href, clientId: config.client_id };
}

// Random state, hex. randomBytes is injectable for tests.
export function newState(randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  return Array.from(randomBytes(16), (b) => b.toString(16).padStart(2, '0')).join('');
}

// The GitHub page that asks the person to authorize. No redirect_uri: GitHub uses the App's registered callback URL.
export function authorizeUrl(clientId, state) {
  return `${AUTHORIZE_URL}?${new URLSearchParams({ client_id: clientId, state })}`;
}

// location.search -> null when this is not a return from GitHub, else {code, state, error, rest}.
// rest is the query string without the sign-in parameters (to put back in the address bar).
export function parseReturn(search) {
  const q = new URLSearchParams(search || '');
  if (!q.has('code') && !q.has('error')) return null;
  const out = { code: q.get('code') || '', state: q.get('state') || '', error: q.get('error') || '' };
  for (const k of ['code', 'state', 'error', 'error_description', 'error_uri']) q.delete(k);
  const rest = q.toString();
  return { ...out, rest: rest ? `?${rest}` : '' };
}

// Checks the returned state against the one kept in sessionStorage. Returns an error text or '' when fine.
export function checkReturn(ret, expectedState) {
  if (ret.error) return ret.error === 'access_denied' ? 'Sign-in was cancelled on GitHub.' : 'GitHub did not complete the sign-in.';
  if (!ret.code || !ret.state || !expectedState || ret.state !== expectedState) return 'Sign-in could not be verified (the state did not match). Start again.';
  return '';
}

const HELPER_MESSAGES = {
  invalid_code: 'GitHub rejected the sign-in code (used twice or expired). Start again.',
  helper_misconfigured: 'The sign-in helper is not set up correctly (client ID or secret). Ask whoever deployed it.',
  not_configured: 'The sign-in helper is not configured. Ask whoever deployed it.',
  forbidden: 'The sign-in helper does not accept this dashboard address. Ask whoever deployed it.',
};

// Sends the code to the helper and returns the user token. Throws an Error with a short, safe message.
export async function exchangeCode(helperUrl, code, fetchImpl = (...a) => globalThis.fetch(...a)) {
  let res;
  try {
    res = await fetchImpl(helperUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch (e) {
    throw new Error('Could not reach the sign-in helper. Check its address, or paste a token instead.');
  }
  let body = null;
  try {
    body = await res.json();
  } catch (e) { // slop-guard: allow swallowed-exceptions
    body = null; // the status code below still decides
  }
  if (res.ok && body && typeof body.access_token === 'string' && body.access_token) return body.access_token;
  const known = body && typeof body.error === 'string' ? HELPER_MESSAGES[body.error] : '';
  throw new Error(known || `The sign-in helper answered ${res.status}. Try again, or paste a token instead.`);
}
