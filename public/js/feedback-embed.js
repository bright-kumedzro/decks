/* The owner's Feedback widget, on the pages where people work (the app: home, editor, Profile, analytics; and the sign-in page). Loaded from here, as a separate static
   script, so the pages need no inline script. NEVER on the public viewer (/d/), present mode, the presenter view, /admin or server-rendered pages: those do not include this file
   and their Content-Security-Policy (vercel.json) does not allow the widget's host. The site key is public. The widget keeps clear of Decks' own controls through the
   --feedback-offset and --feedback-launcher hooks set in css/ui.css (lifted on phones; hidden while a dialog, a menu or present mode is open). */
(function () {
  if (document.querySelector('script[data-site="logIeM0E_6tiJtyy"]')) return;
  var s = document.createElement('script');
  s.src = 'https://feedback.brightkumedzro.com/w.js';
  s.async = true;
  s.setAttribute('data-site', 'logIeM0E_6tiJtyy');
  document.head.appendChild(s);
})();
