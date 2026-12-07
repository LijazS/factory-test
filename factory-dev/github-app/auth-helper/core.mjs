// Sign-in helper, shared logic (ADR-019, CONTRACTS.md section 38).
// Turns the sign-in code that GitHub gave the dashboard into a user token, using the App's client secret.
// Stores nothing, logs nothing (no code, no token, no secret ever reaches a log line), calls only github.com.
// The Cloudflare Worker (worker.mjs) and the AWS Lambda (lambda.mjs) only translate requests and responses.
//
// Environment (the platform's secret store holds CLIENT_SECRET):
//   CLIENT_ID          GitHub App client ID (public)
//   CLIENT_SECRET      GitHub App client secret (secret)
//   DASHBOARD_ORIGIN   e.g. https://acme.github.io  (the only origin that may call the helper)

export const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
export const MAX_BODY_CHARS = 2048;
const CODE_PATTERN = /^[A-Za-z0-9_.-]{8,200}$/;

// Environment -> {config} or {error}. DASHBOARD_ORIGIN must be a bare https origin (http only for localhost).
export function readConfig(env) {
  const { CLIENT_ID: clientId, CLIENT_SECRET: clientSecret, DASHBOARD_ORIGIN: rawOrigin } = env || {};
  if (!clientId || !clientSecret || !rawOrigin) return { error: 'not_configured' };
  let url;
  try {
    url = new URL(rawOrigin);
  } catch (e) { // slop-guard: allow swallowed-exceptions
    return { error: 'not_configured' }; // the reason stays out of the answer; the deployer sees it in the platform's config
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const okScheme = url.protocol === 'https:' || (url.protocol === 'http:' && local);
  if (!okScheme || url.origin === 'null' || /^\/?$/.test(url.pathname) === false) return { error: 'not_configured' };
  return { config: { clientId, clientSecret, origin: url.origin } };
}

// CORS headers for the one allowed origin. Never "*".
export function corsHeaders(config) {
  return {
    'Access-Control-Allow-Origin': config.origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

// Request body text -> {code} or {error}.
export function parseCodeBody(text) {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_BODY_CHARS) return { error: 'bad_request' };
  let value;
  try {
    value = JSON.parse(text);
  } catch (e) { // slop-guard: allow swallowed-exceptions
    return { error: 'bad_request' };
  }
  const code = value && typeof value === 'object' ? value.code : undefined;
  if (typeof code !== 'string' || !CODE_PATTERN.test(code)) return { error: 'bad_request' };
  return { code };
}

// The call to GitHub that swaps the code for a token. The secret goes only into this request body.
export function buildExchangeRequest(config, code) {
  return {
    url: GITHUB_TOKEN_URL,
    init: {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: config.clientId, client_secret: config.clientSecret, code }),
    },
  };
}

// GitHub's own error names -> our status and a short code. Nothing from GitHub's text is passed on.
export function mapError(githubError) {
  switch (githubError) {
    case 'bad_verification_code': return { status: 400, error: 'invalid_code' };
    case 'incorrect_client_credentials':
    case 'redirect_uri_mismatch':
    case 'unauthorized_client': return { status: 500, error: 'helper_misconfigured' };
    default: return { status: 502, error: 'github_error' };
  }
}

// GitHub's answer (status and body text) -> {status, body}. Only the fields the dashboard needs leave here.
export function shapeResponse(githubStatus, text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) { // slop-guard: allow swallowed-exceptions
    return { status: 502, body: { error: 'github_bad_response' } };
  }
  if (!json || typeof json !== 'object') return { status: 502, body: { error: 'github_bad_response' } };
  if (typeof json.error === 'string') {
    const m = mapError(json.error);
    return { status: m.status, body: { error: m.error } };
  }
  if (githubStatus !== 200 || typeof json.access_token !== 'string' || !json.access_token) {
    return { status: 502, body: { error: 'github_error' } };
  }
  const body = { access_token: json.access_token, token_type: 'bearer' };
  if (Number.isFinite(json.expires_in)) body.expires_in = json.expires_in;
  return { status: 200, body };
}

const replyHeaders = (extra) => ({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
const json = (status, body, extra) => ({ status, headers: replyHeaders(extra), body: JSON.stringify(body) });

// req: {method, origin, contentType, body}. Returns {status, headers, body (string)}.
// fetchImpl is injectable for tests.
export async function handleRequest(req, env, fetchImpl = (...a) => globalThis.fetch(...a)) {
  const read = readConfig(env);
  if (read.error) return json(500, { error: read.error });
  const { config } = read;
  const method = String(req.method || '').toUpperCase();
  const fromDashboard = req.origin === config.origin;

  if (!fromDashboard) return json(403, { error: 'forbidden' }); // no CORS headers: the browser hides this from other pages
  const cors = corsHeaders(config);
  if (method === 'OPTIONS') return { status: 204, headers: cors, body: '' };
  if (method !== 'POST') return json(405, { error: 'method_not_allowed' }, { ...cors, Allow: 'POST, OPTIONS' });
  if (!/^application\/json\s*(;|$)/i.test(String(req.contentType || ''))) return json(415, { error: 'bad_request' }, cors);

  const parsed = parseCodeBody(req.body);
  if (parsed.error) return json(400, { error: parsed.error }, cors);

  const { url, init } = buildExchangeRequest(config, parsed.code);
  let res;
  let text;
  try {
    res = await fetchImpl(url, init);
    text = await res.text();
  } catch (e) { // slop-guard: allow swallowed-exceptions
    return json(502, { error: 'github_unreachable' }, cors); // e could echo the request; it is not logged or returned
  }
  const shaped = shapeResponse(res.status, text);
  return json(shaped.status, shaped.body, cors);
}
