/* Betsy's CRM — route guard for protected pages.
   Load AFTER supabase CDN + javascript/db.js, BEFORE page scripts.
   Redirects unauthenticated visitors to login.html?next=<page>.
   Detects account switches, clears per-session caches, wires #logoutBtn. */
(() => {
  if (!window.Betsy || !window.Betsy.db) { location.replace('login.html'); return; }
  const LAST_USER = 'betsy.lastuser';
  const next = (location.pathname.split('/').pop() || 'index.html') + location.search;
  window.Betsy.ready.then(() => {
    if (!window.Betsy.user) {
      location.replace('login.html?next=' + encodeURIComponent(next));
      return;
    }
    // Different account than the one that last used this browser profile?
    // Drop that user's cached UI state before any page script reads it.
    try {
      const last = localStorage.getItem(LAST_USER);
      if (last && last !== window.Betsy.user.id) window.Betsy.clearCaches();
      localStorage.setItem(LAST_USER, window.Betsy.user.id);
    } catch (e) { }

    const lo = document.getElementById('logoutBtn');
    if (lo) lo.addEventListener('click', async e => {
      e.preventDefault();
      try { await window.Betsy.db.auth.signOut(); } catch (err) { }
      try { localStorage.removeItem(LAST_USER); } catch (err2) { }
      window.Betsy.clearCaches();
      location.href = 'login.html';
    });
  });
})();
