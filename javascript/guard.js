/* Betsy's CRM — route guard for protected pages.
   Load AFTER supabase CDN + javascript/db.js, BEFORE page scripts.
   Redirects unauthenticated visitors to login.html?next=<page>.
   Wires the #logoutBtn nav item when present. */
(() => {
  if (!window.Betsy || !window.Betsy.db) { location.replace('login.html'); return; }
  const next = (location.pathname.split('/').pop() || 'index.html') + location.search;
  window.Betsy.ready.then(() => {
    if (!window.Betsy.user) {
      location.replace('login.html?next=' + encodeURIComponent(next));
      return;
    }
    const lo = document.getElementById('logoutBtn');
    if (lo) lo.addEventListener('click', async e => {
      e.preventDefault();
      try { await window.Betsy.db.auth.signOut(); } catch (err) { }
      location.href = 'login.html';
    });
  });
})();
