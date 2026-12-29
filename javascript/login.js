/* Betsy's CRM — login page logic.
   Load AFTER supabase CDN + javascript/db.js. */
(() => {
  const $ = id => document.getElementById(id);
  const next = (() => {
    const n = new URLSearchParams(location.search).get('next') || '';
    return /^[\w-]+\.html$/.test(n) ? n : 'index.html';
  })();
  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('loginBtn'), err = $('loginError');
    err.textContent = '';
    btn.disabled = true; btn.textContent = 'Signing in…';
    const { error } = await window.Betsy.db.auth.signInWithPassword({
      email: $('loginEmail').value.trim(),
      password: $('loginPassword').value
    });
    btn.disabled = false; btn.textContent = 'Sign in';
    if (error) { err.textContent = 'Incorrect email or password.'; return; }
    window.Betsy.clearCaches(); // fresh account → drop previous user's caches
    location.href = next;
  });
  // already signed in → go straight in
  window.Betsy.ready.then(() => { if (window.Betsy.user) location.replace(next); });
})();
