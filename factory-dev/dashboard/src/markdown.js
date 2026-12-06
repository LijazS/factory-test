// Small safe markdown renderer. Untrusted text goes in, an HTML string comes out.
// Safety rule: ALL of the source is HTML-escaped first, and only then are our own tags added.
// So no raw HTML, attribute or script from the source can survive. Links must be http or https.
// Supported: headings, paragraphs, bullet and numbered lists (flat), blockquotes, rules, simple tables,
// code fences, inline code, bold, italic, links. Not supported: nested lists, images, raw HTML.

export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// True for absolute http(s) URLs only. Used for every href we create.
export function isHttpUrl(url) {
  return /^https?:\/\/[^\s<>"']+$/i.test(String(url));
}

const SLOT = '\u0000';

// Inline formatting on already-escaped text.
function inline(text) {
  const slots = [];
  const keep = (html) => {
    slots.push(html);
    return `${SLOT}${slots.length - 1}${SLOT}`;
  };
  let out = text;
  // `code` first so its contents are not formatted.
  out = out.replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${code}</code>`));
  // [label](http://url): the url is already escaped, so it cannot break out of the attribute.
  out = out.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (whole, label, url) => {
    // Unescape only &amp; for the scheme test; any other entity means the url had odd characters.
    const plain = url.replace(/&amp;/g, '&');
    if (!isHttpUrl(plain) || /&(lt|gt|quot|#39);/.test(plain)) return label;
    return keep(`<a href="${url}" rel="noopener noreferrer" target="_blank">${formatEmphasis(label)}</a>`);
  });
  out = formatEmphasis(out);
  // Put the protected pieces back (they may contain each other's slots only through links).
  return out.replace(new RegExp(`${SLOT}(\\d+)${SLOT}`, 'g'), (_, i) => slots[Number(i)]);
}

function formatEmphasis(text) {
  return text
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+?)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+?)\*(?![*\w])/g, '$1<em>$2</em>')
    .replace(/(^|[^_\w])_([^_\n]+?)_(?![_\w])/g, '$1<em>$2</em>');
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

const isTableDivider = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line) && line.includes('-');

export function renderMarkdown(source) {
  // Escape everything first. Strip NUL so it cannot fake an inline slot.
  const lines = escapeHtml(String(source === undefined || source === null ? '' : source).replace(/\u0000/g, ''))
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const html = [];
  let i = 0;

  const isBlockStart = (line) =>
    /^\s*(```|#{1,6}\s|[-*+]\s|\d+[.)]\s|&gt;)/.test(line) || /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line);

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    // Code fence. Content is already escaped; the language is not used.
    if (/^\s*```/.test(line)) {
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++; // closing fence (or end of text)
      html.push(`<pre><code>${body.join('\n')}</code></pre>`);
      continue;
    }

    let m = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (m) {
      html.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`);
      i++;
      continue;
    }

    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      html.push('<hr>');
      i++;
      continue;
    }

    if (/^\s*&gt;/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*&gt;/.test(lines[i])) quote.push(lines[i++].replace(/^\s*&gt;\s?/, ''));
      html.push(`<blockquote>${inline(quote.join(' '))}</blockquote>`);
      continue;
    }

    if (/^\s*\|/.test(line) && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(splitRow(lines[i++]));
      const th = head.some((c) => c) ? `<thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead>` : '';
      const tb = rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('');
      html.push(`<table>${th}<tbody>${tb}</tbody></table>`);
      continue;
    }

    const bullet = /^\s*[-*+]\s+(.*)$/;
    const number = /^\s*\d+[.)]\s+(.*)$/;
    if (bullet.test(line) || number.test(line)) {
      const ordered = number.test(line);
      const marker = ordered ? number : bullet;
      const items = [];
      while (i < lines.length) {
        const mm = marker.exec(lines[i]);
        if (mm) {
          items.push(mm[1]);
          i++;
        } else if (items.length && lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && !isBlockStart(lines[i].trim())) {
          items[items.length - 1] += ` ${lines[i].trim()}`; // wrapped line of the previous item
          i++;
        } else break;
      }
      const tag = ordered ? 'ol' : 'ul';
      html.push(`<${tag}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${tag}>`);
      continue;
    }

    // Paragraph: lines up to a blank line or the start of another block.
    const para = [];
    while (i < lines.length && lines[i].trim() && !(para.length && isBlockStart(lines[i]))) para.push(lines[i++].trim());
    html.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return html.join('\n');
}
