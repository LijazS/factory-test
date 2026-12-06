// Runs before first paint so the page does not flash the wrong theme.
(function () {
  var saved = null;
  try { saved = localStorage.getItem('factory-theme'); } catch (e) { /* storage blocked */ } // slop-guard: allow swallowed-exceptions
  var dark = saved ? saved === 'dark' : window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  if (dark) document.documentElement.dataset.theme = 'dark';
})();
