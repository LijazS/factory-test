// Hand-off buttons and the short message above the page. The dashboard writes nothing: every action is a link to GitHub
// (see handoff.js). A link that carries a command copies it to the clipboard first, then opens GitHub in a new tab.
import { h, note } from './dom.js';

let flashTimer = null;

// A short message above the page ("Copied: /factory spec 12 — paste it as a comment"). Text only.
export function flash(text, kind = '') {
  const el = document.getElementById('flash');
  if (!el) return;
  el.replaceChildren(note(kind, text));
  el.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { el.hidden = true; }, 12000);
}

// Copies text; resolves true or false (the clipboard needs a secure page and a click, and may be refused).
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) { // slop-guard: allow swallowed-exceptions
    return false;
  }
}

// A link to GitHub in a new tab. handoff: {href, copy, label, note}. With `copy` the command goes to the clipboard on click and a
// message says what to paste; without it the note (if any) says what to do on the page that opens.
export function handoffLink(handoff, { cls = 'btn sm', label } = {}) {
  const a = h('a', { class: cls, href: handoff.href, target: '_blank', rel: 'noopener noreferrer', title: handoff.copy ? `Copies ${handoff.copy}, then opens GitHub` : handoff.note || null }, label || handoff.label);
  a.addEventListener('click', () => {
    if (handoff.copy) {
      copyText(handoff.copy).then((ok) => flash(ok ? handoff.note : `Could not copy automatically. Paste this as a comment: ${handoff.copy}`, ok ? '' : 'gate'));
    } else if (handoff.note) {
      flash(handoff.note);
    }
  });
  return a;
}
