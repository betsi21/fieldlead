/* Betsy's CRM shared Supabase client + auth.
   Load AFTER the Supabase CDN script, BEFORE page scripts.
   Creates the single client for the page; cloud.js and calls.js reuse it. */
window.Betsy = (() => {
  const URL_ = 'https://xnbxcpofatgydhymagin.supabase.co';
  const PUBLIC_KEY = 'sb_publishable_bi3QTDUjGQ4E6roQu87RzA_T0VZeQLv';
  const db = window.supabase ? window.supabase.createClient(URL_, PUBLIC_KEY, {
    auth: {
      // sessionStorage: session survives page loads within this tab but is
      // destroyed when the tab/browser closes — no silent re-login later.
      storage: window.sessionStorage,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false
    }
  }) : null;
  // One-time cleanup: sessions stored by the previous localStorage config are
  // ignored now, but the stale credential should not linger on disk.
  try {
    Object.keys(localStorage)
      .filter(k => k.indexOf('sb-') === 0 && k.indexOf('-auth-token') > 0)
      .forEach(k => localStorage.removeItem(k));
  } catch (e) { }
  let user = null;
  const authListeners = [];
  const ready = db ? db.auth.getSession().then(({ data }) => { user = data.session?.user || null; }) : Promise.resolve();
  if (db) db.auth.onAuthStateChange((event, session) => {
    user = session?.user || null;
    authListeners.forEach(fn => fn(user));
  });

  function esc(v = '') { return String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  function showLogin() {
    return new Promise(resolve => {
      const box = document.createElement('div');
      box.className = 'modal-backdrop'; box.style.zIndex = 60;
      box.innerHTML = '<form class="modal" style="max-width:360px;padding:22px;display:grid;gap:12px"><h2 style="margin:0">Sign in to Betsy&#39;s CRM</h2><input type="text" placeholder="Username" required autocapitalize="none" autocomplete="username"><input type="password" placeholder="Password" required autocomplete="current-password"><button class="btn primary">Sign in</button><div class="notice" role="alert"></div></form>';
      document.body.appendChild(box);
      box.firstChild.onsubmit = async e => {
        e.preventDefault();
        const [email, password] = box.querySelectorAll('input');
        const { data, error } = await db.auth.signInWithPassword({ email: email.value.includes('@') ? email.value.trim() : email.value.trim().toLowerCase() + '@example.com', password: password.value });
        if (error) { box.querySelector('.notice').textContent = 'Wrong username or password, or no connection.'; return; }
        user = data.user; box.remove(); resolve(user);
      };
    });
  }

  // Removes per-session UI caches (call targets, daily-queue cache, last-user
  // marker). Deliberately does NOT touch 'fieldlead.*' keys — those hold the
  // primary Field Leads store and cloud-sync baselines, which are shared team
  // data, not per-account caches.
  function clearCaches() {
    try {
      Object.keys(localStorage)
        .filter(k => k.indexOf('betsy.') === 0)
        .forEach(k => localStorage.removeItem(k));
    } catch (e) { }
  }

  return {
    db,
    get user() { return user; },
    ready,
    onAuth(fn) { authListeners.push(fn); },
    clearCaches,
    async requireAuth() {
      await ready;
      if (user) return user;
      return showLogin();
    },
    esc
  };
})();
