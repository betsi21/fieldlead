/* Betsy's CRM cloud sync (Supabase). Load AFTER the app script. */
(() => {
  const URL_ = 'https://xnbxcpofatgydhymagin.supabase.co';
  const PUBLIC_KEY = 'sb_publishable_bi3QTDUjGQ4E6roQu87RzA_T0VZeQLv';
  const KEY = 'fieldlead.crm.v1';
  if (!window.supabase) { console.warn('Supabase did not load; working on this device only.'); return; }
  const db = window.supabase.createClient(URL_, PUBLIC_KEY);
  let user = null, busy = false, again = false, timer;

  const read = () => JSON.parse(localStorage.getItem(KEY) || '[]');
  const stamp = x => x.updatedAt || '';
  const signature = list => list.map(x => x.id + '|' + stamp(x)).sort().join();

  const badge = document.createElement('button');
  badge.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:20;border:1px solid #e4e9e5;border-radius:99px;background:#fff;color:#24364b;padding:8px 12px;font-size:12px';
  badge.onclick = () => sync();
  document.body.appendChild(badge);
  const status = text => { badge.textContent = text; };

  async function fetchAll() {
    const rows = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from('leads').select('data').order('id').range(from, from + 999);
      if (error) throw error;
      rows.push(...data.map(r => r.data));
      if (data.length < 1000) return rows;
    }
  }

  async function sync() {
    if (!user) return;
    if (busy) { again = true; return; }
    busy = true; status('Syncing…');
    try {
      const baseKey = 'fieldlead.synced.' + user.id;
      const base = JSON.parse(localStorage.getItem(baseKey) || '{}'); // what this device last saw in the cloud
      const before = localStorage.getItem(KEY) || '[]';
      const local = JSON.parse(before);
      if (!localStorage.getItem('fieldlead.before-cloud')) localStorage.setItem('fieldlead.before-cloud', before);
      const cloud = new Map((await fetchAll()).map(x => [x.id, x]));

      const upload = local.filter(x => {
        if (base[x.id] !== undefined && base[x.id] === stamp(x)) return false; // unchanged here
        const c = cloud.get(x.id);
        return !c || stamp(x) > stamp(c); // newest edit wins
      });
      if (upload.length) {
        const { error } = await db.from('leads').upsert(upload.map(x => ({ user_id: user.id, id: x.id, data: x })), { onConflict: 'user_id,id' });
        if (error) throw error;
        upload.forEach(x => cloud.set(x.id, x));
      }
      const here = new Set(local.map(x => x.id));
      const removed = Object.keys(base).filter(id => !here.has(id) && cloud.has(id));
      for (const id of removed) {
        const { error } = await db.from('leads').delete().eq('id', id);
        if (error) throw error;
        cloud.delete(id);
      }

      if ((localStorage.getItem(KEY) || '[]') !== before) { again = true; return; } // edited mid-sync
      const merged = [...cloud.values()];
      const changed = signature(merged) !== signature(local);
      const formOpen = !document.getElementById('leadModal').classList.contains('hidden');
      if (changed && formOpen) { status('New data waiting. Tap after saving'); return; }
      localStorage.setItem(baseKey, JSON.stringify(Object.fromEntries(merged.map(x => [x.id, stamp(x)]))));
      if (changed) { write.call(localStorage, KEY, JSON.stringify(merged)); location.reload(); return; }
      status('Synced ✓');
    } catch (e) {
      console.error(e);
      status('Not synced. Tap to retry');
    } finally {
      busy = false;
      if (again) { again = false; sync(); }
    }
  }

  const write = Storage.prototype.setItem;
  Storage.prototype.setItem = function (k, v) {
    write.call(this, k, v);
    if (this === localStorage && k === KEY) { clearTimeout(timer); timer = setTimeout(sync, 300); }
  };

  function showLogin() {
    const box = document.createElement('div');
    box.className = 'modal-backdrop'; box.style.zIndex = 30;
    box.innerHTML = '<form class="modal" style="max-width:360px;padding:22px;display:grid;gap:12px"><h2 style="margin:0">Sign in to Betsy&#39;s CRM</h2><input type="text" placeholder="Username" required autocapitalize="none" autocomplete="username"><input type="password" placeholder="Password" required autocomplete="current-password"><button class="btn primary">Sign in</button><div class="notice" role="alert"></div></form>';
    document.body.appendChild(box);
    box.firstChild.onsubmit = async e => {
      e.preventDefault();
      const [email, password] = box.querySelectorAll('input');
      const { data, error } = await db.auth.signInWithPassword({ email: email.value.includes("@") ? email.value.trim() : email.value.trim().toLowerCase() + "@example.com", password: password.value });
      if (error) { box.querySelector('.notice').textContent = "Wrong username or password, or no connection."; return; }
      user = data.user; box.remove(); sync();
    };
  }

  const footer = document.querySelector('.footer');
  if (footer) footer.textContent = 'Betsy\'s CRM syncs your records to your private cloud database.';
  db.auth.getSession().then(({ data }) => { user = data.session?.user || null; user ? sync() : showLogin(); });
  addEventListener('online', sync);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
})();
