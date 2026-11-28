/* Theme: loaded synchronously in <head> of every page (external, so the CSP needs no inline script). Sets data-theme on <html>
   before first paint: the saved choice (localStorage "theme": "light" | "dark") or, with none, the system setting, followed live.
   Any [data-theme-toggle] button flips it and saves the choice. */
(function () {
  var root = document.documentElement, mq = matchMedia('(prefers-color-scheme: dark)');
  var COLORS = { light: '#ffffff', dark: '#0c0c0c' };
  function saved() { try { var v = localStorage.getItem('theme'); return v === 'light' || v === 'dark' ? v : null; } catch (e) { return null; } }
  function current() { return saved() || (mq.matches ? 'dark' : 'light'); }
  function metas(t, explicit) {
    var list = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < list.length; i++) {
      var m = list[i]; if (m.hasAttribute('data-keep')) continue;   // the viewer is cinema: its colour never changes
      if (explicit) { m.setAttribute('content', COLORS[t]); m.removeAttribute('media'); } else if (m.dataset.t) { m.setAttribute('content', COLORS[m.dataset.t]); m.setAttribute('media', '(prefers-color-scheme: ' + m.dataset.t + ')'); }
    }
  }
  function apply() { var t = current(); root.setAttribute('data-theme', t); metas(t, !!saved()); label(t); }
  function label(t) {
    var b = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < b.length; i++) { b[i].setAttribute('aria-label', t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'); b[i].setAttribute('title', t === 'dark' ? 'Light theme' : 'Dark theme'); }
  }
  apply();
  (mq.addEventListener ? mq.addEventListener.bind(mq, 'change') : mq.addListener.bind(mq))(function () { if (!saved()) apply(); });
  addEventListener('storage', function (e) { if (e.key === 'theme') apply(); });
  document.addEventListener('DOMContentLoaded', function () {
    label(current());
    document.addEventListener('click', function (e) {
      var t = e.target.closest && e.target.closest('[data-theme-toggle]'); if (!t) return;
      var next = current() === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('theme', next); } catch (err) { /* private mode: the choice lasts for this page only */ root.setAttribute('data-theme', next); }
      apply(); if (!saved()) { root.setAttribute('data-theme', next); label(next); }
    });
  });
})();
