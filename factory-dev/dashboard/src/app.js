// Dashboard v0 (read-only). Hash routes: #/ board, #/item/<n>, #/item/<n>/spec.
// All data comes from api.github.com with the token the person pasted (kept in sessionStorage only).
import { createApi, GitHubError } from './api.js';
import { parseRoute } from './model.js';
import { h, note } from './dom.js';
import { boardView, itemView, specView } from './views.js';

const TOKEN_KEY = 'factory-dashboard-token';
const THEME_KEY = 'factory-theme';
const REFRESH_MS = 60000;

const ctx = {
  config: null,
  labels: null,
  api: null,
  filters: { app: '', type: '' },
  rerender: () => render(),
};
let renderId = 0;
let routeKey = '';
let lastUpdated = null;

const $ = (id) => document.getElementById(id);
const main = $('app');

// ---------- config and token ----------

async function loadConfig() {
  const valid = (c) => c && typeof c.owner === 'string' && typeof c.repo === 'string' && /^[\w.-]+$/.test(c.owner) && /^[\w.-]+$/.test(c.repo);
  try {
    const res = await fetch('config.json', { cache: 'no-store' });
    if (res.ok) {
      const c = await res.json();
      if (valid(c)) return { title: 'Factory', ...c };
    }
  } catch (e) { // slop-guard: allow swallowed-exceptions
    // no config.json: use the query string
  }
  const q = new URLSearchParams(location.search);
  const c = { owner: q.get('owner') || '', repo: q.get('repo') || '', title: q.get('title') || 'Factory' };
  return valid(c) ? c : null;
}

const getToken = () => {
  try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
};
const setToken = (t) => {
  try { if (t) sessionStorage.setItem(TOKEN_KEY, t); else sessionStorage.removeItem(TOKEN_KEY); } catch (e) { /* private mode */ } // slop-guard: allow swallowed-exceptions
};

function signInView() {
  const input = h('input', {
    class: 'input', id: 'token-input', type: 'password', autocomplete: 'off', spellcheck: 'false',
    placeholder: 'github_pat_...', 'aria-describedby': 'token-help', required: true,
  });
  const form = h('form', { class: 'form' },
    h('div', { class: 'field' }, h('label', { for: 'token-input' }, 'Personal access token'), input),
    h('p', { class: 'small muted', id: 'token-help' },
      `Use a fine-grained token with read access to ${ctx.config.owner}/${ctx.config.repo} (Contents, Issues, Pull requests, Checks: read) and to the app repositories you want to see.`),
    h('div', { class: 'btns' }, h('button', { class: 'btn primary', type: 'submit' }, 'Sign in')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const token = input.value.trim();
    if (!token) return;
    setToken(token);
    input.value = '';
    start();
  });
  return h('div', { class: 'signin' }, h('div', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('h2', {}, 'Sign in')),
    h('div', { class: 'panel-body' },
      form,
      h('p', { class: 'small muted' }, 'The token stays in this tab (sessionStorage) and is sent only to api.github.com. Closing the tab forgets it. Nothing is stored on a server.'),
      h('p', { class: 'small muted' }, '"Sign in with the factory App" comes in v4. Until then, this paste form is how the read-only dashboard signs in.'))));
}

// ---------- render loop ----------

function setChrome(signedIn) {
  $('signout-btn').hidden = !signedIn;
  $('refresh-btn').hidden = !signedIn;
  $('nav-board').setAttribute('aria-current', 'page');
  if (ctx.config) {
    $('brand-word').textContent = ctx.config.title || 'Factory';
    document.title = `${ctx.config.title || 'Factory'} dashboard`;
  }
  if (!signedIn) $('stamp').textContent = '';
}

function showError(e) {
  const left = ctx.api && ctx.api.rateLimit ? ctx.api.rateLimit.remaining : null;
  main.replaceChildren(h('div', { class: 'stack' },
    h('div', { class: 'crumb' }, h('a', { href: '#/' }, 'Board')),
    note('bad', h('b', {}, 'Could not load this page.'), ' ', e instanceof GitHubError ? e.message : `Unexpected error: ${e.message}`,
      left !== null && left < 200 ? h('p', { class: 'small' }, `Only ${left} GitHub requests left this hour.`) : null),
    e instanceof GitHubError && e.status === 401 ? h('div', {}, h('button', { class: 'btn', type: 'button', onclick: signOut }, 'Sign out')) : null));
}

async function render() {
  const id = ++renderId;
  if (!ctx.config) {
    setChrome(false);
    main.replaceChildren(note('bad', h('b', {}, 'No factory configured.'), ' Add a config.json (see config.json.example) or open this page with ?owner=ORG&repo=FACTORY_REPO.'));
    return;
  }
  if (!getToken() || !ctx.api || !ctx.labels) {
    setChrome(false);
    main.replaceChildren(signInView());
    return;
  }
  setChrome(true);
  const route = parseRoute(location.hash);
  const key = `${route.view}:${route.number || ''}`;
  if (key !== routeKey) {
    main.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    window.scrollTo(0, 0);
    routeKey = key;
  }
  try {
    const node = route.view === 'item' ? await itemView(ctx, route.number)
      : route.view === 'spec' ? await specView(ctx, route.number)
      : await boardView(ctx);
    if (id !== renderId) return; // a newer render started
    main.replaceChildren(node);
    lastUpdated = new Date();
    $('stamp').textContent = `Updated ${lastUpdated.toLocaleTimeString()}`;
  } catch (e) {
    if (id === renderId) showError(e);
  }
}

function signOut() {
  setToken('');
  ctx.api = null;
  routeKey = '';
  lastUpdated = null;
  render();
}

async function start() {
  const token = getToken();
  ctx.api = token ? createApi({ token }) : null;
  if (token && !ctx.labels) {
    try {
      ctx.labels = await (await fetch('labels.json')).json();
    } catch (e) {
      main.replaceChildren(note('bad', 'Could not load labels.json.'));
      return;
    }
  }
  render();
}

async function init() {
  $('theme-btn').addEventListener('click', () => {
    const dark = document.documentElement.dataset.theme !== 'dark';
    if (dark) document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    try { localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light'); } catch (e) { /* storage blocked: theme just isn't remembered */ } // slop-guard: allow swallowed-exceptions
  });
  $('signout-btn').addEventListener('click', signOut);
  $('refresh-btn').addEventListener('click', () => render());
  window.addEventListener('hashchange', () => render());

  // Refresh every 60 s while the tab is visible (and nobody has a dropdown open).
  setInterval(() => {
    const busy = document.activeElement && document.activeElement.tagName === 'SELECT';
    if (document.visibilityState === 'visible' && getToken() && !busy) render();
  }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && getToken() && lastUpdated && Date.now() - lastUpdated > REFRESH_MS) render();
  });

  ctx.config = await loadConfig();
  start();
}

init();
