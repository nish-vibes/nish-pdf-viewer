// Runs before first paint: uses the last chosen appearance (or the system's) so there is no theme flash.
(function () {
  var m = null;
  try { m = localStorage.getItem('nish.mode'); } catch (e) {}
  if (m !== 'light' && m !== 'night' && m !== 'dark') {
    m = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'light';
  }
  document.documentElement.setAttribute('data-resolved-mode', m);
})();
