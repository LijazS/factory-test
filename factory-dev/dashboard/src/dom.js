// Small DOM helpers. Text always goes in as text; markdown is the only HTML, and it is escaped first.
import { renderMarkdown, isHttpUrl } from './markdown.js';

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const add = (kid) => {
    if (kid === null || kid === undefined || kid === false) return;
    if (Array.isArray(kid)) kid.forEach(add);
    else el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  };
  kids.forEach(add);
  return el;
}

export function markdown(text, cls = 'md') {
  const el = h('div', { class: cls });
  el.innerHTML = renderMarkdown(text); // renderMarkdown escapes all source HTML first
  return el;
}

// A link that opens GitHub in a new tab. Anything that is not an http(s) URL becomes plain text.
export function ext(url, text, cls) {
  if (!isHttpUrl(url)) return h('span', { class: cls }, text);
  return h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', class: cls }, text);
}

export const chip = (text, kind) => h('span', { class: `chip${kind ? ` ${kind}` : ''}` }, text);
export const stageName = (s) => String(s).replace(/-/g, ' ');
export const note = (kind, ...kids) => h('div', { class: `note${kind ? ` ${kind}` : ''}` }, h('div', { class: 'grow' }, ...kids));

export function panel(title, body, headExtra) {
  return h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', {}, title), headExtra), body);
}
