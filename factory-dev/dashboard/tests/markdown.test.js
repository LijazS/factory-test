import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, escapeHtml, isHttpUrl } from '../src/markdown.js';

// Every tag in the output must be one the renderer emits itself.
const ALLOWED = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'pre', 'code', 'strong', 'em', 'a', 'blockquote', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td']);
function assertOnlyOurTags(html) {
  for (const m of html.matchAll(/<\/?([a-zA-Z0-9]+)/g)) {
    assert.ok(ALLOWED.has(m[1].toLowerCase()), `unexpected tag <${m[1]}> in: ${html}`);
  }
}

test('escapeHtml', () => {
  assert.equal(escapeHtml(`<a href="x">&'</a>`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
});

test('script tags are escaped, not emitted', () => {
  const html = renderMarkdown('hello <script>alert(1)</script> world');
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('&lt;script&gt;'));
  assertOnlyOurTags(html);
});

test('onerror attributes cannot form a tag', () => {
  for (const src of ['<img src=x onerror=alert(1)>', '<IMG SRC=x OnError="alert(1)">', '`<img src=x onerror=alert(1)>`', '**<svg onload=alert(1)>**']) {
    const html = renderMarkdown(src);
    assert.ok(!/<img|<svg/i.test(html), html);
    assertOnlyOurTags(html);
  }
});

test('script and html inside code fences are escaped', () => {
  const html = renderMarkdown('```html\n<script>alert(1)</script>\n```');
  assert.equal(html, '<pre><code>&lt;script&gt;alert(1)&lt;/script&gt;</code></pre>');
});

test('javascript:, data: and relative links are neutralised to plain text', () => {
  for (const url of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html;base64,AAAA', 'vbscript:x', '/relative/path', '//evil.example/x']) {
    const html = renderMarkdown(`[click me](${url})`);
    assert.ok(!html.includes('<a '), `${url} -> ${html}`);
    assert.ok(!/href/i.test(html));
    assert.ok(html.includes('click me'));
  }
});

test('http and https links become safe anchors with rel noopener', () => {
  const html = renderMarkdown('see [the docs](https://example.com/a?x=1&y=2) now');
  assert.ok(html.includes('<a href="https://example.com/a?x=1&amp;y=2" rel="noopener noreferrer" target="_blank">the docs</a>'));
  assert.ok(renderMarkdown('[x](http://example.com)').includes('href="http://example.com"'));
});

test('a link url cannot break out of the href attribute', () => {
  const html = renderMarkdown('[x](https://e.com/"onmouseover="alert(1))');
  assert.ok(!html.includes('"onmouseover'));
  assertOnlyOurTags(html);
});

test('headings, paragraphs and inline formatting', () => {
  const html = renderMarkdown('# Title\n\n## Sub\n\nSome **bold**, _italic_, *also italic* and `code`.\nSecond line.');
  assert.ok(html.includes('<h1>Title</h1>'));
  assert.ok(html.includes('<h2>Sub</h2>'));
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<em>italic</em>'));
  assert.ok(html.includes('<em>also italic</em>'));
  assert.ok(html.includes('<code>code</code>'));
  assert.ok(html.includes('Second line.'));
});

test('inline code is not formatted inside; snake_case is not italic', () => {
  assert.equal(renderMarkdown('`a **b** _c_`'), '<p><code>a **b** _c_</code></p>');
  assert.equal(renderMarkdown('use my_var_name here'), '<p>use my_var_name here</p>');
});

test('unordered and ordered lists', () => {
  assert.equal(renderMarkdown('- one\n- two\n* three'), '<ul><li>one</li><li>two</li><li>three</li></ul>');
  assert.equal(renderMarkdown('1. first\n2. second'), '<ol><li>first</li><li>second</li></ol>');
  assert.equal(renderMarkdown('Intro\n\n- a\n  wrapped\n- b\n\nAfter'), '<p>Intro</p>\n<ul><li>a wrapped</li><li>b</li></ul>\n<p>After</p>');
});

test('list items are escaped too', () => {
  const html = renderMarkdown('- <b onclick=x>hi</b>');
  assert.ok(!html.includes('<b'));
  assertOnlyOurTags(html);
});

test('code fences keep content verbatim and do not format it', () => {
  const html = renderMarkdown('```js\nconst a = **x** && "y";\n```\n\nafter');
  assert.ok(html.startsWith('<pre><code>const a = **x** &amp;&amp; &quot;y&quot;;</code></pre>'));
  assert.ok(html.endsWith('<p>after</p>'));
});

test('an unclosed fence does not hang or leak', () => {
  assert.ok(!renderMarkdown('```\n<script>x</script>').includes('<script'));
});

test('tables render, with escaped cells', () => {
  const html = renderMarkdown('| A | B |\n|---|---|\n| 1 | <i>x</i> |');
  assert.ok(html.includes('<th>A</th>'));
  assert.ok(html.includes('<td>&lt;i&gt;x&lt;/i&gt;</td>'));
  assertOnlyOurTags(html);
});

test('empty and non-string input', () => {
  assert.equal(renderMarkdown(''), '');
  assert.equal(renderMarkdown(null), '');
  assert.equal(renderMarkdown(undefined), '');
  assert.equal(renderMarkdown(42), '<p>42</p>');
});

test('a NUL byte cannot fake an internal placeholder', () => {
  const html = renderMarkdown('`x` \u00000\u0000 [a](https://e.com)');
  assertOnlyOurTags(html);
  assert.ok(!html.includes('\u0000'));
});

test('a realistic status comment renders its table and message', () => {
  const body = '| | |\n|---|---|\n| Stage | `spec-review` |\n| Run | [run](https://github.com/a/b/actions/runs/1) |\n\nSpec ready for review: https://github.com/a/b/pull/7';
  const html = renderMarkdown(body);
  assert.ok(html.includes('<td><code>spec-review</code></td>'));
  assert.ok(html.includes('href="https://github.com/a/b/actions/runs/1"'));
  assert.ok(html.includes('Spec ready for review:'));
});

test('isHttpUrl', () => {
  assert.equal(isHttpUrl('https://github.com/a/b'), true);
  assert.equal(isHttpUrl('http://x.test'), true);
  assert.equal(isHttpUrl('javascript:alert(1)'), false);
  assert.equal(isHttpUrl('https://x.test/a b'), false);
  assert.equal(isHttpUrl(''), false);
});
