'use strict';
// Picks the token and bot login for a job by identity mode (ADR-040, CONTRACTS.md identity section).
const fs = require('fs');

const MODES = ['github-token', 'client-app', 'client-token'];

// What the built-in token cannot do. Each entry is the phrase used in the failure message.
const NEEDS = {
  'cross-repo': 'cross-repo access',
  'workflow-files': 'workflow-file changes',
  'ruleset-bypass': 'a ruleset bypass',
  'dependabot-alerts': 'Dependabot alerts access',
  'variables-write': 'writing repository variables',
  'pages-write': 'Pages and repository settings changes',
};

class IdentityError extends Error {}

function parseNeeds(text) {
  const list = String(text || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const n of list) {
    if (!NEEDS[n]) throw new IdentityError(`Unknown identity need "${n}". Known needs: ${Object.keys(NEEDS).join(', ')}.`);
  }
  return list;
}

function parseMode(text) {
  const mode = String(text || '').trim() || 'github-token';
  if (!MODES.includes(mode)) throw new IdentityError(`Unknown FACTORY_IDENTITY "${mode}". Use ${MODES.join(', ')}.`);
  return mode;
}

async function lookupLogin(token, fetchFn, apiUrl) {
  let res;
  try {
    res = await fetchFn(`${apiUrl}/user`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'lumen-factory-identity' },
    });
  } catch (e) {
    throw new IdentityError(`Could not look up the user of FACTORY_CLIENT_TOKEN (GET /user failed: ${e.message}).`);
  }
  if (!res.ok) throw new IdentityError(`Could not look up the user of FACTORY_CLIENT_TOKEN (GET /user returned ${res.status}). Check that the token is valid and has not expired.`);
  const body = await res.json();
  if (!body || !body.login) throw new IdentityError('Could not look up the user of FACTORY_CLIENT_TOKEN (GET /user returned no login).');
  return body.login;
}

// Returns { token, botLogin }. Throws IdentityError with a one-line message.
async function pick({ mode, appToken, appSlug, clientToken, fallbackToken, needs, fetchFn = globalThis.fetch, apiUrl = 'https://api.github.com' }) {
  const m = parseMode(mode);
  const list = parseNeeds(needs);
  if (m === 'github-token') {
    if (list.length) {
      throw new IdentityError(`This step needs a client identity (${NEEDS[list[0]]}${list.length > 1 ? `, ${list.slice(1).map((n) => NEEDS[n]).join(', ')}` : ''}). Set the FACTORY_IDENTITY variable to client-app or client-token, or do this change in Person mode (Claude Code on a developer's machine).`);
    }
    if (!fallbackToken) throw new IdentityError('No built-in token was passed (fallback-token is empty).');
    return { token: fallbackToken, botLogin: 'github-actions[bot]' };
  }
  if (m === 'client-app') {
    if (!appToken) throw new IdentityError('FACTORY_IDENTITY is client-app but no App token was created. Set the secrets FACTORY_APP_ID and FACTORY_APP_PRIVATE_KEY, or set FACTORY_IDENTITY to github-token.');
    if (!appSlug) throw new IdentityError('FACTORY_IDENTITY is client-app but the App slug is empty, so the factory bot login is unknown.');
    return { token: appToken, botLogin: `${appSlug}[bot]` };
  }
  if (!clientToken) throw new IdentityError('FACTORY_IDENTITY is client-token but the secret FACTORY_CLIENT_TOKEN is not set. Add it, or set FACTORY_IDENTITY to github-token.');
  return { token: clientToken, botLogin: await lookupLogin(clientToken, fetchFn, apiUrl) };
}

function mask(values) {
  for (const v of values) if (v) process.stdout.write(`::add-mask::${v}\n`);
}

async function main(env = process.env) {
  const input = {
    mode: env.IDENTITY_MODE,
    appToken: env.IDENTITY_APP_TOKEN,
    appSlug: env.IDENTITY_APP_SLUG,
    clientToken: env.IDENTITY_CLIENT_TOKEN,
    fallbackToken: env.IDENTITY_FALLBACK_TOKEN,
    needs: env.IDENTITY_NEEDS,
    apiUrl: env.GITHUB_API_URL || 'https://api.github.com',
  };
  mask([input.appToken, input.clientToken, input.fallbackToken]);
  try {
    const { token, botLogin } = await pick(input);
    mask([token]);
    if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `token=${token}\nbot-login=${botLogin}\n`);
    if (env.GITHUB_ENV) fs.appendFileSync(env.GITHUB_ENV, `FACTORY_BOT_LOGIN=${botLogin}\n`);
    process.stdout.write(`Identity: ${parseMode(input.mode)}, bot login ${botLogin}\n`);
  } catch (e) {
    if (!(e instanceof IdentityError)) throw e;
    process.stdout.write(`::error title=Factory identity::${e.message}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { MODES, NEEDS, IdentityError, parseNeeds, parseMode, lookupLogin, pick, main };
