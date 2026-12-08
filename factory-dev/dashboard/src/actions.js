// Write actions: the in-page confirm dialog and the buttons that open it.
// Every write goes through confirmDialog: nothing is sent until the person presses the confirm button,
// and a failed call shows GitHub's message inside the dialog. Buttons are never hidden for permission:
// if the token or account cannot do it, GitHub says so in that message.
import * as M from './model.js';
import { h, note } from './dom.js';

let flashTimer = null;

// A short message above the page ("Posted /factory spec."). Text only.
export function flash(text) {
  const el = document.getElementById('flash');
  if (!el) return;
  el.replaceChildren(note('', text));
  el.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { el.hidden = true; }, 10000);
}

let dialogId = 0;

// opts: {title, body (text or node), field?: {label, value, rows, required}, confirmLabel, run(value) -> Promise, onDone(result)}
export function confirmDialog({ title, body, field, confirmLabel = 'Confirm', run, onDone }) {
  const id = `dlg-${++dialogId}`;
  let busy = false;
  const input = field && h('textarea', { class: 'input', id: `${id}-field`, rows: field.rows || 5 });
  if (input) input.value = field.value || '';
  const error = h('div', { class: 'note bad', role: 'alert', hidden: true });
  const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
  const ok = h('button', { class: 'btn primary', type: 'submit' }, confirmLabel);
  const form = h('form', { method: 'dialog', class: 'form' },
    body && h('div', { class: 'small' }, body),
    field && h('div', { class: 'field' }, h('label', { for: `${id}-field` }, field.label), input),
    error,
    h('div', { class: 'btns' }, ok, cancel));
  const dlg = h('dialog', { class: 'dlg', 'aria-labelledby': `${id}-t` }, h('h2', { id: `${id}-t` }, title), form);

  const close = () => { dlg.close(); dlg.remove(); };
  const showError = (text) => { error.replaceChildren(h('div', { class: 'grow' }, text)); error.hidden = false; };
  cancel.addEventListener('click', () => { if (!busy) close(); });
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); if (!busy) close(); }); // Esc
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    const value = input ? input.value : undefined;
    if (field && field.required && !value.trim()) { showError(`${field.label} is required.`); return; }
    busy = true;
    ok.disabled = true;
    error.hidden = true;
    ok.textContent = 'Working…';
    try {
      const result = await run(value);
      close();
      if (onDone) onDone(result);
    } catch (err) {
      busy = false;
      ok.disabled = false;
      ok.textContent = confirmLabel;
      showError(err && err.message ? err.message : 'The request failed.');
    }
  });
  document.body.append(dlg);
  dlg.showModal();
  (input || ok).focus();
}

const button = (label, opts, cls = 'btn sm') => h('button', { class: cls, type: 'button', onclick: () => confirmDialog(opts) }, label);

// Factory issue: ask the spec workflow to (re)write the spec.
export function specButton(ctx, number, hasSpec) {
  const repo = `${ctx.config.owner}/${ctx.config.repo}`;
  return button(hasSpec ? 'Regenerate spec' : 'Generate spec', {
    title: hasSpec ? 'Regenerate the spec?' : 'Generate the spec?',
    body: `Posts "${M.SPEC_COMMAND}" as a comment on #${number}. The factory then writes a new spec pull request${hasSpec ? ' and replaces the current draft' : ''}.`,
    confirmLabel: hasSpec ? 'Regenerate' : 'Generate',
    run: () => ctx.api.comment(repo, number, M.SPEC_COMMAND),
    onDone: () => { flash(`Posted ${M.SPEC_COMMAND} on #${number}.`); ctx.rerender(); },
  }, 'btn sm primary');
}

// Buttons for one loaded PR entry ({ref, raw, summary}). kind 'spec' adds a comment button, 'code' adds Revise.
export function prButtons(ctx, entry, kind) {
  if (!entry.raw || !['open', 'draft'].includes(entry.summary.state)) return null;
  const { repo, number } = entry.ref;
  const label = `#${number} in ${repo}`;
  const done = (text) => () => { flash(text); ctx.rerender(); };
  const buttons = [
    button('Approve', {
      title: `Approve ${label}?`,
      body: 'Submits an approving review as you. Branch protection still decides who counts as an approver.',
      field: { label: 'Review comment (optional)', rows: 3 },
      confirmLabel: 'Approve',
      run: (text) => ctx.api.reviewPr(repo, number, 'APPROVE', (text || '').trim()),
      onDone: done(`Approved ${label}.`),
    }),
    button('Merge', {
      title: `Merge ${label}?`,
      body: kind === 'spec' ? 'Marks the spec pull request ready if it is a draft, then merges it. This approves the spec (gate 1) and starts the build.' : 'Marks the pull request ready if it is a draft, then merges it (gate 2). Branch protection and required checks still apply.',
      confirmLabel: 'Merge',
      run: async () => { await ctx.api.markReady(repo, number); return ctx.api.mergePr(repo, number); }, // drafts are marked ready first
      onDone: done(`Merged ${label}.`),
    }),
  ];
  if (kind === 'spec') {
    buttons.push(button('Comment', {
      title: `Comment on ${label}`,
      field: { label: 'Comment', required: true },
      confirmLabel: 'Post comment',
      run: (text) => ctx.api.comment(repo, number, text.trim()),
      onDone: done(`Commented on ${label}.`),
    }));
  } else {
    buttons.push(button('Revise', {
      title: `Ask for a revision of ${label}`,
      body: `Posts "/factory revise <your text>" on the pull request. The factory pushes a new commit.`,
      field: { label: 'What should change?', required: true },
      confirmLabel: 'Request revision',
      run: (text) => ctx.api.comment(repo, number, M.reviseCommand(text)),
      onDone: done(`Asked for a revision of ${label}.`),
    }));
  }
  return h('div', { class: 'btns' }, buttons);
}

// Header button: run the reconcile workflow now, on the factory repo's default branch.
export function refreshFactory(ctx) {
  const repo = `${ctx.config.owner}/${ctx.config.repo}`;
  confirmDialog({
    title: 'Refresh the factory?',
    body: 'Runs factory-reconcile.yml now instead of waiting for the next 10-minute check. It reads PRs and moves work items to their next stage.',
    confirmLabel: 'Run refresh',
    run: async () => ctx.api.dispatchWorkflow(repo, 'factory-reconcile.yml', await ctx.api.defaultBranch(repo)),
    onDone: () => flash('Started factory-reconcile.yml. Check the Runs tab in a moment.'),
  });
}
