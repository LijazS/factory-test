// The three screens. Each takes ctx = {api, config, labels, filters, rerender} and returns a DOM node.
import { GitHubError } from './api.js';
import * as M from './model.js';
import { h, markdown, ext, chip, stageName, note, panel } from './dom.js';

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
    return { ref, raw: pr, summary: M.summarizePr(pr, checks) };
  } catch (e) {
    if (e instanceof GitHubError && (e.status === 403 || e.status === 404)) return { ref, error: `No access to ${ref.repo}` };
    return { ref, error: e.message };
  }
}

async function loadItem(ctx, number) {
  const base = repoPath(factoryRepo(ctx));
  const [issue, comments] = await Promise.all([
    ctx.api.get(`${base}/issues/${number}`),
    ctx.api.getAll(`${base}/issues/${number}/comments?per_page=100`),
  ]);
  if (issue.pull_request) throw new GitHubError(404, `#${number} is a pull request, not a work item.`);
  const status = M.parseStatusMeta(comments);
  return { issue, status, refs: M.prRefs(status ? status.meta : {}, factoryRepo(ctx)) };
}

// ---------- Board ----------

export async function boardView(ctx) {
  const issues = await ctx.api.getAll(`${repoPath(factoryRepo(ctx))}/issues?state=all&sort=updated&direction=desc&per_page=100`, { maxPages: 3 });
  const board = M.groupBoard(issues, ctx.labels, ctx.filters);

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
            it.needsHuman && chip('needs human', 'gate'),
            it.blocked && chip('blocked', 'bad')))),
        col.count > shown.length && h('div', { class: 'st-more' }, `+${col.count - shown.length} more on GitHub`),
        col.count === 0 && h('div', { class: 'st-empty' }, 'Nothing here')));
  });

  return h('div', {},
    h('div', { class: 'page-head' }, h('div', { class: 'grow' },
      h('h1', {}, 'Board'),
      h('div', { class: 'sub' }, `${factoryRepo(ctx)} · ${board.total} work item${board.total === 1 ? '' : 's'}`))),
    h('div', { class: 'toolbar' }, select('f-app', 'App', board.apps, 'app'), select('f-type', 'Type', board.types, 'type')),
    h('div', { class: 'board-wrap' }, h('div', { class: 'line' }, columns)),
    issues.length === 0 && note('', 'No issues found in this repository yet.'));
}

// ---------- Work item ----------

function prPanel(title, entries) {
  const rows = entries.map((e) => {
    if (e.error) {
      return h('li', {}, h('div', { class: 'pr-row' }, h('div', { class: 't' }, `#${e.ref.number} in ${e.ref.repo}`), h('div', { class: 'small muted' }, e.error)));
    }
    const s = e.summary;
    const stateKind = { merged: 'done', closed: 'bad', draft: 'plain', open: '' }[s.state];
    const checkKind = { passing: 'done', failing: 'bad', pending: 'run', none: 'plain', unknown: 'plain' }[s.checks];
    return h('li', {}, h('div', { class: 'pr-row' },
      h('div', { class: 't' }, ext(s.url, `#${s.number} ${s.title}`)),
      h('div', { class: 'small muted' }, e.ref.repo),
      h('div', { class: 'chips' }, chip(s.stateLabel, stateKind), chip(s.checksLabel, checkKind))));
  });
  return panel(title, h('ul', { class: 'list' }, rows));
}

export async function itemView(ctx, number) {
  const { issue, status, refs } = await loadItem(ctx, number);
  const parsed = M.parseLabels(issue.labels);
  const [specPr, ...codePrs] = await Promise.all([refs.spec ? loadPr(ctx, refs.spec) : null, ...refs.code.map((r) => loadPr(ctx, r))]);
  const timeline = parsed.stage ? M.stageTimeline(parsed.stage, parsed.type, ctx.labels) : [];

  const kv = h('dl', { class: 'kv' },
    h('dt', {}, 'Type'), h('dd', {}, parsed.type || 'none'),
    h('dt', {}, 'Stage'), h('dd', {}, parsed.stage ? stageName(parsed.stage) : 'none'),
    h('dt', {}, 'App'), h('dd', {}, parsed.app || 'none'),
    h('dt', {}, 'Tier'), h('dd', {}, parsed.tier === null ? 'none' : String(parsed.tier)),
    h('dt', {}, 'GitHub state'), h('dd', {}, issue.state));

  const right = [
    panel('Details', h('div', { class: 'panel-body' }, kv)),
    panel('Labels', h('div', { class: 'panel-body' }, h('div', { class: 'chips' }, M.labelNames(issue.labels).map((n) => chip(n, 'plain'))))),
  ];
  if (specPr) right.push(prPanel('Spec pull request', [specPr]));
  if (codePrs.length) right.push(prPanel('Code pull requests', codePrs));
  if (!specPr && !codePrs.length) right.push(panel('Pull requests', h('div', { class: 'panel-body small muted' }, 'None linked yet.')));

  const left = [];
  if (parsed.needsHuman) left.push(note('gate', h('b', {}, 'Needs a person.'), ' The factory is waiting for someone to decide.'));
  if (parsed.blocked) left.push(note('bad', h('b', {}, 'Blocked.'), ' It cannot continue until something external changes.'));
  left.push(panel('Status', h('div', { class: 'panel-body' }, status ? markdown(status.body) : h('p', { class: 'muted' }, 'No status comment from the factory yet.'))));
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
      h('a', { class: 'btn sm', href: `#/item/${number}/spec` }, 'View spec')),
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
  const { issue, status, refs } = await loadItem(ctx, number);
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
  let slices = null;
  try {
    slices = M.parseSlices((await fetchFromRefs(ctx, `${dir}/slices.json`, [spec.ref])).text);
  } catch (e) {
    if (!(e instanceof GitHubError) || e.status !== 404) throw e;
  }

  const where = spec.ref ? `PR head ${spec.ref.slice(0, 7)}` : 'default branch';
  const blob = `https://github.com/${factoryRepo(ctx)}/blob/${spec.ref || 'HEAD'}/${dir}/spec.md`;
  const sliceBody = !slices ? h('div', { class: 'panel-body small muted' }, 'No slices.json found.')
    : slices.error ? h('div', { class: 'panel-body small muted' }, slices.error)
    : h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['ID', 'Title', 'Repo', 'Criteria', 'Depends on'].map((c) => h('th', {}, c)))),
      h('tbody', {}, slices.rows.map((r) => h('tr', {},
        h('td', { class: 'id' }, r.id), h('td', { class: 't' }, r.title), h('td', { class: 'mono' }, r.repo),
        h('td', {}, r.acceptance.join(', ') || '-'), h('td', {}, r.dependsOn.join(', ') || '-'))))));

  return h('div', {},
    crumb,
    head(h('span', {}, `${dir}/spec.md · from ${where} · `, ext(blob, 'Open on GitHub'))),
    h('div', { class: 'stack' },
      panel('spec.md', h('div', { class: 'panel-body' }, markdown(spec.text))),
      panel('Slices', sliceBody)));
}
