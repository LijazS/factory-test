// Setup, Settings and Engine pages, and the stop-the-line controls, all from the snapshot (ADR-041). Text from GitHub goes in
// as text; release notes go through the escaping markdown renderer. Every action is a link to GitHub.
import * as A from './admin-model.js';
import * as H from './handoff.js';
import * as S from './snapshot.js';
import { h, markdown, ext, chip, note, panel } from './dom.js';
import { handoffLink, flash } from './actions.js';

const when = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString() : iso || '';
};
const head = (title, sub) => h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, title), sub && h('div', { class: 'sub' }, sub)));

// ---------- Setup ----------

export function setupView(ctx) {
  const repo = S.repoName(ctx.snap);
  const run = ctx.snap.setup;
  const workflowUrl = H.workflowUrl(repo, 'factory-setup.yml');
  if (!run) {
    return h('div', { class: 'stack' }, head('Setup', 'Is this factory ready to run?'),
      note('', 'No factory-setup run found. Run the ', ext(workflowUrl, 'factory-setup workflow'), ' (mode check to only look, apply to fix what it can). Its summary lists each item, its status and how to fix it.'));
  }
  return h('div', { class: 'stack' }, head('Setup', 'The latest factory-setup run'),
    panel('Latest run', h('div', { class: 'panel-body stack' },
      h('div', {}, chip(run.outcome, run.kind), ' ', h('span', { class: 'small muted' }, `${run.event || ''} ${when(run.created_at)}`.trim())),
      h('p', {}, ext(run.url, 'Open the run page'), ' to read the checklist (item, status, how to fix) in its job summary.'),
      h('p', {}, handoffLink(H.runWorkflowHandoff(repo, 'factory-setup.yml', { mode: 'check' }), { label: 'Run factory-setup again' }), ' (mode check only looks).'))),
    note('', h('b', {}, 'Why the checklist is not shown here. '), 'The checklist is in the run\'s job summary, which has no API, so the dashboard shows the run and links to its summary instead.'));
}

// ---------- Settings ----------

export function settingsView(ctx) {
  const { snap } = ctx;
  const repo = S.repoName(snap);
  const s = snap.settings;
  if (!s || !s.found) {
    return h('div', { class: 'stack' }, head('Settings'), note('', `No ${s ? s.path : 'factory.yml'} on ${snap.repo.default_branch}. Add one (the template has an example), then it shows up here. If the file lives elsewhere, set config_path in the factory-pages workflow.`));
  }
  const autonomy = s.apps.length === 0 ? h('div', { class: 'panel-body small muted' }, 'No apps in the file.')
    : h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['App', 'Criticality', 'Autonomy', 'Repos'].map((c) => h('th', {}, c)))),
      h('tbody', {}, s.apps.map((a) => h('tr', {}, h('td', { class: 'id' }, a.name), h('td', {}, a.criticality || '—'), h('td', {}, chip(a.autonomy || 'not set', 'plain')), h('td', { class: 'mono small' }, a.repos.join(', ') || '—'))))));
  const kv = h('dl', { class: 'kv' },
    h('dt', {}, 'Policy mode'), h('dd', {}, s.mode || '—'),
    h('dt', {}, 'Identity'), h('dd', {}, s.identity),
    h('dt', {}, 'Engine ref'), h('dd', {}, s.engine_ref || '—'),
    h('dt', {}, 'Finding titles on this site'), h('dd', {}, s.show_finding_titles ? 'shown' : 'hidden (counts only)'),
    Object.entries(s.limits).flatMap(([k, v]) => [h('dt', {}, `limit: ${k}`), h('dd', {}, String(v))]),
    Object.entries(s.budgets).flatMap(([k, v]) => [h('dt', {}, `budget: ${k}`), h('dd', {}, String(v))]));
  return h('div', { class: 'stack' }, head('Settings', `${s.path} on ${snap.repo.default_branch}`),
    panel('Policies and budgets', h('div', { class: 'panel-body' }, kv)),
    panel('Autonomy per app', autonomy),
    panel('Change it', h('div', { class: 'panel-body stack' },
      h('p', { class: 'small muted' }, `GitHub's editor proposes the change as a pull request into ${snap.repo.default_branch}; nothing changes until it is merged.`),
      h('div', { class: 'btns' }, handoffLink(H.linkHandoff(H.editFileUrl(repo, snap.repo.default_branch, s.path), 'Edit on GitHub'), { cls: 'btn sm primary' })))));
}

// ---------- Engine ----------

const STATUS_TEXT = {
  current: ['done', 'Up to date'],
  behind: ['gate', 'A newer engine release is available'],
  ahead: ['', 'Ahead of the latest release'],
  unknown: ['', 'Cannot compare'],
};

export function engineView(ctx) {
  const { snap } = ctx;
  const repo = S.repoName(snap);
  const e = snap.engine || { version: '', upstream: null, sync_prs: [] };
  const upstream = A.upstreamFrom(ctx.config);
  const release = e.upstream;
  const [kind, text] = STATUS_TEXT[release ? A.engineStatus(e.version, release.tag) : 'unknown'];
  const searchUrl = `https://github.com/${repo}/pulls?${new URLSearchParams({ q: 'is:pr is:open sync-engine' })}`;
  return h('div', { class: 'stack' }, head('Engine', 'The engine version this factory runs'),
    panel('Version', h('div', { class: 'panel-body stack' },
      h('p', {}, 'In this repository (VERSION): ', h('b', {}, e.version || 'not found')),
      !upstream && note('', 'No upstream set. Add ', h('code', {}, 'engine_upstream'), ' (owner/name of the engine repository) to the factory-pages workflow to compare with its latest release.'),
      upstream && !release && note('', `${upstream} has no published release the snapshot could read.`),
      release && h('div', {},
        h('p', {}, `Latest release of ${release.repo}: `, ext(release.url, release.tag || 'release'), release.published_at ? ` (${when(release.published_at)})` : ''),
        h('p', {}, chip(text, kind)),
        release.notes && h('details', {}, h('summary', {}, 'Release notes'), markdown(String(release.notes).slice(0, 4000)))))),
    panel('Engine update pull requests', h('div', { class: 'panel-body stack' },
      e.sync_prs.length
        ? h('ul', { class: 'list' }, e.sync_prs.map((p) => h('li', {}, ext(p.url, `#${p.number} ${p.title}`))))
        : h('p', { class: 'small muted' }, 'No open sync-engine pull request.'),
      h('p', { class: 'small' }, ext(searchUrl, 'Search for sync-engine pull requests on GitHub')))));
}

// ---------- Stop the line ----------

// Shows the red banner (with Resume) or the Stop button. Both are links: the variable page works in every identity mode (repo admins),
// and the note names the /factory command for factories that have a client identity.
export function updateStopLine(ctx, { banner, button }) {
  const repo = S.repoName(ctx.snap);
  const stop = ctx.snap.stop;
  button.hidden = stop.stopped;
  banner.hidden = !stop.stopped;
  if (!stop.stopped) {
    const hand = H.stopHandoff(repo);
    button.setAttribute('href', hand.href);
    button.onclick = () => flash(`${hand.note} Or comment ${hand.command} on any issue (needs a client identity).`);
    return;
  }
  const hand = H.resumeHandoff(repo);
  banner.replaceChildren(note('bad',
    h('b', {}, 'The factory is stopped. '), `Workflows exit at their first job until someone resumes it (${A.STOP_VARIABLE}: ${stop.value}). `,
    handoffLink(hand, { label: 'Resume on GitHub' }),
    h('span', { class: 'small' }, ` Or comment ${hand.command} on any issue (needs a client identity).`)));
}
