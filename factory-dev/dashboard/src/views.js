// The screens. Each takes ctx = {api, config, labels, filters, rerender} and returns a DOM node.
import { GitHubError } from './api.js';
import * as M from './model.js';
import { h, markdown, ext, chip, stageName, note, panel } from './dom.js';
import { confirmDialog, flash, specButton, prButtons, commentIssueButton, retryButton, closeIssueButton } from './actions.js';

const repoPath = (repo) => `/repos/${repo}`;
const factoryRepo = (ctx) => `${ctx.config.owner}/${ctx.config.repo}`;

async function loadPr(ctx, ref) {
  try {
    const pr = await ctx.api.get(`${repoPath(ref.repo)}/pulls/${ref.number}`);
    let checks = null;
    try {
      checks = (await ctx.api.get(`${repoPath(ref.repo)}/commits/${pr.head.sha}/check-runs?per_page=100`)).check_runs;
    } catch (e) {
      checks = null; // the token may lack Checks: read; shown as "unknown"
    }
    return { ref, raw: pr, checks, summary: M.summarizePr(pr, checks) };
  } catch (e) {
    if (e instanceof GitHubError && (e.status === 403 || e.status === 404)) return { ref, error: `No access to ${ref.repo}` };
    return { ref, error: e.message };
  }
}

async function loadItem(ctx, number) {
  const base = repoPath(factoryRepo(ctx));
  let issue;
  let comments;
  try {
    [issue, comments] = await Promise.all([
      ctx.api.get(`${base}/issues/${number}`),
      ctx.api.getAll(`${base}/issues/${number}/comments?per_page=100`),
    ]);
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) throw new GitHubError(404, `Issue #${number} not found.`);
    throw e;
  }
  if (issue.pull_request) throw new GitHubError(404, `#${number} is a pull request, not a work item.`);
  const status = M.parseStatusMeta(comments);
  return { issue, status, refs: M.prRefs(status ? status.meta : {}, factoryRepo(ctx)) };
}

// A friendly page for a missing item or route, with a way back.
export function notFoundView(title, text) {
  return h('div', { class: 'stack' }, note('', h('b', {}, title), text ? ` ${text}` : ''), h('div', { class: 'btns' }, h('a', { class: 'btn', href: '#/' }, 'Back to the Board')));
}

// A missing item shows "Issue #N not found."; anything else is a real error for the page-level handler.
async function loadItemOrNotFound(ctx, number) {
  try {
    return { loaded: await loadItem(ctx, number) };
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) return { page: notFoundView(e.message) };
    throw e;
  }
}

// ---------- Board ----------

// Only items waiting on a code pull request have proof, so only their status comments are read (at most 30, in parallel).
const PROOF_STAGES = ['code-review', 'ready-to-release'];
const PROOF_MAX_ITEMS = 30;

async function addProofChips(ctx, board) {
  const items = board.columns.filter((c) => PROOF_STAGES.includes(c.stage)).flatMap((c) => c.items).slice(0, PROOF_MAX_ITEMS);
  await Promise.all(items.map(async (it) => {
    try {
      const status = M.parseStatusMeta(await ctx.api.getAll(`${repoPath(factoryRepo(ctx))}/issues/${it.number}/comments?per_page=100`));
      it.proof = M.proofChip(status ? status.meta : {});
    } catch (e) {
      it.proof = null; // no chip when the status cannot be read
    }
  }));
}

// Latest weekly report (factory-data/reports/<YYYY>-W<ww>.json) as metric tiles. A failure here never breaks the board.
async function reportPanel(ctx) {
  const repo = factoryRepo(ctx);
  try {
    const name = M.newestReport(await ctx.api.listDir(repo, 'reports', 'factory-data'));
    if (!name) return panel('Weekly report', h('div', { class: 'panel-body small muted' }, 'No weekly report yet. The factory writes one each week to the factory-data branch.'));
    const text = await ctx.api.readFile(repo, `reports/${name}`, 'factory-data');
    const r = text === null ? { error: 'The report file is missing.' } : M.parseReport(text);
    if (r.error) return panel('Weekly report', h('div', { class: 'panel-body' }, note('bad', r.error)));
    return panel(`Weekly report ${r.week || name.replace(/\.json$/, '')}`, h('div', { class: 'panel-body' },
      h('div', { class: 'metrics' }, r.tiles.map((t) => h('div', { class: 'metric', title: t.title || null },
        h('div', { class: 'metric-v' }, t.value), h('div', { class: 'metric-l' }, t.label),
        !t.computable && h('div', { class: 'small muted' }, t.note ? `Not computable: ${t.note}` : 'Not computable'))))));
  } catch (e) {
    return panel('Weekly report', h('div', { class: 'panel-body' }, note('bad', `Could not load the weekly report: ${e.message}`)));
  }
}

export async function boardView(ctx) {
  const issues = await ctx.api.getAll(`${repoPath(factoryRepo(ctx))}/issues?state=all&sort=updated&direction=desc&per_page=100`, { maxPages: 3 });
  const board = M.groupBoard(issues, ctx.labels, ctx.filters);
  await addProofChips(ctx, board);
  const report = await reportPanel(ctx);

  const select = (id, label, values, key) => {
    const sel = h('select', { class: 'input', id, 'aria-label': label },
      h('option', { value: '' }, `All ${label.toLowerCase()}s`),
      values.map((v) => h('option', { value: v, selected: v === ctx.filters[key] }, v)));
    sel.addEventListener('change', () => { ctx.filters[key] = sel.value; ctx.rerender(); });
    return h('div', { class: 'field' }, h('label', { for: id }, label), sel);
  };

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
      h('div', { class: 'sub' }, `${factoryRepo(ctx)} · ${board.total} work item${board.total === 1 ? '' : 's'}`))),
    report,
    h('div', { class: 'toolbar' }, select('f-app', 'App', board.apps, 'app'), select('f-type', 'Type', board.types, 'type')),
    h('div', { class: 'board-wrap' }, h('div', { class: 'line' }, columns)),
    issues.length === 0 && note('', 'No issues found in this repository yet.'));
}

// ---------- Work item ----------

function prPanel(ctx, title, entries, kind) {
  const rows = entries.map((e) => {
    if (e.error) {
      return h('li', {}, h('div', { class: 'pr-row' }, h('div', { class: 't' }, `#${e.ref.number} in ${e.ref.repo}`), h('div', { class: 'small muted' }, e.error)));
    }
    const s = e.summary;
    const stateKind = { merged: 'done', closed: 'bad', draft: 'plain', open: '' }[s.state];
    const checkKind = { passing: 'done', failing: 'bad', pending: 'run', none: 'plain', unknown: 'plain' }[s.checks];
    return h('li', {}, h('div', { class: 'pr-row' },
      h('div', { class: 't' }, ext(s.url, `#${s.number} ${s.title}`)),
      h('div', { class: 'small muted' }, M.refKey(e.ref)),
      h('div', { class: 'chips' }, chip(s.stateLabel, stateKind), chip(s.checksLabel, checkKind)),
      prButtons(ctx, e, kind)));
  });
  return panel(title, h('ul', { class: 'list' }, rows));
}

export async function itemView(ctx, number) {
  const { loaded, page } = await loadItemOrNotFound(ctx, number);
  if (page) return page;
  const { issue, status, refs } = loaded;
  const parsed = M.parseLabels(issue.labels);
  const [specPr, ...codePrs] = await Promise.all([refs.spec ? loadPr(ctx, refs.spec) : null, ...refs.code.map((r) => loadPr(ctx, r))]);
  const timeline = parsed.stage ? M.stageTimeline(parsed.stage, parsed.type, ctx.labels) : [];

  const kv = h('dl', { class: 'kv' },
    h('dt', {}, 'Type'), h('dd', {}, parsed.type || 'none'),
    h('dt', {}, 'Stage'), h('dd', {}, parsed.stage ? stageName(parsed.stage) : 'none'),
    h('dt', {}, 'App'), h('dd', {}, parsed.app || 'none'),
    h('dt', {}, 'Tier'), h('dd', {}, parsed.tier === null ? 'none' : String(parsed.tier)),
    h('dt', {}, 'GitHub state'), h('dd', {}, issue.state));

  const isOpen = issue.state === 'open';
  const retry = parsed.needsHuman && isOpen ? M.retryCommand(parsed.stage, parsed.type) : null;
  const hasSpec = Boolean(refs.spec || (status && status.meta.spec_dir));
  const buttons = [
    M.hasSpecStage(parsed.type) && specButton(ctx, number, Boolean(refs.spec)),
    isOpen && commentIssueButton(ctx, number),
    retry && retryButton(ctx, number, retry),
    isOpen && closeIssueButton(ctx, number),
  ].filter(Boolean);
  const right = [
    panel('Actions', h('div', { class: 'panel-body' }, buttons.length ? h('div', { class: 'btns' }, buttons) : h('p', { class: 'small muted' }, 'No actions for this item.'))),
    panel('Details', h('div', { class: 'panel-body' }, kv)),
    panel('Labels', h('div', { class: 'panel-body' }, h('div', { class: 'chips' }, M.labelNames(issue.labels).map((n) => chip(n, 'plain'))))),
  ];
  if (specPr) right.push(prPanel(ctx, 'Spec pull request', [specPr], 'spec'));
  if (codePrs.length) right.push(prPanel(ctx, 'Code pull requests', codePrs, 'code'));
  if (!specPr && !codePrs.length) right.push(panel('Pull requests', h('div', { class: 'panel-body small muted' }, 'None linked yet.')));

  const left = [];
  const statusText = status ? M.statusParts(status.body) : null;
  if (parsed.needsHuman) {
    left.push(note('gate', h('b', {}, 'Needs a person.'), ' The factory is waiting for someone to decide.',
      statusText && statusText.message ? markdown(statusText.message) : null,
      isOpen && !retry ? h('p', { class: 'small muted' }, 'There is no factory command to retry this stage. Comment on the issue to guide it, or fix it on GitHub.') : null));
  }
  if (parsed.blocked) left.push(note('bad', h('b', {}, 'Blocked.'), ' It cannot continue until something external changes.'));
  // The proof block the factory keeps in each code PR body (checks, run, receipt, review and hidden-test lines).
  for (const e of codePrs) {
    const text = e.raw ? M.proofText(e.raw.body) : '';
    if (text) left.push(panel(codePrs.length > 1 ? `Proof: ${M.refKey(e.ref)}` : 'Proof', h('div', { class: 'panel-body' }, markdown(text))));
  }
  left.push(panel('Status', h('div', { class: 'panel-body' }, statusText ? markdown(statusText.text) : h('p', { class: 'muted' }, 'No status comment from the factory yet.'))));
  if (timeline.length) {
    left.push(panel('Stage timeline', h('ol', { class: 'tl' }, timeline.map((t) =>
      h('li', { class: t.state, 'aria-current': t.state === 'current' ? 'step' : null },
        h('span', { class: 'name' }, stageName(t.stage)), h('span', { class: 'desc' }, t.description))))));
  }
  left.push(panel('Request', h('div', { class: 'panel-body' }, issue.body ? markdown(issue.body) : h('p', { class: 'muted' }, 'No description.'))));

  return h('div', {},
    h('div', { class: 'crumb' }, h('a', { href: '#/' }, 'Board'), ` / #${number}`),
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' },
        h('h1', {}, issue.title),
        h('div', { class: 'sub' }, `#${number} · opened by ${issue.user ? issue.user.login : 'unknown'} · `, ext(issue.html_url, 'Open on GitHub'))),
      hasSpec && h('a', { class: 'btn sm', href: `#/item/${number}/spec` }, 'View spec')),
    h('div', { class: 'grid g-main' }, h('div', { class: 'stack' }, left), h('div', { class: 'stack' }, right)));
}

// ---------- Spec viewer ----------

// Tries each ref in turn (null = default branch); returns {text, ref} for the first that has the file.
async function fetchFromRefs(ctx, path, refs) {
  let last = null;
  for (const ref of refs) {
    try {
      const q = ref ? `?ref=${encodeURIComponent(ref)}` : '';
      return { text: await ctx.api.getText(`${repoPath(factoryRepo(ctx))}/contents/${path}${q}`), ref };
    } catch (e) {
      if (!(e instanceof GitHubError) || e.status !== 404) throw e;
      last = e;
    }
  }
  throw last || new GitHubError(404, `Not found: ${path}`);
}

export async function specView(ctx, number) {
  const { loaded, page } = await loadItemOrNotFound(ctx, number);
  if (page) return page;
  const { issue, status, refs } = loaded;
  const meta = status ? status.meta : {};
  const pr = refs.spec ? await loadPr(ctx, refs.spec) : null;
  const crumb = h('div', { class: 'crumb' }, h('a', { href: '#/' }, 'Board'), ' / ', h('a', { href: `#/item/${number}` }, `#${number}`), ' / Spec');
  const head = (sub) => h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, `Spec: ${issue.title}`), h('div', { class: 'sub' }, sub)));

  // While the spec PR is open the files live on its head commit; after merge, on the default branch.
  const headSha = pr && pr.raw ? pr.raw.head.sha : null;
  const prOpen = Boolean(pr && pr.raw && pr.raw.state === 'open');
  const candidates = prOpen ? [headSha, null] : headSha ? [null, headSha] : [null];
  let files = [];
  if (!meta.spec_dir && pr && pr.raw) {
    files = (await ctx.api.getAll(`${repoPath(pr.ref.repo)}/pulls/${pr.ref.number}/files?per_page=100`)).map((f) => f.filename);
  }
  const dir = M.specDirFrom(meta.spec_dir, files);
  if (!dir) return h('div', {}, crumb, head('No spec yet'), note('', 'This work item has no spec folder or spec pull request linked yet.'));

  const spec = await fetchFromRefs(ctx, `${dir}/spec.md`, candidates);
  // slices.json is optional: list the folder first so a missing file is not a failed request.
  const q = spec.ref ? `?ref=${encodeURIComponent(spec.ref)}` : '';
  const listing = await ctx.api.get(`${repoPath(factoryRepo(ctx))}/contents/${dir}${q}`);
  const slices = Array.isArray(listing) && listing.some((f) => f.name === 'slices.json')
    ? M.parseSlices((await fetchFromRefs(ctx, `${dir}/slices.json`, [spec.ref])).text) : null;

  const where = spec.ref ? `PR head ${spec.ref.slice(0, 7)}` : 'default branch';
  const blob = `https://github.com/${factoryRepo(ctx)}/blob/${spec.ref || 'HEAD'}/${dir}/spec.md`;
  const sliceBody = !slices ? h('div', { class: 'panel-body small muted' }, 'No slices.json found.')
    : slices.error ? h('div', { class: 'panel-body small muted' }, slices.error)
    : h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['ID', 'Title', 'Repo', 'Criteria', 'Depends on'].map((c) => h('th', {}, c)))),
      h('tbody', {}, slices.rows.map((r) => h('tr', {},
        h('td', { class: 'id' }, r.id), h('td', { class: 't' }, r.title), h('td', { class: 'mono' }, r.repo),
        h('td', {}, r.acceptance.join(', ') || '-'), h('td', {}, r.dependsOn.join(', ') || '-'))))));

  const canEdit = prOpen && spec.ref === headSha && pr.raw.head.ref;
  const actions = [h('div', { class: 'btns' }, specButton(ctx, number, true))];
  if (pr) actions.push(prButtons(ctx, pr, 'spec') || h('p', { class: 'small muted' }, 'The spec pull request is not open.'));
  else actions.push(h('p', { class: 'small muted' }, 'No spec pull request yet.'));

  return h('div', {},
    crumb,
    head(h('span', {}, `${dir}/spec.md · from ${where} · `, ext(blob, 'Open on GitHub'))),
    h('div', { class: 'stack' },
      panel('Actions', h('div', { class: 'panel-body stack' }, actions)),
      panel('spec.md', h('div', { class: 'panel-body' }, markdown(spec.text))),
      pr && pr.raw && await prComments(ctx, pr.ref),
      canEdit && specEditor(ctx, number, pr, `${dir}/spec.md`, spec.text),
      panel('Slices', sliceBody)));
}

// The latest comments on the spec PR (read-only), newest last. A failure only drops the panel.
const SPEC_COMMENTS_SHOWN = 5;
async function prComments(ctx, ref) {
  let list = [];
  try {
    list = await ctx.api.getAll(`${repoPath(ref.repo)}/issues/${ref.number}/comments?per_page=100`);
  } catch (e) {
    return null;
  }
  const rows = list.filter((c) => !M.isBotStatusComment(c)).slice(-SPEC_COMMENTS_SHOWN);
  const body = rows.length === 0 ? h('div', { class: 'panel-body small muted' }, 'No comments on the spec pull request yet.')
    : h('div', { class: 'panel-body stack' }, rows.map((c) => h('div', {},
      h('div', { class: 'small muted' }, `${c.user ? c.user.login : 'unknown'} · ${when(c.created_at)}`),
      markdown(c.body || ''))));
  return panel(`Spec pull request comments (latest ${SPEC_COMMENTS_SHOWN})`, body);
}

// Edit spec.md in a textarea and commit it to the spec PR's branch (contents API, with the current blob sha).
function specEditor(ctx, number, pr, path, text) {
  const branch = pr.raw.head.ref;
  const repo = (pr.raw.head.repo && pr.raw.head.repo.full_name) || pr.ref.repo;
  const area = h('textarea', { class: 'input mono', id: 'spec-edit', rows: 24, spellcheck: 'false', 'aria-label': 'spec.md source' });
  area.value = text;
  const save = h('button', { class: 'btn primary', type: 'button', onclick: () => confirmDialog({
    title: `Save spec to ${branch}?`,
    body: `Commits ${path} to the branch of the spec pull request in ${repo}. The factory's checks run again.`,
    confirmLabel: 'Save',
    run: async () => ctx.api.updateFile(repo, path, {
      branch, content: area.value, message: `Edit spec for #${number} (dashboard)`, sha: await ctx.api.fileSha(repo, path, branch),
    }),
    onDone: () => { flash(`Saved ${path} to ${branch}.`); ctx.rerender(); },
  }) }, 'Save to spec branch');
  return h('details', { class: 'panel edit' },
    h('summary', { class: 'panel-head' }, h('h2', {}, 'Edit spec')),
    h('div', { class: 'panel-body stack' },
      h('p', { class: 'small muted' }, `Saves a commit to ${branch}. The page stops refreshing itself while this editor is open.`),
      area, h('div', { class: 'btns' }, save)));
}

// ---------- New request ----------

export function newRequestView(ctx) {
  const repo = `${ctx.config.owner}/${ctx.config.repo}`;
  const values = { title: '' };
  let type = 'feature';
  const fields = h('div', { class: 'form' });
  const problems = h('div', { class: 'note bad', role: 'alert', hidden: true });

  const control = (f) => {
    const id = `req-${f.id}`;
    let el;
    if (f.kind === 'dropdown') {
      el = h('select', { class: 'input', id }, f.options.map((o) => h('option', { value: o, selected: o === (values[f.id] || f.value) }, o)));
    } else {
      el = h(f.kind === 'textarea' ? 'textarea' : 'input', { class: 'input', id, rows: f.kind === 'textarea' ? 4 : null, required: f.required });
      el.value = values[f.id] || '';
    }
    el.addEventListener('input', () => { values[f.id] = el.value; });
    return h('div', { class: 'field' }, h('label', { for: id }, f.label), el, f.help && h('div', { class: 'small muted' }, f.help));
  };
  const drawFields = () => {
    const form = M.REQUEST_FORMS[type];
    for (const f of form.fields) if (f.kind === 'dropdown' && !values[f.id]) values[f.id] = f.value;
    fields.replaceChildren(...form.fields.map(control));
  };
  const typeSel = h('select', { class: 'input', id: 'req-type' }, Object.entries(M.REQUEST_FORMS).map(([k, f]) => h('option', { value: k }, f.name)));
  typeSel.addEventListener('change', () => { type = typeSel.value; drawFields(); });
  const title = h('input', { class: 'input', id: 'req-title', required: true, maxlength: 200 });
  title.addEventListener('input', () => { values.title = title.value; });
  drawFields();

  const form = h('form', { class: 'form' },
    h('div', { class: 'two' },
      h('div', { class: 'field' }, h('label', { for: 'req-type' }, 'Type'), typeSel),
      h('div', { class: 'field' }, h('label', { for: 'req-title' }, 'Title'), title)),
    fields, problems,
    h('div', { class: 'btns' }, h('button', { class: 'btn primary', type: 'submit' }, 'Create request')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const list = M.validateRequest(type, values);
    problems.hidden = list.length === 0;
    problems.replaceChildren(h('div', { class: 'grow' }, list.map((t) => h('div', {}, t))));
    if (list.length) return;
    const issue = M.buildIssue(type, values);
    confirmDialog({
      title: 'Create this request?',
      body: `Opens issue "${issue.title}" in ${repo} with labels ${issue.labels.join(', ')}. The factory starts intake as soon as it exists.`,
      confirmLabel: 'Create',
      run: () => ctx.api.createIssue(repo, issue),
      onDone: (created) => { flash(`Created #${created.number}.`); location.hash = `#/item/${created.number}`; },
    });
  });

  return h('div', {},
    h('div', { class: 'crumb' }, h('a', { href: '#/' }, 'Board'), ' / New request'),
    h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, 'New request'), h('div', { class: 'sub' }, `Creates an issue in ${repo} with the factory's issue template fields.`))),
    panel('Request', h('div', { class: 'panel-body' }, form)));
}

// ---------- Runs ----------

const when = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString() : iso || '';
};

export async function runsView(ctx) {
  const repo = factoryRepo(ctx);
  const all = (await ctx.api.listRuns(repo)).map(M.summarizeRun);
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
    return h('td', { class: 't' }, ext(r.url, r.title || `run ${r.id}`), n ? ' ' : null, n ? ext(`https://github.com/${repo}/issues/${n}`, `(#${n})`) : null);
  };
  const body = all.length === 0 ? h('div', { class: 'panel-body small muted' }, 'No factory runs yet. Runs of factory-*.yml workflows show here.')
    : rows.length === 0 ? h('div', { class: 'panel-body small muted' }, 'No runs match. Skipped runs are hidden; tick "Show skipped runs" to see them.')
    : h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['Workflow', 'Run', 'Result', 'Branch', 'By', 'Started'].map((c) => h('th', {}, c)))),
      h('tbody', {}, rows.map((r) => h('tr', {},
        h('td', { class: 'id' }, r.workflow),
        titleCell(r),
        h('td', {}, chip(r.outcome, r.kind)),
        h('td', { class: 'mono' }, r.branch), h('td', {}, r.actor), h('td', { class: 'small' }, when(r.createdAt)))))));
  return h('div', {},
    h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, 'Runs'), h('div', { class: 'sub' }, `${repo} · latest factory-*.yml workflow runs`))),
    toolbar,
    panel(`Workflow runs (${rows.length})`, body),
    !f.showSkipped && hidden > 0 && h('p', { class: 'small muted' }, `${hidden} skipped run${hidden === 1 ? '' : 's'} hidden.`));
}

// ---------- Activity ----------

export async function activityView(ctx) {
  const repo = factoryRepo(ctx);
  const range = ctx.actRange || (ctx.actRange = { from: '', to: '' });
  const texts = await Promise.all(M.activityMonthsFor(range).map((m) => ctx.api.readFile(repo, `activity/${m}.jsonl`, 'factory-data')));
  const found = texts.filter((t) => t !== null).map(M.parseActivity);
  const all = found.flatMap((f) => f.events).sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || '')));
  const filtered = M.filterActivity(all, range);
  const events = filtered.slice(0, 200);
  const skipped = found.reduce((n, f) => n + f.skipped, 0);
  const head = h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, 'Activity'), h('div', { class: 'sub' }, `${repo} · branch factory-data · ${range.from ? 'from the chosen dates' : 'this month and last'}`)));
  if (all.length === 0) {
    return h('div', {}, head, note('', h('b', {}, 'No activity yet.'), ' The factory writes its log to the factory-data branch the first time it records an event. Nothing has been recorded, or this token cannot see it.'));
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
          h('td', { class: 'small' }, String(e.detail || ''), ' ', e.run_url ? ext(e.run_url, 'run') : null))))))),
    skipped > 0 && h('p', { class: 'small muted' }, `${skipped} line${skipped === 1 ? '' : 's'} in the log could not be read and were skipped.`));
}

// Save text as a file in the browser (Blob and a temporary link; nothing is sent anywhere).
export function downloadText(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/x-ndjson' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- Security ----------

const FINDINGS_PATH = 'findings/index.json';

export async function securityView(ctx, app = '') {
  const repo = factoryRepo(ctx);
  const text = await ctx.api.readFile(repo, FINDINGS_PATH, 'factory-data');
  const head = h('div', { class: 'page-head' }, h('div', { class: 'grow' },
    h('h1', {}, app ? `Security: ${app}` : 'Security'),
    h('div', { class: 'sub' }, `${repo} · branch factory-data · ${FINDINGS_PATH}`)));
  const sbom = panel('SBOM', h('div', { class: 'panel-body small muted' }, 'SBOMs arrive with Trivy image scans. None yet.'));
  if (text === null) {
    return h('div', {}, head, note('', h('b', {}, 'No findings yet.'), ' The vulnerability scan writes findings to the factory-data branch the first time it runs. It has not run, or this token cannot see it.'), sbom);
  }
  const parsed = M.parseFindings(text);
  if (parsed.error) return h('div', {}, head, note('bad', parsed.error), sbom);

  const all = parsed.findings.filter((f) => M.filterFindings([f], { status: '', app }).length);
  const f = ctx.secFilters || (ctx.secFilters = { severity: '', status: 'open', tool: '', repo: '' });
  const counts = M.countBySeverity(all);
  const shown = M.filterFindings(all, f);

  const select = (id, label, values, key) => {
    const sel = h('select', { class: 'input', id, 'aria-label': label },
      h('option', { value: '' }, `All ${label.toLowerCase()}s`),
      values.map((v) => h('option', { value: v, selected: v === f[key] }, v)));
    sel.addEventListener('change', () => { f[key] = sel.value; ctx.rerender(); });
    return h('div', { class: 'field' }, h('label', { for: id }, label), sel);
  };
  const cell = (v) => v || '—';
  const where = (x) => (x.package ? `${x.package}@${x.installedVersion}` : x.path ? `${x.path}${x.line ? `:${x.line}` : ''}` : '');

  const table = shown.length === 0 ? h('div', { class: 'panel-body small muted' }, 'No findings match these filters.')
    : h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['Severity', 'Finding', 'Where', 'Fixed in', 'Tool', 'Repo', 'Status', 'Issue', 'Reachability', 'Triage'].map((c) => h('th', {}, c)))),
      h('tbody', {}, shown.map((x) => h('tr', {},
        h('td', {}, chip(x.severity, x.severity === 'critical' || x.severity === 'high' ? 'bad' : 'plain')),
        h('td', { class: 't' }, x.title),
        h('td', { class: 'mono small' }, cell(where(x))),
        h('td', { class: 'mono small' }, cell(x.fixedVersion)),
        h('td', {}, x.tool), h('td', { class: 'mono small' }, x.repo),
        h('td', {}, chip(x.status, x.status === 'fixed' ? 'done' : 'plain')),
        h('td', { class: 'id' }, x.issue ? h('a', { href: `#/item/${x.issue}` }, `#${x.issue}`) : '—'),
        h('td', {}, '—'), h('td', {}, '—'))))));

  return h('div', {}, head,
    h('div', { class: 'chips', id: 'sec-counts' }, M.SEVERITIES.map((s) => chip(`${s}: ${counts[s]}`, 'plain')), h('span', { class: 'small muted' }, 'open findings')),
    h('div', { class: 'toolbar' },
      select('f-sev', 'Severity', M.SEVERITIES, 'severity'), select('f-status', 'Status', ['open', 'fixed'], 'status'),
      select('f-tool', 'Tool', M.distinct(all, 'tool'), 'tool'), select('f-repo', 'Repo', M.distinct(all, 'repo'), 'repo')),
    panel(`Findings (${shown.length})`, table), sbom,
    parsed.updatedAt && h('p', { class: 'small muted' }, `Index updated ${when(parsed.updatedAt)}.`));
}

// ---------- QA ----------

const QA_MAX_ITEMS = 30;

export async function qaView(ctx) {
  const repo = factoryRepo(ctx);
  const base = repoPath(repo);
  // One list of recent open issues; only items being built or reviewed can have an open code PR, so only those are read.
  const issues = M.qaCandidates(await ctx.api.getAll(`${base}/issues?state=open&sort=updated&direction=desc&per_page=100`, { maxPages: 1 }), QA_MAX_ITEMS);
  const perItem = await Promise.all(issues.map(async (issue) => {
    try {
      const status = M.parseStatusMeta(await ctx.api.getAll(`${base}/issues/${issue.number}/comments?per_page=100`));
      const refs = M.prRefs(status ? status.meta : {}, repo);
      return (await Promise.all(refs.code.map((r) => loadPr(ctx, r)))).map((pr) => ({ issue, pr }));
    } catch (e) {
      return [];
    }
  }));
  const rows = perItem.flat().filter((x) => x.pr.summary && x.pr.summary.state !== 'merged' && x.pr.summary.state !== 'closed');

  const holdout = M.holdoutUrl(ctx.config.holdout_repo);
  const head = h('div', { class: 'page-head' }, h('div', { class: 'grow' },
    h('h1', {}, 'QA'),
    h('div', { class: 'sub' }, `Latest factory/verify check on open code pull requests · `,
      holdout ? ext(holdout, `Holdout repo ${ctx.config.holdout_repo}`) : 'no holdout repo in config.json')));
  const body = rows.length === 0 ? h('div', { class: 'panel-body small muted' }, 'No open code pull requests.')
    : h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['Item', 'Pull request', 'Repo', 'factory/verify', 'Summary'].map((c) => h('th', {}, c)))),
      h('tbody', {}, rows.map(({ issue, pr }) => {
        const v = M.verifyState(M.pickVerifyCheck(pr.checks));
        return h('tr', {},
          h('td', { class: 'id' }, h('a', { href: `#/item/${issue.number}` }, `#${issue.number}`)),
          h('td', { class: 't' }, ext(pr.summary.url, `#${pr.summary.number} ${pr.summary.title}`)),
          h('td', { class: 'mono small' }, pr.ref.repo),
          h('td', {}, chip(v.label, v.kind)),
          h('td', { class: 'small' }, v.title ? (v.url ? ext(v.url, v.title) : v.title) : '—'));
      }))));
  return h('div', {}, head, panel('Open code pull requests', body),
    issues.length === QA_MAX_ITEMS && h('p', { class: 'small muted' }, `Showing the ${QA_MAX_ITEMS} most recently updated work items in build or review.`));
}

export { pentestView } from './pentest.js';
export { deploymentsView } from './deployments.js';
