// Runs before first paint: picks Light or Night from the system so there is no theme flash.
(function () {
  var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.setAttribute('data-resolved-mode', dark ? 'night' : 'light');
})();
