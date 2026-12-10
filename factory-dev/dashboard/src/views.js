// The screens. Each takes ctx = {config, labels, snap, filters, rerender} and returns a DOM node. They read only the
// snapshot (src/snapshot.js); every action is a link to GitHub built by src/handoff.js (ADR-041).
import * as M from './model.js';
import * as S from './snapshot.js';
import * as H from './handoff.js';
import { h, markdown, ext, chip, stageName, note, panel } from './dom.js';
import { handoffLink } from './actions.js';

const when = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString() : iso || '';
};
const btns = (...links) => h('div', { class: 'btns' }, links.filter(Boolean));
const select = (ctx, id, label, values, key, store) => {
  const sel = h('select', { class: 'input', id, 'aria-label': label },
    h('option', { value: '' }, `All ${label.toLowerCase()}s`),
    values.map((v) => h('option', { value: v, selected: v === store[key] }, v)));
  sel.addEventListener('change', () => { store[key] = sel.value; ctx.rerender(); });
  return h('div', { class: 'field' }, h('label', { for: id }, label), sel);
};

// A friendly page for a missing item or route, with a way back.
export function notFoundView(title, text) {
  return h('div', { class: 'stack' }, note('', h('b', {}, title), text ? ` ${text}` : ''), h('div', { class: 'btns' }, h('a', { class: 'btn', href: '#/' }, 'Back to the Board')));
}

// ---------- Board ----------

// Latest weekly report as metric tiles. The report is shown as written, so a metric the report workflow adds appears as a tile.
function reportPanel(snap) {
  if (!snap.report) return panel('Weekly report', h('div', { class: 'panel-body small muted' }, 'No weekly report yet. The factory writes one each week to the factory-data branch.'));
  const r = M.parseReport(snap.report.data);
  if (r.error) return panel('Weekly report', h('div', { class: 'panel-body' }, note('bad', r.error)));
  return panel(`Weekly report ${r.week || snap.report.name.replace(/\.json$/, '')}`, h('div', { class: 'panel-body' },
    h('div', { class: 'metrics' }, r.tiles.map((t) => h('div', { class: 'metric', title: t.title || null },
      h('div', { class: 'metric-v' }, t.value), h('div', { class: 'metric-l' }, t.label),
      !t.computable && h('div', { class: 'small muted' }, t.note ? `Not computable: ${t.note}` : 'Not computable'))))));
}

export function boardView(ctx) {
  const { snap } = ctx;
  const board = M.groupBoard(snap.items, ctx.labels, ctx.filters);
  const columns = board.columns.map((col) => {
    const limit = col.stage === 'released' || col.stage === 'rejected' ? 10 : Infinity;
    const shown = col.items.slice(0, limit);
    return h('div', { class: `st${col.gate ? ' gate' : ''}` },
      h('div', { class: 'st-head', title: col.description }, stageName(col.stage), h('span', { class: 'c' }, col.count)),
      h('div', { class: 'st-items' },
        shown.map((it) => h('a', { class: 'item', href: `#/item/${it.number}` },
          h('div', { class: 'k' }, `#${it.number}`),
          h('div', { class: 't' }, it.title),
          h('div', { class: 'm chips' },
            it.type && chip(it.type, 'plain'),
            it.app && chip(it.app, 'plain'),
            it.tier !== null && chip(`tier ${it.tier}`, 'plain'),
            it.proof && chip(it.proof.text, it.proof.kind),
            it.needsHuman && chip('needs human', 'gate'),
            it.blocked && chip('blocked', 'bad')))),
        col.count > shown.length && h('div', { class: 'st-more' }, `+${col.count - shown.length} more on GitHub`),
        col.count === 0 && h('div', { class: 'st-empty' }, 'Nothing here')));
  });
  return h('div', {},
    h('div', { class: 'page-head' }, h('div', { class: 'grow' },
      h('h1', {}, 'Board'),
      h('div', { class: 'sub' }, `${S.repoName(snap)} · ${board.total} work item${board.total === 1 ? '' : 's'}`))),
    reportPanel(snap),
    h('div', { class: 'toolbar' }, select(ctx, 'f-app', 'App', board.apps, 'app', ctx.filters), select(ctx, 'f-type', 'Type', board.types, 'type', ctx.filters)),
    h('div', { class: 'board-wrap' }, h('div', { class: 'line' }, columns)),
    snap.items.length === 0 && note('', 'No work items in this repository yet.'));
}

// ---------- Work item ----------

// Review, merge and revise happen on GitHub: each button opens the pull request (revise first copies its command).
function prButtons(p) {
  const comment = p.role === 'code'
    ? handoffLink(H.commentHandoff({ repo: p.repo, number: p.number, kind: 'pull', command: H.COMMANDS.revise(), label: 'Revise' }))
    : handoffLink(H.linkHandoff(`${H.pullUrl(p.repo, p.number)}#issuecomment-new`, 'Comment'));
  return btns(
    handoffLink(H.linkHandoff(H.pullFilesUrl(p.repo, p.number), 'Review', 'On GitHub press "Review changes" to approve or request changes.')),
    handoffLink(H.linkHandoff(H.pullUrl(p.repo, p.number), 'Merge', p.role === 'spec'
      ? 'Merging the spec pull request approves the spec (gate 1) and starts the build.'
      : 'Merging is gate 2. Branch protection and required checks still apply.')),
    comment);
}

export function prPanel(ctx, title, pulls) {
  const rows = pulls.map((p) => {
    if (p.error || p.merged_or_closed) {
      const text = p.error ? 'Not readable with the token the snapshot uses (for example a pull request in another repository). Open it on GitHub.' : 'Merged or closed.';
      return h('li', {}, h('div', { class: 'pr-row' }, h('div', { class: 't' }, ext(H.pullUrl(p.repo, p.number), `#${p.number} in ${p.repo}`)), h('div', { class: 'small muted' }, text)));
    }
    const stateKind = { merged: 'done', closed: 'bad', draft: 'plain', open: '' }[p.state];
    const checkKind = { passing: 'done', failing: 'bad', pending: 'run', none: 'plain', unknown: 'plain' }[p.checks];
    return h('li', {}, h('div', { class: 'pr-row' },
      h('div', { class: 't' }, ext(p.url, `#${p.number} ${p.title}`)),
      h('div', { class: 'small muted' }, M.refKey(p)),
      h('div', { class: 'chips' }, chip(M.PR_STATE_LABEL[p.state], stateKind), chip(M.PR_CHECKS_LABEL[p.checks], checkKind)),
      ['open', 'draft'].includes(p.state) && prButtons(p)));
  });
  return panel(title, h('ul', { class: 'list' }, rows));
}

export function itemView(ctx, number) {
  const { snap } = ctx;
  const item = S.findItem(snap, number);
  if (!item) return notFoundView(`Issue #${number} not found.`, 'It is not in the latest snapshot (the 300 most recently updated work items).');
  const repo = S.repoName(snap);
  const pulls = S.pullsOf(snap, item);
  const specPulls = pulls.filter((p) => p.role === 'spec');
  const codePulls = pulls.filter((p) => p.role === 'code');
  const timeline = item.stage ? M.stageTimeline(item.stage, item.type, ctx.labels) : [];
  const isOpen = item.state === 'open';
  const retry = isOpen && item.needs_human ? M.retryTarget(item.stage, item.type) : null;

  const kv = h('dl', { class: 'kv' },
    h('dt', {}, 'Type'), h('dd', {}, item.type || 'none'),
    h('dt', {}, 'Stage'), h('dd', {}, item.stage ? stageName(item.stage) : 'none'),
    h('dt', {}, 'App'), h('dd', {}, item.app || 'none'),
    h('dt', {}, 'Tier'), h('dd', {}, item.tier === null || item.tier === undefined ? 'none' : String(item.tier)),
    h('dt', {}, 'GitHub state'), h('dd', {}, item.state));

  const links = [
    isOpen && M.hasSpecStage(item.type) && handoffLink(H.commentHandoff({ repo, number, command: H.COMMANDS.spec(number), label: item.spec ? 'Regenerate spec' : 'Generate spec' }), { cls: 'btn sm primary' }),
    isOpen && handoffLink(H.linkHandoff(`${H.issueUrl(repo, number)}#issuecomment-new`, 'Comment on GitHub')),
    retry && handoffLink(H.commentHandoff({ repo, number, command: H.COMMANDS.retry(number), label: 'Ask the factory to retry' })),
    isOpen && handoffLink(H.linkHandoff(H.issueUrl(repo, number), 'Close on GitHub', 'Use "Close issue" at the bottom of the issue page. You can reopen it there.')),
  ].filter(Boolean);
  const right = [
    panel('Actions', h('div', { class: 'panel-body stack' },
      links.length ? btns(...links) : h('p', { class: 'small muted' }, 'No actions for this item.'),
      h('p', { class: 'small muted' }, 'Each button opens GitHub. Buttons that start the factory copy a /factory command first: paste it as a comment and send it.'))),
    panel('Details', h('div', { class: 'panel-body' }, kv)),
    panel('Labels', h('div', { class: 'panel-body' }, h('div', { class: 'chips' }, (item.labels || []).map((n) => chip(n, 'plain'))))),
  ];
  if (specPulls.length) right.push(prPanel(ctx, 'Spec pull request', specPulls));
  if (codePulls.length) right.push(prPanel(ctx, 'Code pull requests', codePulls));
  if (!pulls.length) right.push(panel('Pull requests', h('div', { class: 'panel-body small muted' }, 'None linked yet.')));

  const left = [];
  if (item.needs_human) {
    left.push(note('gate', h('b', {}, 'Needs a person.'), ' The factory is waiting for someone to decide.',
      item.message ? markdown(item.message) : null,
      isOpen && !retry ? h('p', { class: 'small muted' }, 'There is no factory command to retry this stage. Comment on the issue to guide it, or fix it on GitHub.') : null));
  }
  if (item.blocked) left.push(note('bad', h('b', {}, 'Blocked.'), ' It cannot continue until something external changes.'));
  if (item.proof) left.push(panel('Proof', h('div', { class: 'panel-body' }, chip(item.proof.text, item.proof.kind), h('p', { class: 'small muted' }, 'Checks passed on the code pull request. The pull request description lists each check.'))));
  if (timeline.length) {
    left.push(panel('Stage timeline', h('ol', { class: 'tl' }, timeline.map((t) =>
      h('li', { class: t.state, 'aria-current': t.state === 'current' ? 'step' : null },
        h('span', { class: 'name' }, stageName(t.stage)), h('span', { class: 'desc' }, t.description))))));
  }
  left.push(panel('Request', h('div', { class: 'panel-body small muted' }, "The request text and the factory's comments stay on GitHub. ", ext(item.url, 'Read them on the issue'), '.')));

  return h('div', {},
    h('div', { class: 'crumb' }, h('a', { href: '#/' }, 'Board'), ` / #${number}`),
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' },
        h('h1', {}, item.title),
        h('div', { class: 'sub' }, `#${number} · opened by ${item.opened_by || 'unknown'} · `, ext(item.url, 'Open on GitHub'))),
      item.spec && h('a', { class: 'btn sm', href: `#/item/${number}/spec` }, 'View spec')),
    h('div', { class: 'grid g-main' }, h('div', { class: 'stack' }, left), h('div', { class: 'stack' }, right)));
}

// ---------- Spec ----------

// The spec text lives in git, not in the snapshot: this page links to it, and to GitHub's own editor for the spec branch.
export function specView(ctx, number) {
  const { snap } = ctx;
  const item = S.findItem(snap, number);
  if (!item) return notFoundView(`Issue #${number} not found.`);
  const repo = S.repoName(snap);
  const crumb = h('div', { class: 'crumb' }, h('a', { href: '#/' }, 'Board'), ' / ', h('a', { href: `#/item/${number}` }, `#${number}`), ' / Spec');
  const head = (sub) => h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, `Spec: ${item.title}`), h('div', { class: 'sub' }, sub)));
  if (!item.spec) return h('div', {}, crumb, head('No spec yet'), note('', 'This work item has no spec folder or spec pull request linked yet.'));
  const specPulls = S.pullsOf(snap, item).filter((p) => p.role === 'spec');
  const live = specPulls.filter((p) => ['open', 'draft'].includes(p.state));
  return h('div', {}, crumb, head(`${item.spec.dir}/spec.md · ${item.spec.edit_url ? `on the spec branch ${item.spec.ref}` : 'on the default branch'}`),
    h('div', { class: 'stack' },
      panel('Spec', h('div', { class: 'panel-body stack' },
        h('p', {}, 'The spec is a file in the repository. Read it, and its slices, on GitHub.'),
        btns(
          handoffLink(H.linkHandoff(item.spec.url, 'Read the spec on GitHub'), { cls: 'btn sm primary' }),
          item.spec.edit_url && handoffLink(H.linkHandoff(item.spec.edit_url, 'Edit the spec on GitHub', "On GitHub edit the file and commit it to the spec branch. The factory's checks run again.")),
          item.state === 'open' && handoffLink(H.commentHandoff({ repo, number, command: H.COMMANDS.spec(number), label: 'Regenerate spec' }))))),
      live.length ? prPanel(ctx, 'Spec pull request', live) : panel('Spec pull request', h('div', { class: 'panel-body small muted' }, specPulls.length ? 'The spec pull request is not open.' : 'No spec pull request yet.'))));
}

// ---------- New request ----------

// The request form opens GitHub's own issue form with the answers filled in (issues/new?template=...). The issue is created
// on GitHub by the person, who confirms it there.
export function newRequestView(ctx) {
  const repo = S.repoName(ctx.snap);
  const values = { title: '' };
  let type = 'feature';
  const fields = h('div', { class: 'form' });
  const problems = h('div', { class: 'note bad', role: 'alert', hidden: true });
  const hint = h('p', { class: 'small muted', id: 'req-note' });
  const link = h('a', { class: 'btn primary', id: 'req-open', href: '#', target: '_blank', rel: 'noopener noreferrer' }, 'Open the form on GitHub');

  const refresh = () => {
    const list = M.validateRequest(type, values);
    problems.hidden = true;
    link.setAttribute('aria-disabled', list.length ? 'true' : 'false');
    if (list.length) { link.setAttribute('href', '#'); hint.textContent = ''; return; }
    const handoff = H.newOrderHandoff(repo, type, values);
    link.setAttribute('href', handoff.href);
    hint.textContent = handoff.note;
  };
  const control = (f) => {
    const id = `req-${f.id}`;
    let el;
    if (f.kind === 'dropdown') {
      el = h('select', { class: 'input', id }, f.options.map((o) => h('option', { value: o, selected: o === (values[f.id] || f.value) }, o)));
    } else {
      el = h(f.kind === 'textarea' ? 'textarea' : 'input', { class: 'input', id, rows: f.kind === 'textarea' ? 4 : null, required: f.required });
      el.value = values[f.id] || '';
    }
    el.addEventListener('input', () => { values[f.id] = el.value; refresh(); });
    return h('div', { class: 'field' }, h('label', { for: id }, f.label), el, f.help && h('div', { class: 'small muted' }, f.help));
  };
  const drawFields = () => {
    const form = M.REQUEST_FORMS[type];
    for (const f of form.fields) if (f.kind === 'dropdown' && !values[f.id]) values[f.id] = f.value;
    fields.replaceChildren(...form.fields.map(control));
    refresh();
  };
  const typeSel = h('select', { class: 'input', id: 'req-type' }, Object.entries(M.REQUEST_FORMS).map(([k, f]) => h('option', { value: k }, f.name)));
  typeSel.addEventListener('change', () => { type = typeSel.value; drawFields(); });
  const title = h('input', { class: 'input', id: 'req-title', required: true, maxlength: 200 });
  title.addEventListener('input', () => { values.title = title.value; refresh(); });
  // A click with missing answers says what is missing instead of opening a half-empty form.
  link.addEventListener('click', (e) => {
    const list = M.validateRequest(type, values);
    if (!list.length) return;
    e.preventDefault();
    problems.hidden = false;
    problems.replaceChildren(h('div', { class: 'grow' }, list.map((t) => h('div', {}, t))));
  });
  drawFields();

  const form = h('form', { class: 'form' },
    h('div', { class: 'two' },
      h('div', { class: 'field' }, h('label', { for: 'req-type' }, 'Type'), typeSel),
      h('div', { class: 'field' }, h('label', { for: 'req-title' }, 'Title'), title)),
    fields, problems,
    h('div', { class: 'btns' }, link), hint);
  form.addEventListener('submit', (e) => e.preventDefault());

  return h('div', {},
    h('div', { class: 'crumb' }, h('a', { href: '#/' }, 'Board'), ' / New request'),
    h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, 'New request'), h('div', { class: 'sub' }, `Opens the issue form of ${repo} on GitHub with your answers filled in. You press "Submit new issue" there.`))),
    panel('Request', h('div', { class: 'panel-body' }, form)));
}

// ---------- Runs ----------

export function runsView(ctx) {
  const { snap } = ctx;
  const repo = S.repoName(snap);
  const all = snap.runs;
  const f = ctx.runFilters || (ctx.runFilters = { workflow: '', showSkipped: false });
  const rows = M.filterRuns(all, f);
  const hidden = M.filterRuns(all, { workflow: f.workflow, showSkipped: true }).length - M.filterRuns(all, { workflow: f.workflow }).length;
  const workflows = [...new Set(all.map((r) => r.workflow))].sort();
  const sel = h('select', { class: 'input', id: 'f-workflow', 'aria-label': 'Workflow' },
    h('option', { value: '' }, 'All workflows'),
    workflows.map((w) => h('option', { value: w, selected: w === f.workflow }, w)));
  sel.addEventListener('change', () => { f.workflow = sel.value; ctx.rerender(); });
  const skip = h('input', { type: 'checkbox', id: 'f-skipped', checked: f.showSkipped });
  skip.addEventListener('change', () => { f.showSkipped = skip.checked; ctx.rerender(); });
  const toolbar = h('div', { class: 'toolbar' },
    h('div', { class: 'field' }, h('label', { for: 'f-workflow' }, 'Workflow'), sel),
    h('div', { class: 'field' }, skip, h('label', { for: 'f-skipped' }, 'Show skipped runs')));

  const titleCell = (r) => {
    const n = M.runItemNumber(r.title);
    return h('td', { class: 't' }, ext(r.url, r.title || `run ${r.id}`), n ? ' ' : null, n ? ext(H.issueUrl(repo, n), `(#${n})`) : null);
  };
  const body = all.length === 0 ? h('div', { class: 'panel-body small muted' }, 'No factory runs yet. Runs of factory-*.yml workflows show here.')
    : rows.length === 0 ? h('div', { class: 'panel-body small muted' }, 'No runs match. Skipped runs are hidden; tick "Show skipped runs" to see them.')
    : h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['Workflow', 'Run', 'Result', 'Branch', 'By', 'Started'].map((c) => h('th', {}, c)))),
      h('tbody', {}, rows.map((r) => h('tr', {},
        h('td', { class: 'id' }, r.workflow),
        titleCell(r),
        h('td', {}, chip(r.outcome, r.kind)),
        h('td', { class: 'mono' }, r.branch), h('td', {}, r.actor), h('td', { class: 'small' }, when(r.created_at)))))));
  return h('div', {},
    h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, 'Runs'), h('div', { class: 'sub' }, `${repo} · latest factory-*.yml workflow runs at snapshot time`))),
    toolbar,
    panel(`Workflow runs (${rows.length})`, body),
    !f.showSkipped && hidden > 0 && h('p', { class: 'small muted' }, `${hidden} skipped run${hidden === 1 ? '' : 's'} hidden.`));
}

// ---------- Activity ----------

// Save text as a file in the browser (Blob and a temporary link; nothing is sent anywhere).
export function downloadText(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/x-ndjson' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function activityView(ctx) {
  const { snap } = ctx;
  const range = ctx.actRange || (ctx.actRange = { from: '', to: '' });
  const all = snap.activity;
  const filtered = M.filterActivity(all, range);
  const events = filtered.slice(0, 200);
  const head = h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, 'Activity'), h('div', { class: 'sub' }, `${S.repoName(snap)} · branch factory-data · this month and last, newest 300 events`)));
  if (all.length === 0) {
    return h('div', {}, head, note('', h('b', {}, 'No activity yet.'), ' The factory writes its log to the factory-data branch the first time it records an event. Nothing has been recorded yet, or the snapshot could not read it.'));
  }
  const date = (id, label, key) => {
    const input = h('input', { class: 'input', id, type: 'date', 'aria-label': label });
    input.value = range[key];
    input.addEventListener('change', () => { range[key] = input.value; ctx.rerender(); });
    return h('div', { class: 'field' }, h('label', { for: id }, label), input);
  };
  const exportBtn = h('button', { class: 'btn sm', type: 'button', disabled: filtered.length === 0 }, 'Export JSON lines');
  exportBtn.addEventListener('click', () => downloadText(`activity-${range.from || 'start'}-${range.to || 'now'}.jsonl`, M.toJsonLines(filtered)));
  const toolbar = h('div', { class: 'toolbar' }, date('act-from', 'From', 'from'), date('act-to', 'To', 'to'), exportBtn,
    (range.from || range.to) && h('button', { class: 'btn sm', type: 'button', onclick: () => { range.from = ''; range.to = ''; ctx.rerender(); } }, 'Clear dates'));
  const stage = (e) => (e.stage_from || e.stage_to ? `${e.stage_from || '-'} → ${e.stage_to || '-'}` : '');
  return h('div', {}, head, toolbar,
    filtered.length === 0 ? note('', 'No events in this date range.')
      : panel(`Events (${filtered.length}${filtered.length > events.length ? `, showing ${events.length}` : ''})`, h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
        h('thead', {}, h('tr', {}, ['Time', 'Item', 'Event', 'Stage', 'By', 'Detail'].map((c) => h('th', {}, c)))),
        h('tbody', {}, events.map((e) => h('tr', {},
          h('td', { class: 'small' }, when(e.ts)),
          h('td', { class: 'id' }, Number.isInteger(e.issue) && e.issue > 0 ? h('a', { href: `#/item/${e.issue}` }, `#${e.issue}`) : ''),
          h('td', { class: 't' }, String(e.event || '')),
          h('td', { class: 'small' }, stage(e)),
          h('td', {}, String(e.actor || '')),
          h('td', { class: 'small' }, String(e.detail || ''), ' ', e.run_url ? ext(e.run_url, 'run') : null))))))));
}

// ---------- Security ----------

export function securityView(ctx, app = '') {
  const { snap } = ctx;
  const head = h('div', { class: 'page-head' }, h('div', { class: 'grow' },
    h('h1', {}, app ? `Security: ${app}` : 'Security'),
    h('div', { class: 'sub' }, `${S.repoName(snap)} · branch factory-data · findings/index.json`)));
  const sbom = panel('SBOM', h('div', { class: 'panel-body small muted' }, 'SBOMs arrive with Trivy image scans. None yet.'));
  if (!snap.security) {
    return h('div', {}, head, note('', h('b', {}, 'No findings yet.'), ' The vulnerability scan writes findings to the factory-data branch the first time it runs. It has not run, or the snapshot could not read it.'), sbom);
  }
  if (snap.security.titles_shown === false) {
    const c = snap.security.counts || {};
    return h('div', {}, head,
      h('div', { class: 'chips', id: 'sec-counts' }, M.SEVERITIES.map((sev) => chip(`${sev}: ${c[sev] || 0}`, 'plain')), h('span', { class: 'small muted' }, 'open findings')),
      note('', h('b', {}, 'Titles are not published here.'), ' This site shows counts only. To list findings on it, set ', h('code', {}, 'dashboard.show_finding_titles: true'), ' in factory.yml (only when everyone who can open this site may read them). The findings are on the factory-data branch.'),
      sbom, snap.security.updated_at && h('p', { class: 'small muted' }, `Index updated ${when(snap.security.updated_at)}.`));
  }
  const all = snap.security.findings.filter((x) => M.filterFindings([x], { status: '', app }).length);
  const f = ctx.secFilters || (ctx.secFilters = { severity: '', status: 'open', tool: '', repo: '' });
  const counts = M.countBySeverity(all);
  const shown = M.filterFindings(all, f);
  const cell = (v) => v || '—';
  const where = (x) => (x.package ? `${x.package}@${x.installed_version}` : x.path ? `${x.path}${x.line ? `:${x.line}` : ''}` : '');
  const table = shown.length === 0 ? h('div', { class: 'panel-body small muted' }, 'No findings match these filters.')
    : h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['Severity', 'Finding', 'Where', 'Fixed in', 'Tool', 'Repo', 'Status', 'Issue', 'Reachability', 'Triage'].map((c) => h('th', {}, c)))),
      h('tbody', {}, shown.map((x) => h('tr', {},
        h('td', {}, chip(x.severity, x.severity === 'critical' || x.severity === 'high' ? 'bad' : 'plain')),
        h('td', { class: 't' }, x.title),
        h('td', { class: 'mono small' }, cell(where(x))),
        h('td', { class: 'mono small' }, cell(x.fixed_version)),
        h('td', {}, x.tool), h('td', { class: 'mono small' }, x.repo),
        h('td', {}, chip(x.status, x.status === 'fixed' ? 'done' : 'plain')),
        h('td', { class: 'id' }, x.issue ? h('a', { href: `#/item/${x.issue}` }, `#${x.issue}`) : '—'),
        h('td', {}, '—'), h('td', {}, '—'))))));
  return h('div', {}, head,
    h('div', { class: 'chips', id: 'sec-counts' }, M.SEVERITIES.map((s) => chip(`${s}: ${counts[s]}`, 'plain')), h('span', { class: 'small muted' }, 'open findings')),
    h('div', { class: 'toolbar' },
      select(ctx, 'f-sev', 'Severity', M.SEVERITIES, 'severity', f), select(ctx, 'f-status', 'Status', ['open', 'fixed'], 'status', f),
      select(ctx, 'f-tool', 'Tool', M.distinct(all, 'tool'), 'tool', f), select(ctx, 'f-repo', 'Repo', M.distinct(all, 'repo'), 'repo', f)),
    panel(`Findings (${shown.length})`, table), sbom,
    snap.security.updated_at && h('p', { class: 'small muted' }, `Index updated ${when(snap.security.updated_at)}.`));
}

// ---------- QA ----------

export function qaView(ctx) {
  const rows = ctx.snap.pulls.filter((p) => p.role === 'code' && !p.error && ['open', 'draft'].includes(p.state));
  const holdout = M.holdoutUrl(ctx.config.holdout_repo);
  const head = h('div', { class: 'page-head' }, h('div', { class: 'grow' },
    h('h1', {}, 'QA'),
    h('div', { class: 'sub' }, 'Latest factory/verify check on open code pull requests · ',
      holdout ? ext(holdout, `Holdout repo ${ctx.config.holdout_repo}`) : 'no holdout repo in config.json')));
  const body = rows.length === 0 ? h('div', { class: 'panel-body small muted' }, 'No open code pull requests.')
    : h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['Item', 'Pull request', 'Repo', 'factory/verify', 'Summary'].map((c) => h('th', {}, c)))),
      h('tbody', {}, rows.map((p) => {
        const v = p.verify || { label: 'not run', kind: 'plain', title: '', url: '' };
        return h('tr', {},
          h('td', { class: 'id' }, h('a', { href: `#/item/${p.item}` }, `#${p.item}`)),
          h('td', { class: 't' }, ext(p.url, `#${p.number} ${p.title}`)),
          h('td', { class: 'mono small' }, p.repo),
          h('td', {}, chip(v.label, v.kind)),
          h('td', { class: 'small' }, v.title ? (v.url ? ext(v.url, v.title) : v.title) : '—'));
      }))));
  return h('div', {}, head, panel('Open code pull requests', body));
}

export { pentestView } from './pentest.js';
export { deploymentsView } from './deployments.js';
