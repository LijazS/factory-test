// Deployments page (CONTRACTS.md section 33): ready-to-release items per app, runs waiting for approval, past releases
// and runbooks, all from the snapshot. Release, Review and Run are links to GitHub's own pages (ADR-041): GitHub cannot
// pre-fill "Run workflow", so each link says what to enter.
import { h, ext, chip, note, panel, markdown } from './dom.js';
import { handoffLink } from './actions.js';
import * as H from './handoff.js';
import * as M from './model.js';
import * as S from './snapshot.js';

const MAX_RELEASE_APPS = 8;
const when = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString() : iso || '';
};

function readyPanel(repo, ready, only) {
  const groups = ready.groups.filter((g) => !only || g.app === only);
  const body = groups.length === 0 && ready.unassigned.length === 0
    ? h('div', { class: 'panel-body small muted' }, only ? `Nothing is ready to release for ${only}.` : 'Nothing is ready to release.')
    : h('div', { class: 'panel-body stack' },
      groups.map((g) => h('div', {},
        h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h3', {}, g.app), h('div', { class: 'sub' }, `${g.items.length} ready`)),
          handoffLink(H.runWorkflowHandoff(repo, M.RELEASE_WORKFLOW, { app: g.app, issues: g.items.map((i) => i.number).join(',') }), { cls: 'btn sm primary', label: 'Release on GitHub' })),
        h('ul', { class: 'list' }, g.items.map((i) => h('li', {}, h('a', { href: `#/item/${i.number}` }, `#${i.number}`), ` ${i.title}`))))),
      !only && ready.unassigned.length > 0 && note('', `${ready.unassigned.length} ready item${ready.unassigned.length === 1 ? ' has' : 's have'} no app: label and cannot be released from here: ${ready.unassigned.map((i) => `#${i.number}`).join(', ')}.`));
  return panel('Ready to release', body);
}

function pendingPanel(waiting) {
  const body = waiting.length === 0 ? h('div', { class: 'panel-body small muted' }, 'No release or ops run is waiting for approval.')
    : h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['Run', 'Waiting since', ''].map((c) => h('th', {}, c)))),
      h('tbody', {}, waiting.map((r) => h('tr', {},
        h('td', { class: 't' }, ext(r.url, r.title || `run ${r.id}`), h('div', { class: 'small muted' }, r.workflow)),
        h('td', { class: 'small' }, when(r.created_at)),
        h('td', {}, handoffLink(H.linkHandoff(r.url, 'Review on GitHub', 'On the run page choose "Review deployments" to approve or reject. GitHub only accepts this from a listed reviewer.'), { cls: 'btn sm primary' })))))));
  return panel('Pending approvals', body);
}

function releasesPanel(blocks) {
  const body = blocks.length === 0 ? h('div', { class: 'panel-body small muted' }, 'No releases recorded yet. They are written to the factory-data branch (releases/<app>/).')
    : h('div', { class: 'panel-body stack' }, blocks.map((b) => h('div', {},
      h('h3', {}, b.app),
      b.releases.length === 0 ? h('p', { class: 'small muted' }, 'No releases yet.')
        : h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
          h('thead', {}, h('tr', {}, ['Version', 'When', 'Items', 'Approved by', 'Run'].map((c) => h('th', {}, c)))),
          h('tbody', {}, b.releases.map((r) => r.error
            ? h('tr', {}, h('td', { class: 'mono' }, r.name), h('td', { colspan: 4, class: 'small muted' }, `Could not read this file (${r.error}).`))
            : h('tr', {},
              h('td', { class: 'mono t' }, r.version || r.name),
              h('td', { class: 'small' }, when(r.created_at)),
              h('td', {}, r.items.map((n, i) => [i ? ' ' : '', h('a', { href: `#/item/${n}` }, `#${n}`)])),
              h('td', {}, r.approved_by || '—'),
              h('td', {}, r.run_url ? ext(r.run_url, 'run') : '—'))))),
          b.releases.filter((r) => r.notes).slice(0, 1).map((r) => h('details', {}, h('summary', {}, `Notes for ${r.version || r.name}`), markdown(r.notes)))))));
  return panel('Past releases', body);
}

function runbooksPanel(repo, runbooks) {
  const body = runbooks.length === 0
    ? h('div', { class: 'panel-body small muted' }, 'No runbooks in factory.yml (ops.runbooks).')
    : h('ul', { class: 'list' }, runbooks.map((rb) => h('li', {}, h('div', { class: 'pr-row' },
      h('div', { class: 't mono' }, rb.name), rb.description && h('div', { class: 'small muted' }, rb.description),
      handoffLink(H.runWorkflowHandoff(repo, M.OPS_WORKFLOW, { runbook: rb.name, reason: '<why>', issue: '<optional>' }), { label: 'Run on GitHub' })))));
  return panel('Runbooks', body);
}

export function deploymentsView(ctx, app = '') {
  const { snap } = ctx;
  const repo = S.repoName(snap);
  const ready = M.readyByApp(snap.items);
  const blocks = snap.releases.filter((b) => !app || b.app === app).slice(0, MAX_RELEASE_APPS);
  return h('div', {},
    h('div', { class: 'page-head' }, h('div', { class: 'grow' },
      h('h1', {}, app ? `Deployments: ${app}` : 'Deployments'),
      h('div', { class: 'sub' }, `${repo} · ${M.RELEASE_WORKFLOW} · ${M.OPS_WORKFLOW}`, app && [' · ', h('a', { href: '#/deployments' }, 'All apps')]))),
    readyPanel(repo, ready, app),
    pendingPanel(snap.waiting_runs),
    releasesPanel(blocks),
    runbooksPanel(repo, snap.runbooks));
}
