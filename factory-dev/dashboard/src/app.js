// Dashboard. Hash routes: #/ board, #/item/<n>, #/item/<n>/spec, #/new, #/runs, #/activity, #/security[?app=], #/qa, #/pentest, #/deployments[?app=], #/setup, #/settings, #/engine.
// All data comes from data/snapshot.json on the same origin (ADR-041). There is no sign-in, no token and no GitHub API call:
// every action is a link that opens GitHub (src/handoff.js).
import { parseRoute } from './model.js';
import { h, note } from './dom.js';
import * as S from './snapshot.js';
import * as H from './handoff.js';
import { notFoundView, boardView, itemView, specView, newRequestView, runsView, activityView, securityView, qaView, pentestView, deploymentsView } from './views.js';
import { setupView, settingsView, engineView, updateStopLine } from './admin.js';
import { flash } from './actions.js';

const THEME_KEY = 'factory-theme';
const REFRESH_MS = 60000;

const ctx = { config: null, labels: null, snap: null, filters: { app: '', type: '' }, rerender: () => render(), loadError: '' };
let renderId = 0;
let routeKey = '';

const $ = (id) => document.getElementById(id);
const main = $('app');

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

// Reads the snapshot again. A failed read keeps the last good one on screen and says so.
async function loadSnapshot() {
  try {
    const res = await fetch(S.SNAPSHOT_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status === 404 ? 'There is no snapshot yet. Run the factory-pages workflow on GitHub; it publishes data/snapshot.json.' : `The snapshot could not be read (HTTP ${res.status}).`);
    const checked = S.checkSnapshot(await res.json());
    if (checked.error) throw new Error(checked.error);
    ctx.snap = checked.snapshot;
    ctx.loadError = '';
  } catch (e) {
    ctx.loadError = e.message;
  }
}

function setChrome() {
  const ready = Boolean(ctx.snap);
  $('reload-btn').hidden = !ready;
  $('refresh-btn').hidden = !ready;
  if (!ready) { $('stop-btn').hidden = true; $('stopline').hidden = true; $('stale').hidden = true; $('stamp').textContent = ''; }
  const view = parseRoute(location.hash).view;
  const navFor = { board: 'board', item: 'board', spec: 'board', new: 'new', runs: 'runs', activity: 'activity', security: 'security', qa: 'qa', pentest: 'pentest', deployments: 'deployments', setup: 'setup', settings: 'settings', engine: 'engine' }[view];
  for (const name of ['board', 'new', 'runs', 'activity', 'security', 'qa', 'pentest', 'deployments', 'setup', 'settings', 'engine']) {
    if (name === navFor) $(`nav-${name}`).setAttribute('aria-current', 'page');
    else $(`nav-${name}`).removeAttribute('aria-current');
  }
  if (ctx.config) {
    $('brand-word').textContent = ctx.config.title || 'Factory';
    document.title = `${ctx.config.title || 'Factory'} dashboard`;
  }
  if (ready) {
    // Refresh opens GitHub's "Run workflow" page for factory-pages: it rebuilds the snapshot. Nothing runs from here.
    $('refresh-btn').setAttribute('href', H.workflowUrl(S.repoName(ctx.snap), 'factory-pages.yml'));
    $('refresh-btn').onclick = () => flash('On GitHub choose "Run workflow" for factory-pages. The new data appears here about a minute after it finishes; then press Reload.');
    const minutes = S.ageMinutes(ctx.snap);
    $('stamp').textContent = `Data as of ${new Date(ctx.snap.generated_at).toLocaleString()} (${S.ageText(minutes)})`;
    const stale = S.isStale(ctx.snap, ctx.config);
    $('stale').hidden = !stale && !ctx.loadError;
    $('stale').replaceChildren(stale || ctx.loadError ? note('gate',
      h('b', {}, stale ? 'This data is old. ' : 'Could not refresh. '),
      stale ? `It is from ${S.ageText(minutes)} and the factory publishes every ${S.scheduleMinutes(ctx.snap, ctx.config)} minutes, so the publishing workflow may be failing or stopped. Check factory-pages under Actions on GitHub. ` : '',
      ctx.loadError) : '');
  }
}

function showError() {
  main.replaceChildren(h('div', { class: 'stack' }, note('bad', h('b', {}, 'No data to show. '), ctx.loadError || 'The snapshot is missing.'),
    h('div', { class: 'btns' }, h('button', { class: 'btn', type: 'button', onclick: () => start() }, 'Try again'))));
}

function render() {
  const id = ++renderId;
  if (!ctx.config) {
    setChrome();
    main.replaceChildren(note('bad', h('b', {}, 'No factory configured.'), ' Add a config.json (see config.json.example) or open this page with ?owner=ORG&repo=FACTORY_REPO.'));
    return;
  }
  if (!ctx.snap) { setChrome(); showError(); return; }
  setChrome();
  const route = parseRoute(location.hash);
  const key = `${route.view}:${route.number || ''}:${route.app || ''}`;
  if (key !== routeKey) { window.scrollTo(0, 0); routeKey = key; }
  try {
    const node = route.view === 'item' ? itemView(ctx, route.number)
      : route.view === 'spec' ? specView(ctx, route.number)
      : route.view === 'new' ? newRequestView(ctx)
      : route.view === 'runs' ? runsView(ctx)
      : route.view === 'activity' ? activityView(ctx)
      : route.view === 'security' ? securityView(ctx, route.app)
      : route.view === 'qa' ? qaView(ctx)
      : route.view === 'pentest' ? pentestView(ctx)
      : route.view === 'deployments' ? deploymentsView(ctx, route.app)
      : route.view === 'setup' ? setupView(ctx)
      : route.view === 'settings' ? settingsView(ctx)
      : route.view === 'engine' ? engineView(ctx)
      : route.view === 'notfound' ? notFoundView('Page not found.', 'There is no page at this address.')
      : boardView(ctx);
    if (id !== renderId) return;
    main.replaceChildren(node);
    updateStopLine(ctx, { banner: $('stopline'), button: $('stop-btn') });
  } catch (e) {
    main.replaceChildren(note('bad', h('b', {}, 'Could not show this page.'), ` ${e.message}`));
  }
}

async function start() {
  if (!ctx.labels) {
    try {
      ctx.labels = await (await fetch('labels.json')).json();
    } catch (e) {
      main.replaceChildren(note('bad', 'Could not load labels.json.'));
      return;
    }
  }
  await loadSnapshot();
  render();
}

async function init() {
  $('theme-btn').addEventListener('click', () => {
    const dark = document.documentElement.dataset.theme !== 'dark';
    if (dark) document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    try { localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light'); } catch (e) { /* storage blocked: theme just isn't remembered */ } // slop-guard: allow swallowed-exceptions
  });
  $('reload-btn').addEventListener('click', () => start());
  window.addEventListener('hashchange', () => render());

  // Read the snapshot again every 60 s while the tab is visible and nobody is typing or choosing something.
  const busy = () => {
    const tag = document.activeElement ? document.activeElement.tagName : '';
    return ['SELECT', 'INPUT', 'TEXTAREA'].includes(tag) || Boolean(document.querySelector('details[open]')) || parseRoute(location.hash).view === 'new';
  };
  setInterval(() => { if (document.visibilityState === 'visible' && !busy()) start(); }, REFRESH_MS);

  ctx.config = await loadConfig();
  if (ctx.config) await start(); else render();
}

init();
