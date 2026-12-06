/* Lumen Factory prototype: shared shell and small interactions */
(function () {
  const body = document.body;
  const page = body.dataset.page || '';
  const tab = body.dataset.tab || '';
  const detail = body.hasAttribute('data-detail');

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  };
  const theme = store.get('fos-theme2');
  if (theme === 'dark') document.documentElement.dataset.theme = 'dark';

  const cur = (k, v) => (k === v ? ' aria-current="page"' : '');
  const nav = [
    ['home', 'index.html', 'Home'],
    ['approvals', 'approvals.html', 'Assigned to me', '4'],
    ['apps', 'apps.html', 'Applications'],
    ['activity', 'governance.html', 'Activity'],
    ['settings', 'integrations.html', 'Settings'],
  ];

  const top = `
  <header class="top">
    <div class="top-in">
      <a class="brand" href="index.html"><span class="mark" aria-hidden="true"><i></i><i></i><i></i></span><span class="word">Lumen Factory</span></a>
      <nav class="topnav" aria-label="Main">
        ${nav.map(([k, h, l, n]) => `<a href="${h}"${cur(page, k)}>${l}${n ? `<span class="n">${n}</span>` : ''}</a>`).join('')}
      </nav>
      <div class="top-right">
        <button class="btn sm stop" id="stopBtn" title="Pause every agent, merge and deploy across all applications"><span class="lbl">Stop the line</span><span aria-hidden="true">■</span></button>
        <button class="btn sm" id="themeBtn" aria-label="Switch light or dark">◐</button>
        <span class="avatar" title="Priya Raman">PR</span>
      </div>
    </div>
  </header>
  <div class="stopbar" role="status"><div class="in"><span class="grow">The line is stopped. No agent runs, nothing merges and nothing deploys until someone restarts it.</span><button id="restartBtn">Restart the line</button></div></div>`;

  const tabs = [
    ['line', 'app-overview.html', 'Line'],
    ['approvals', 'app-approvals.html', 'Approvals', '5', 'gate'],
    ['work', 'app-work.html', 'Work', '24'],
    ['prs', 'app-prs.html', 'Pull requests', '6'],
    ['qa', 'app-qa.html', 'QA'],
    ['security', 'app-security.html', 'Security', '3'],
    ['deploy', 'app-platform.html', 'Deployments'],
    ['controls', 'app-policy.html', 'Controls'],
    ['connections', 'app-connections.html', 'Connections', '11'],
  ];
  const tools = ['github', 'jira', 'argo', 'trivy', 'sentry', 'pagerduty'];
  const appHead = tab && !detail ? `
    <div class="crumb"><a href="apps.html">Applications</a></div>
    <div class="app-head">
      <div class="grow">
        <h1>payments-api</h1>
        <div class="sub">Card payments and refunds · Critical · Owner Priya Raman</div>
      </div>
      <a class="mode" href="app-policy.html" title="What the factory may do on this application"><span class="lad"><i class="on"></i><i class="on"></i><i class="on"></i><i></i></span>Opens PRs · people approve</a>
      <a class="app-tools" href="app-connections.html" title="Connections">${tools.map(t => `<span class="tile sm"><img src="assets/icons/${t}.svg" alt="${t}"></span>`).join('')}</a>
      <button class="btn primary" data-drawer="newWork">New work item</button>
    </div>
    <nav class="tabs" aria-label="Application">${tabs.map(([k, h, l, n, c]) => `<a href="${h}"${cur(tab, k)}>${l}${n ? `<span class="n ${c || ''}">${n}</span>` : ''}</a>`).join('')}</nav>` : '';

  const newWork = `
  <div class="drawer" id="newWork" role="dialog" aria-label="New work item">
    <div class="drawer-head"><div class="grow"><h2>New work item</h2><div class="small muted">Creates an issue in Jira project PAY</div></div><button class="btn sm" data-close>Close</button></div>
    <div class="drawer-body">
      <div class="form">
        <div class="field"><label for="nw-title">Title</label><input id="nw-title" class="input" value="Partial refunds above $10k need a second approver"></div>
        <div class="field"><label for="nw-desc">What should change</label><textarea id="nw-desc" class="input">Refunds over $10,000 wait for a second person in the merchant's team before they are sent.</textarea></div>
        <div class="two">
          <div class="field"><label for="nw-type">Type</label><select id="nw-type" class="input"><option>Feature</option><option>Bug</option><option>Refactor</option></select></div>
          <div class="field"><label for="nw-pri">Priority</label><select id="nw-pri" class="input"><option>P2</option><option>P1</option><option>P3</option></select></div>
        </div>
      </div>
      <dl class="kv"><dt>Gates it will pass</dt><dd>Spec approval, code review (2 people, refunds is critical code), release approval</dd></dl>
    </div>
    <div class="drawer-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" data-close data-toast="PAY-431 created in Jira">Create work item</button></div>
  </div>`;

  const content = document.querySelector('main.page');
  body.insertAdjacentHTML('afterbegin', top);
  if (content && appHead) content.insertAdjacentHTML('afterbegin', appHead);
  body.insertAdjacentHTML('beforeend', `<div class="scrim" id="scrim"></div>${tab ? newWork : ''}<div class="toast" id="toast" role="status"></div>`);

  function toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2400);
  }

  document.getElementById('themeBtn').onclick = () => {
    const dark = document.documentElement.dataset.theme !== 'dark';
    if (dark) document.documentElement.dataset.theme = 'dark'; else delete document.documentElement.dataset.theme;
    store.set('fos-theme2', dark ? 'dark' : 'light');
  };

  const setStopped = (on) => { body.classList.toggle('stopped', on); store.set('fos-stop', on ? '1' : '0'); };
  setStopped(store.get('fos-stop') === '1');
  document.getElementById('stopBtn').onclick = () => { setStopped(true); toast('Line stopped. 14 agent runs paused'); };
  document.getElementById('restartBtn').onclick = () => { setStopped(false); toast('Line restarted'); };

  const scrim = document.getElementById('scrim');
  const close = () => { document.querySelectorAll('.drawer.show').forEach(d => d.classList.remove('show')); scrim.classList.remove('show'); };
  scrim.onclick = close;
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-drawer],[data-close],[data-toast],.switch,.seg button,[data-href]');
    if (!t) return;
    if (t.dataset.drawer) { e.preventDefault(); const d = document.getElementById(t.dataset.drawer); if (d) { d.classList.add('show'); scrim.classList.add('show'); } }
    if (t.hasAttribute('data-close')) close();
    if (t.dataset.toast) toast(t.dataset.toast);
    if (t.classList.contains('switch')) { t.classList.toggle('on'); t.setAttribute('aria-pressed', t.classList.contains('on')); }
    if (t.matches('.seg button')) {
      t.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === t));
      if (t.dataset.show) {
        const g = t.closest('[data-group]') || document;
        g.querySelectorAll('[data-panel]').forEach(p => p.classList.toggle('show', p.dataset.panel === t.dataset.show));
      }
    }
    if (t.dataset.href && !e.target.closest('a,button')) location.href = t.dataset.href;
  });

  document.querySelectorAll('[data-group]').forEach(g => {
    const first = g.querySelector('.seg button.on[data-show]') || g.querySelector('.seg button[data-show]');
    if (first) g.querySelectorAll('[data-panel]').forEach(p => p.classList.toggle('show', p.dataset.panel === first.dataset.show));
  });
})();
