// Deployments page (CONTRACTS.md section 33): ready-to-release items per app with a Release button,
// pending environment approvals, past releases and runbooks. Every write goes through a confirm dialog.
import { h, ext, chip, note, panel, markdown } from './dom.js';
import { confirmDialog, flash } from './actions.js';
import * as M from './model.js';

const factoryRepo = (ctx) => `${ctx.config.owner}/${ctx.config.repo}`;
const MAX_RELEASE_APPS = 8;
const MAX_PENDING_RUNS = 10;
const when = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString() : iso || '';
};

// ---------- ready to release ----------

function releaseButton(ctx, group) {
  const repo = factoryRepo(ctx);
  return h('button', { class: 'btn sm primary', type: 'button', onclick: () => confirmDialog({
    title: `Release ${group.app}?`,
    body: h('div', {},
      h('p', {}, `Runs ${M.RELEASE_WORKFLOW}. It builds the release notes, then waits for the production environment's reviewers (gate 3). These ${group.items.length} item${group.items.length === 1 ? '' : 's'} go out:`),
      h('ul', {}, group.items.map((i) => h('li', {}, `#${i.number} ${i.title}`)))),
    confirmLabel: 'Start release',
    run: async () => ctx.api.dispatchWorkflow(repo, M.RELEASE_WORKFLOW, await ctx.api.defaultBranch(repo), M.releaseInputs(group.app, group.items)),
    onDone: () => { flash(`Started ${M.RELEASE_WORKFLOW} for ${group.app}. The approval shows under pending approvals in a moment.`); ctx.rerender(); },
  }) }, 'Release');
}

function readyPanel(ctx, ready, only) {
  const groups = ready.groups.filter((g) => !only || g.app === only);
  const body = groups.length === 0 && ready.unassigned.length === 0
    ? h('div', { class: 'panel-body small muted' }, only ? `Nothing is ready to release for ${only}.` : 'Nothing is ready to release.')
    : h('div', { class: 'panel-body stack' },
      groups.map((g) => h('div', {},
        h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h3', {}, g.app), h('div', { class: 'sub' }, `${g.items.length} ready`)), releaseButton(ctx, g)),
        h('ul', { class: 'list' }, g.items.map((i) => h('li', {}, h('a', { href: `#/item/${i.number}` }, `#${i.number}`), ` ${i.title}`))))),
      !only && ready.unassigned.length > 0 && note('', `${ready.unassigned.length} ready item${ready.unassigned.length === 1 ? ' has' : 's have'} no app: label and cannot be released from here: ${ready.unassigned.map((i) => `#${i.number}`).join(', ')}.`));
  return panel('Ready to release', body);
}

// ---------- pending approvals ----------

function reviewButton(ctx, run, env, state) {
  const repo = factoryRepo(ctx);
  const approve = state === 'approved';
  return h('button', { class: approve ? 'btn sm primary' : 'btn sm', type: 'button', onclick: () => confirmDialog({
    title: `${approve ? 'Approve' : 'Reject'} ${env.name}?`,
    body: `${approve ? 'Lets' : 'Stops'} run ${run.id} (${run.title || run.workflow}) ${approve ? 'continue into' : 'from entering'} the environment ${env.name}. GitHub only accepts this from a listed reviewer.`,
    field: { label: approve ? 'Comment (optional)' : 'Comment (required)', rows: 3, required: !approve },
    confirmLabel: approve ? 'Approve' : 'Reject',
    run: (text) => ctx.api.reviewPendingDeployments(repo, run.id, { environmentIds: [env.id], state, comment: (text || '').trim() || 'Approved from the dashboard' }),
    onDone: () => { flash(`${approve ? 'Approved' : 'Rejected'} ${env.name} for run ${run.id}.`); ctx.rerender(); },
  }) }, approve ? 'Approve' : 'Reject');
}

function pendingPanel(ctx, pending) {
  const rows = pending.flatMap(({ run, envs, error }) => {
    if (error) return [h('tr', {}, h('td', { class: 't' }, ext(run.url, run.title || `run ${run.id}`)), h('td', { colspan: 3, class: 'small muted' }, error))];
    return envs.map((env) => h('tr', {},
      h('td', { class: 't' }, ext(run.url, run.title || `run ${run.id}`), h('div', { class: 'small muted' }, run.workflow)),
      h('td', {}, chip(env.name || 'environment', 'gate')),
      h('td', { class: 'small' }, env.canApprove ? 'You can review' : 'You are not a listed reviewer'),
      h('td', {}, h('div', { class: 'btns' }, reviewButton(ctx, run, env, 'approved'), reviewButton(ctx, run, env, 'rejected')))));
  });
  const body = rows.length === 0 ? h('div', { class: 'panel-body small muted' }, 'No release or ops run is waiting for approval.')
    : h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['Run', 'Environment', 'You', ''].map((c) => h('th', {}, c)))), h('tbody', {}, rows)));
  return panel('Pending approvals', body);
}

// ---------- past releases ----------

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
              h('td', { class: 'small' }, when(r.createdAt)),
              h('td', {}, r.items.map((n, i) => [i ? ' ' : '', h('a', { href: `#/item/${n}` }, `#${n}`)])),
              h('td', {}, r.approvedBy || '—'),
              h('td', {}, r.runUrl ? ext(r.runUrl, 'run') : '—'))))),
          b.releases.filter((r) => r.notes).slice(0, 1).map((r) => h('details', {}, h('summary', {}, `Notes for ${r.version || r.name}`), markdown(r.notes)))))));
  return panel('Past releases', body);
}

// ---------- runbooks ----------

function runButton(ctx, rb) {
  const repo = factoryRepo(ctx);
  const issue = h('input', { class: 'input', id: 'rb-issue', inputmode: 'numeric', placeholder: 'e.g. 42' });
  return h('button', { class: 'btn sm', type: 'button', onclick: () => confirmDialog({
    title: `Run runbook ${rb.name}?`,
    body: h('div', {},
      h('p', {}, `Runs ${M.OPS_WORKFLOW} with this runbook. The factory waits for the ops environment's approval, then runs only what the client configured for it. Nothing else can run in production.`),
      rb.description && h('p', {}, rb.description),
      h('div', { class: 'field' }, h('label', { for: 'rb-issue' }, 'Issue to comment on (optional)'), issue)),
    field: { label: 'Reason (required)', rows: 3, required: true },
    confirmLabel: 'Run runbook',
    run: async (reason) => ctx.api.dispatchWorkflow(repo, M.OPS_WORKFLOW, await ctx.api.defaultBranch(repo), M.opsInputs(rb.name, reason, issue.value)),
    onDone: () => { flash(`Started ${M.OPS_WORKFLOW} for ${rb.name}. It waits for approval.`); ctx.rerender(); },
  }) }, 'Run');
}

function runbooksPanel(ctx) {
  const list = M.runbooksFrom(ctx.config);
  const body = list.length === 0
    ? h('div', { class: 'panel-body small muted' }, 'No runbooks listed. Add "runbooks": [{"name": "...", "description": "..."}] to config.json to show the ops.runbooks of factory.yml here (the dashboard cannot read factory.yml). The factory still checks the name.')
    : h('ul', { class: 'list' }, list.map((rb) => h('li', {}, h('div', { class: 'pr-row' },
      h('div', { class: 't mono' }, rb.name), rb.description && h('div', { class: 'small muted' }, rb.description), runButton(ctx, rb)))));
  return panel('Runbooks', body);
}

// ---------- page ----------

async function loadPending(ctx, runs) {
  const waiting = runs.filter(M.isWaitingRun).slice(0, MAX_PENDING_RUNS).map((r) => M.summarizeRun(r));
  return Promise.all(waiting.map(async (run) => {
    try {
      return { run, envs: (await ctx.api.pendingDeployments(factoryRepo(ctx), run.id)).map(M.summarizePending).filter((e) => Number.isInteger(e.id)) };
    } catch (e) {
      return { run, envs: [], error: e.message };
    }
  }));
}

async function loadReleases(ctx, apps) {
  const repo = factoryRepo(ctx);
  return Promise.all(apps.map(async (app) => {
    const names = M.newestJson(await ctx.api.listDir(repo, `releases/${app}`, 'factory-data'));
    const releases = await Promise.all(names.map(async (name) => {
      try {
        const text = await ctx.api.readFile(repo, `releases/${app}/${name}`, 'factory-data');
        const r = text === null ? { error: 'missing' } : M.parseRelease(text);
        return { name, ...r };
      } catch (e) {
        return { name, error: e.message };
      }
    }));
    return { app, releases };
  }));
}

export async function deploymentsView(ctx, app = '') {
  const repo = factoryRepo(ctx);
  const [issues, runs, dirs] = await Promise.all([
    ctx.api.listIssuesByLabel(repo, 'stage:ready-to-release'),
    ctx.api.listRuns(repo),
    ctx.api.listDir(repo, 'releases', 'factory-data'),
  ]);
  const ready = M.readyByApp(issues);
  const pending = await loadPending(ctx, runs);
  const known = [...new Set([...ready.groups.map((g) => g.app), ...dirs.filter((d) => d.type === 'dir').map((d) => d.name)])].sort();
  const apps = (app ? [app] : known).filter((a) => /^[\w.-]{1,80}$/.test(a)).slice(0, MAX_RELEASE_APPS);
  const blocks = await loadReleases(ctx, apps);
  return h('div', {},
    h('div', { class: 'page-head' }, h('div', { class: 'grow' },
      h('h1', {}, app ? `Deployments: ${app}` : 'Deployments'),
      h('div', { class: 'sub' }, `${repo} · ${M.RELEASE_WORKFLOW} · ${M.OPS_WORKFLOW}`, app && [' · ', h('a', { href: '#/deployments' }, 'All apps')]))),
    readyPanel(ctx, ready, app),
    pendingPanel(ctx, pending),
    releasesPanel(blocks),
    runbooksPanel(ctx));
}
