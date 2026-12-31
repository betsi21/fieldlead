/* Betsy's CRM — Calls Management.
   Load AFTER supabase CDN + javascript/db.js. Requires the Stage-2 migration. */
(() => {
const db = window.Betsy && window.Betsy.db;
if (!db) { document.getElementById('queueList').innerHTML = '<div class="empty">Supabase failed to load. Check your connection.</div>'; return; }
const esc = window.Betsy.esc, $ = id => document.getElementById(id);
const LEADS_KEY = 'fieldlead.crm.v1';
const TARGETS_LS = 'betsy.callsettings.v1';
const SETTING_SCRIPT = 'call_script';
const BUCKET = 'crm-files', SCRIPT_PATH = 'call-script/current.pdf';

const OUTCOMES = [
  ['no_answer', 'No answer'], ['busy', 'Busy / switched off'],
  ['wrong_number', 'Wrong number'], ['wrong_building', 'Different building / number belongs to another building'],
  ['receptionist', 'Receptionist answered'], ['manager_unavailable', 'Manager / decision-maker unavailable'],
  ['existing_system', 'Existing system'], ['interested', 'Interested'],
  ['not_interested', 'Not interested'], ['referral', 'Referral received'],
  ['follow_up_requested', 'Follow-up requested'], ['meeting_booked', 'Meeting booked']
];
const UNANSWERED = new Set(['no_answer', 'busy']);
const FLAG_OUTCOMES = new Set(['wrong_number', 'wrong_building']);
const PRIORITIES = ['High', 'Medium', 'Medium-low', 'Low'];
const PRIORITY_RANK = { 'High': 0, 'Medium': 1, 'Medium-low': 2, 'Low': 3 };
const RETRY_SLOTS = ['09:30', '13:00', '16:30'];
const TARGETS_DEFAULT = { attempts: 15, max: 20, meaningful: 3 };
const EXCLUDE_STATUS = new Set(['not_interested', 'meeting_booked']);

let contacts = [], attempts = [], meetings = [], targets = loadTargets(), lastReport = null;

/* ---------- helpers ---------- */
let toastTimer;
function toast(msg, action) {
  const t = $('toast');
  t.innerHTML = esc(msg) + (action ? ` <button type="button" id="toastAction">${esc(action.label)}</button>` : '');
  t.classList.add('show'); clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), action ? 6000 : 2600);
  const b = $('toastAction');
  if (b) b.onclick = () => { action.fn(); t.classList.remove('show'); };
}
const pad = n => String(n).padStart(2, '0');
/* All CRM dates use the Ethiopia calendar date (Africa/Addis_Ababa, UTC+3,
   no DST). */
const TZ = 'Africa/Addis_Ababa';
const ADDIS_OFFSET_MS = 3 * 3600 * 1000;
const addisFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
function addisParts(d) {
  const p = {};
  addisFmt.formatToParts(d).forEach(x => { if (x.type !== 'literal') p[x.type] = x.value; });
  return p;
}
function addisDayStr(d) { const p = addisParts(d); return `${p.year}-${p.month}-${p.day}`; }
const addisToday = () => addisDayStr(new Date());
function addisEOD() { // last millisecond of today in Addis Ababa
  return new Date(Date.parse(addisToday() + 'T00:00:00+03:00') + 86400000 - 1);
}
function addisDayRange(dateStr) { // 'YYYY-MM-DD' → ISO start/end in Addis time
  return { start: new Date(dateStr + 'T00:00:00+03:00').toISOString(), end: new Date(dateStr + 'T23:59:59.999+03:00').toISOString() };
}
function addisDayPlus(dayStr, n) { // 'YYYY-MM-DD' + n calendar days → 'YYYY-MM-DD'
  const [y, m, d] = dayStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
function dateValue(v) { if (!v) return null; const d = new Date(v); return isNaN(d) ? null : d; }
const DISP_OPTS = { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
const DISP_DATE_OPTS = { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric' };
function fmtDT(v) { const d = dateValue(v); return d ? d.toLocaleString('en-US', DISP_OPTS) : '—'; }
function fmtD(v) { const d = dateValue(v); return d ? d.toLocaleDateString('en-US', DISP_DATE_OPTS) : '—'; }
function toLocalInput(d) { const p = addisParts(d || new Date()); return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`; }
function fromLocalInput(v) { // interpret 'YYYY-MM-DDTHH:MM' as Addis Ababa local time
  if (!v) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - ADDIS_OFFSET_MS).toISOString();
}
const normText = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const digits = s => String(s || '').replace(/\D/g, '');
function phonesMatch(a, b) {
  let da = digits(a), dbb = digits(b);
  if (!da || !dbb) return false;
  // normalize Ethiopian formats: +251… / 00251… / 09… local trunk all reduce
  // to the national significant number so the same phone dedupes correctly
  const nat = d => {
    if (d.startsWith('00')) d = d.slice(2);
    if (d.startsWith('251') && d.length >= 12) return d.slice(3);
    if (d.startsWith('0') && d.length === 10) return d.slice(1);
    return d;
  };
  da = nat(da); dbb = nat(dbb);
  if (da === dbb) return true;
  const [s, l] = da.length >= dbb.length ? [dbb, da] : [da, dbb];
  return s.length >= 7 && l.endsWith(s);
}
/* Phone eligibility for the outbound queue: 7–15 digits is callable. */
function phoneInfo(c) {
  const d = digits(c && c.phone);
  if (!d) return { status: 'missing', digits: '' };
  if (d.length < 7 || d.length > 15) return { status: 'invalid', digits: d };
  return { status: 'ok', digits: d };
}
const hasUsablePhone = c => phoneInfo(c).status === 'ok';
/* A contact's next action is due when it has no scheduled time or its
   scheduled time is today (Addis) or earlier. Future dates stay out. */
const actionDue = c => !c.next_action_at || new Date(c.next_action_at).getTime() <= addisEOD().getTime();
const outcomeLabel = k => (OUTCOMES.find(o => o[0] === k) || [k, k])[1];
const sourceLabel = s => ({ boss: "Boss's list", research: 'My research', field_leads: 'Field Leads', referral: 'Referral', manual: 'Manual' }[s] || s || '—');

/* ---------- targets ---------- */
function loadTargets() {
  try { return { ...TARGETS_DEFAULT, ...(JSON.parse(localStorage.getItem(TARGETS_LS) || '{}')) }; }
  catch (e) { return { ...TARGETS_DEFAULT }; }
}
async function saveTargets() {
  localStorage.setItem(TARGETS_LS, JSON.stringify(targets));
  try { await db.from('app_settings').upsert({ key: 'call_targets', value: targets }, { onConflict: 'key' }); } catch (e) { /* local copy still works */ }
  renderProgress();
}
async function loadSharedTargets() {
  try {
    const { data } = await db.from('app_settings').select('value').eq('key', 'call_targets').maybeSingle();
    if (data && data.value) { targets = { ...TARGETS_DEFAULT, ...data.value }; localStorage.setItem(TARGETS_LS, JSON.stringify(targets)); }
  } catch (e) { /* keep local */ }
}

/* ---------- daily queue (per-user, persisted in app_settings) ---------- */
const QUEUE_MAX = 20;
let dailyQueue = { date: '', target: 15, ids: [], dismissed: [] };
let queueLoaded = false;
const queueKey = () => 'daily_queue.' + (window.Betsy.user ? window.Betsy.user.id : 'anon');
const clampQueueTarget = v => Math.min(QUEUE_MAX, Math.max(10, +v || 15));
async function loadDailyQueue() {
  if (queueLoaded) return;
  queueLoaded = true;
  try {
    const { data } = await db.from('app_settings').select('value').eq('key', queueKey()).maybeSingle();
    if (data && data.value) dailyQueue = { date: '', target: 15, ids: [], dismissed: [], ...data.value };
  } catch (e) { /* keep defaults */ }
  try {
    const local = JSON.parse(localStorage.getItem('betsy.dailyqueue.' + (window.Betsy.user ? window.Betsy.user.id : 'anon')) || 'null');
    if (local && local.date === addisToday() && (!dailyQueue.date || local.date >= dailyQueue.date)) dailyQueue = { ...dailyQueue, ...local };
  } catch (e) { }
  if (!Array.isArray(dailyQueue.ids)) dailyQueue.ids = [];
  if (!Array.isArray(dailyQueue.dismissed)) dailyQueue.dismissed = [];
  dailyQueue.target = clampQueueTarget(dailyQueue.target);
}
function saveDailyQueue() {
  dailyQueue.target = clampQueueTarget(dailyQueue.target);
  try { localStorage.setItem('betsy.dailyqueue.' + (window.Betsy.user ? window.Betsy.user.id : 'anon'), JSON.stringify(dailyQueue)); } catch (e) { }
  db.from('app_settings').upsert({ key: queueKey(), value: dailyQueue }, { onConflict: 'key' }).then(() => { }, () => { });
}
function isInterestedFollowup(c) {
  const interested = (lastOutcome(c) || {}).outcome === 'interested' ||
    (c.extra && c.extra.lead && c.extra.lead.interest === 'Interested');
  return !!interested && isCallable(c) &&
    (c.next_action === 'callback' || (c.next_action_at && new Date(c.next_action_at).getTime() <= addisEOD().getTime()));
}
/* selection priority: overdue callbacks/follow-ups → due-today
   callbacks/follow-ups → calls scheduled today → high priority →
   interested follow-ups → other follow-ups → new contacts → retries.
   Field verification is never auto-selected (manual add only). */
function selectionOrder(c) {
  const e = queueEntry(c);
  if (!e || e.kind === 'verify') return null;
  const t = addisToday();
  const od = c.next_action_at ? addisDayStr(new Date(c.next_action_at)) : null;
  const dated = ['callback', 'followup', 'scheduled'].includes(e.kind) && od;
  if (dated && od < t) return 0;                    // overdue scheduled work
  if (dated && od === t && e.kind !== 'scheduled') return 1; // due today
  if (e.kind === 'scheduled') return 2;              // call assigned for today
  if (e.kind === 'high') return 3;
  if (isInterestedFollowup(c)) return 4;
  if (e.kind === 'followup') return 5;
  if (e.kind === 'new') return 6;
  if (e.kind === 'retry') return 7;
  return null;
}
function eligibleSorted() {
  return contacts.map(c => ({ c, o: selectionOrder(c) })).filter(x => x.o !== null)
    .sort((a, b) => a.o - b.o ||
      (PRIORITY_RANK[a.c.priority] ?? 1) - (PRIORITY_RANK[b.c.priority] ?? 1) ||
      (new Date(a.c.next_action_at || 8640000000000000) - new Date(b.c.next_action_at || 8640000000000000)) ||
      (a.c.building_name || '').localeCompare(b.c.building_name || ''));
}
function carryOver(c) {
  const e = queueEntry(c);
  if (!e) return false;
  return e.kind === 'callback' || e.kind === 'scheduled' || e.kind === 'followup' || e.kind === 'retry' ||
    (c.next_action_at && new Date(c.next_action_at).getTime() <= addisEOD().getTime());
}
function fillQueue() {
  const blocked = new Set([...(dailyQueue.dismissed || []), ...dailyQueue.ids]);
  for (const { c } of eligibleSorted()) {
    if (dailyQueue.ids.length >= dailyQueue.target) break;
    if (!blocked.has(c.id)) { dailyQueue.ids.push(c.id); blocked.add(c.id); }
  }
}
function refreshDailyQueue() {
  const before = JSON.stringify(dailyQueue);
  dailyQueue.target = clampQueueTarget(dailyQueue.target);
  const t = addisToday();
  if (dailyQueue.date !== t) {
    // new day: carry forward unfinished scheduled work only
    const carried = (dailyQueue.ids || []).filter(id => {
      const c = contacts.find(x => x.id === id);
      return c && carryOver(c);
    });
    dailyQueue = { date: t, target: clampQueueTarget(dailyQueue.target), ids: carried, dismissed: [] };
  } else {
    dailyQueue.ids = (dailyQueue.ids || []).filter(id => {
      const c = contacts.find(x => x.id === id);
      if (!c || (dailyQueue.dismissed || []).includes(id)) return false;
      const e = queueEntry(c);
      // keep auto-selected contacts and manually-added field-verification items
      return !!e && (selectionOrder(c) !== null || e.kind === 'verify');
    });
  }
  fillQueue();
  if (JSON.stringify(dailyQueue) !== before) saveDailyQueue();
}
/* Kinds that represent due work (or a manually added field visit) and are
   always preserved when the daily target changes. 'high' and 'new' are
   discretionary fillers — 'new' cold prospects are trimmed first. */
const MANDATORY_KINDS = new Set(['callback', 'scheduled', 'followup', 'retry']);
function setDailyTarget(v) {
  dailyQueue.target = clampQueueTarget(v);
  refreshDailyQueue(); // correct date + fill up to the new target (add-only)
  const keep = [], discretionary = [];
  for (const id of dailyQueue.ids) {
    const c = contacts.find(x => x.id === id);
    if (!c) continue;
    const e = queueEntry(c);
    if (!e) continue; // no longer eligible — drop
    if (e.kind === 'verify' || MANDATORY_KINDS.has(e.kind)) keep.push(id);
    else discretionary.push({ id, o: selectionOrder(c) ?? 99 });
  }
  discretionary.sort((a, b) => a.o - b.o);
  const room = Math.max(0, dailyQueue.target - keep.length);
  dailyQueue.ids = [...keep, ...discretionary.slice(0, room).map(d => d.id)];
  // trimmed contacts are NOT dismissed — they stay eligible for manual add
  // and for tomorrow's queue; only today's membership changes.
  saveDailyQueue();
}
function addToQueue(id) {
  const c = contacts.find(x => x.id === id);
  const e = c && queueEntry(c);
  if (!e) { toast('This contact is not eligible for today\'s queue.'); return; }
  if (dailyQueue.ids.includes(id)) return;
  if (dailyQueue.ids.length >= QUEUE_MAX) { toast(`Daily queue is full (${QUEUE_MAX} maximum). Remove someone first.`); return; }
  dailyQueue.ids.push(id);
  dailyQueue.dismissed = (dailyQueue.dismissed || []).filter(x => x !== id);
  saveDailyQueue(); renderAll(); toast('Added to today\'s queue');
}
function removeFromQueue(id) {
  if (!dailyQueue.ids.includes(id)) return;
  dailyQueue.ids = dailyQueue.ids.filter(x => x !== id);
  dailyQueue.dismissed = [...(dailyQueue.dismissed || []), id];
  saveDailyQueue(); renderAll(); toast('Removed from today\'s queue');
}

/* ---------- data loading ---------- */
async function loadAll() {
  const [c, a, m] = await Promise.all([
    db.from('contacts').select('*'),
    db.from('call_attempts').select('*'),
    db.from('meetings').select('*')
  ]);
  if (c.error || a.error || m.error) {
    toast('Could not load call data. If this is the first run, apply supabase/migrations/001_calls_module.sql in the Supabase SQL editor.');
    $('queueList').innerHTML = '<div class="empty">Database tables not found yet — see README for the migration step.</div>';
    return;
  }
  contacts = c.data || []; attempts = a.data || []; meetings = m.data || [];
  buildStatusFilter();
  await syncFieldLeads();
  renderAll();
}
function reload() { loadAll(); }

/* ---------- field leads → contacts ---------- */
function leadToContact(x) {
  const pr = { High: 'High', Medium: 'Medium', Low: 'Low' }[x.priority] || 'Medium';
  const waiting = x.nextStep === 'Wait for them to call';
  const meeting = ['In-person meeting', 'Demo day'].includes(x.nextStep);
  return {
    building_name: x.building || '', building_type: x.buildingType || null, area: x.area || null,
    contact_name: x.contact || null, role: x.role || null, phone: x.phone || null,
    priority: pr,
    status: waiting ? 'waiting_inbound' : 'new',
    next_action: waiting ? 'wait' : (meeting ? 'none' : 'call'),
    next_action_at: waiting ? null : (x.followUp ? new Date(x.followUp).toISOString() : null),
    notes: [x.response, x.notes, x.existingSystem ? 'Existing system: ' + x.existingSystem : ''].filter(Boolean).join(' · ') || null,
    source: 'field_leads', sources: ['field_leads'],
    extra: { lead_id: x.id || null, lead_updated_at: x.updatedAt || null, lead: x }
  };
}
function findContactMatch(cand, pool) {
  if (digits(cand.phone)) {
    const hit = pool.find(c => phonesMatch(c.phone, cand.phone));
    if (hit) return hit;
  }
  const key = normText(cand.building_name) + '|' + normText(cand.contact_name);
  if (key !== '|') return pool.find(c => normText(c.building_name) + '|' + normText(c.contact_name) === key) || null;
  const bkey = normText(cand.building_name);
  return pool.find(c => normText(c.building_name) === bkey && !digits(c.phone) && !digits(cand.phone)) || null;
}
/* ---------- import reconciliation ----------
   Match order for an imported row:
   1. phone digits (phonesMatch) — exactly one hit merges, several → review
   2. building + contact name — exactly one hit merges, several → review
   3. building-only — ONLY when exactly one same-building contact has no
      usable phone and no conflicting contact name (repairs rows that were
      imported earlier with phone/contact_name = null)
   Anything else inserts as a new contact. Ambiguous rows are never guessed. */
function importPhonePatch(m, cand) {
  const cDig = digits(cand.phone);
  if (!cDig) return {};
  const mInfo = phoneInfo(m);
  if (m.phone === cand.phone) return {};
  if (!digits(m.phone) || mInfo.status === 'invalid') return { phone: cand.phone }; // repair missing/invalid
  return {}; // a usable existing number is never overwritten
}
function planImportRow(cand, pool) {
  const cDig = digits(cand.phone);
  const bKey = normText(cand.building_name);
  const nKey = normText(cand.contact_name);
  const ambiguous = (matches, reason) => ({
    action: 'ambiguous', reason,
    info: {
      building_name: cand.building_name, contact_name: cand.contact_name,
      phone: cand.phone, reason,
      candidates: matches.map(c => ({ id: c.id, building_name: c.building_name, contact_name: c.contact_name, phone: c.phone }))
    }
  });
  if (cDig) {
    const pm = pool.filter(c => phonesMatch(c.phone, cand.phone));
    if (pm.length === 1) return buildImportUpdate(pm[0], cand, 'phone');
    if (pm.length > 1) return ambiguous(pm, 'multiple contacts share this phone number');
  }
  const sameBuilding = pool.filter(c => normText(c.building_name) === bKey);
  if (nKey) {
    const bm = sameBuilding.filter(c => normText(c.contact_name) === nKey);
    if (bm.length === 1) return buildImportUpdate(bm[0], cand, 'building+contact');
    if (bm.length > 1) return ambiguous(bm, 'multiple contacts share building and contact name');
  }
  const phoneless = sameBuilding.filter(c =>
    !hasUsablePhone(c) && (!nKey || !normText(c.contact_name) || normText(c.contact_name) === nKey));
  if (phoneless.length === 1) return buildImportUpdate(phoneless[0], cand, 'building (single phoneless match)');
  if (phoneless.length > 1) return ambiguous(phoneless, 'multiple phoneless contacts in this building');
  return { action: 'insert' };
}
function buildImportUpdate(m, cand, basis) {
  const patch = {};
  for (const k of ['building_type', 'area', 'contact_name', 'role']) {
    if (!m[k] && cand[k]) patch[k] = cand[k];
  }
  if (!m.notes && cand.notes) patch.notes = cand.notes;
  Object.assign(patch, importPhonePatch(m, cand));
  if (cand.priority && m.priority === 'Medium' && cand.priority !== 'Medium') patch.priority = cand.priority;
  const srcs = Array.isArray(m.sources) ? [...m.sources] : [];
  if (cand.source && !srcs.includes(cand.source)) { srcs.push(cand.source); patch.sources = srcs; }
  // merge import metadata into extra.import without touching extra.lead etc.
  const meta = cand.extra && cand.extra.import;
  const phoneConflict = digits(cand.phone) && phoneInfo(m).status === 'ok' && !phonesMatch(m.phone, cand.phone);
  if ((meta && Object.keys(meta).length) || phoneConflict) {
    const ex = { ...(m.extra || {}) };
    ex.import = { ...((m.extra && m.extra.import) || {}), ...(meta || {}) };
    if (phoneConflict) ex.import.alt_phone = cand.phone; // kept for review, existing number preserved
    if (JSON.stringify(ex) !== JSON.stringify(m.extra || {})) patch.extra = ex;
  }
  if (!Object.keys(patch).length) return { action: 'identical', match: m, basis };
  return { action: 'update', match: m, patch, basis };
}
async function reconcileImportRows(cands, skipped = []) {
  const res = { inserted: 0, updated: 0, identical: 0, ambiguous: [], invalid: [...skipped] };
  for (const cand of cands) {
    const plan = planImportRow(cand, contacts);
    if (plan.action === 'ambiguous') { res.ambiguous.push(plan.info); continue; }
    if (plan.action === 'identical') { res.identical++; continue; }
    if (plan.action === 'insert') {
      const { data, error } = await db.from('contacts').insert(cand).select();
      if (error) throw error;
      const row = (data && data[0]) || cand;
      contacts.push(row.id ? row : { ...cand, id: row.id || cand.id });
      res.inserted++;
      continue;
    }
    const patch = { ...plan.patch, id: plan.match.id };
    const { data, error } = await db.from('contacts').update(patch).eq('id', patch.id).select().single();
    if (error) throw error;
    const i = contacts.findIndex(c => c.id === patch.id);
    if (i >= 0) contacts[i] = data || { ...contacts[i], ...patch };
    res.updated++;
  }
  return res;
}
/* legacy entry point (referral contacts) — same reconcile path as imports */
async function upsertContactRows(rows) {
  const r = await reconcileImportRows(rows, []);
  return { inserted: r.inserted, merged: r.updated };
}
/* Sync contacts that originated from Field Leads.
   Dedupe order: extra.lead_id (exact) → phone → building+contact.
   Never-called contacts mirror lead fields; once last_call_at is set the
   contact is call-owned and only the raw lead snapshot in extra is refreshed. */
async function syncLeadContacts(cands) {
  const seen = new Set(), rows = [];
  for (const c of cands) {
    const k = c.extra && c.extra.lead_id ? 'L' + c.extra.lead_id
      : digits(c.phone) ? 'P' + digits(c.phone)
      : 'N' + normText(c.building_name) + '|' + normText(c.contact_name);
    if (seen.has(k)) continue;
    seen.add(k); rows.push(c);
  }
  let inserted = 0, updated = 0, failed = 0;
  for (const cand of rows) {
    let m = cand.extra && cand.extra.lead_id
      ? contacts.find(c => c.extra && c.extra.lead_id === cand.extra.lead_id) : null;
    if (!m) m = findContactMatch(cand, contacts);
    if (!m) {
      const { data, error } = await db.from('contacts').insert(cand).select().single();
      if (error) {
        if (error.code === '23505' && cand.extra && cand.extra.lead_id) {
          m = contacts.find(c => c.extra && c.extra.lead_id === cand.extra.lead_id) || null;
          if (!m) { failed++; continue; }
        } else { failed++; continue; }
      } else { contacts.push(data); inserted++; continue; }
    }
    const mu = m.extra && m.extra.lead_updated_at, lu = cand.extra.lead_updated_at;
    if (mu && lu && new Date(lu) < new Date(mu)) continue;              // stale lead snapshot
    if (mu === lu && m.extra && m.extra.lead_id) continue;             // already fully synced
    const callOwned = !!m.last_call_at;
    const patch = { id: m.id };
    const srcs = Array.isArray(m.sources) ? [...m.sources] : [];
    if (!srcs.includes('field_leads')) srcs.push('field_leads');
    patch.sources = srcs;
    const extra = { ...(m.extra || {}), lead_updated_at: lu, lead: cand.extra.lead };
    if (!extra.lead_id && cand.extra.lead_id) extra.lead_id = cand.extra.lead_id;
    patch.extra = extra;
    if (!callOwned) {
      for (const k of ['building_type', 'area', 'contact_name', 'role', 'phone']) {
        if (cand[k]) patch[k] = cand[k];
      }
      if (!(cand.priority === 'Medium' && m.priority && m.priority !== 'Medium')) patch.priority = cand.priority;
      patch.next_action = cand.next_action;
      patch.next_action_at = cand.next_action_at;
      if (cand.notes && !m.notes) patch.notes = cand.notes;
      if (['new', 'waiting_inbound'].includes(m.status)) patch.status = cand.status;
    }
    const { data, error } = await db.from('contacts').update(patch).eq('id', m.id).select().single();
    if (error) { failed++; continue; }
    const i = contacts.findIndex(c => c.id === m.id);
    if (i >= 0) contacts[i] = data; else contacts.push(data);
    updated++;
  }
  return { inserted, updated, failed };
}
async function fetchCloudLeads() {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('leads').select('data').order('id').range(from, from + 999);
    if (error) throw error;
    rows.push(...(data || []).map(r => r.data));
    if (!data || data.length < 1000) return rows;
  }
}
async function syncFieldLeads() {
  let leads = null;
  try { leads = await fetchCloudLeads(); }
  catch (e) { console.warn('cloud leads fetch failed, using local copy', e); }
  if (!Array.isArray(leads)) { try { leads = JSON.parse(localStorage.getItem(LEADS_KEY) || '[]'); } catch (e) { leads = []; } }
  if (!leads.length) return;
  const rows = leads.filter(x => x && x.building).map(leadToContact);
  try {
    const r = await syncLeadContacts(rows);
    if (r.inserted || r.updated) toast(`Field leads synced: ${r.inserted} new, ${r.updated} updated`);
  } catch (e) { console.warn('lead sync failed', e); }
}

/* ---------- retry engine ----------
   Rule: up to 3 unanswered attempts per calling day. Once a calling day
   has 3 unanswered attempts, the next round opens 3 calendar days later
   (attempt day counts as day 1 → eligible on day 3, e.g. Dec 30 → Jan 1).
   9 unanswered attempts in the current streak → field verification.
   The latest attempt is authoritative: any answered outcome ends the
   unanswered streak, so older no-answers can never re-admit a contact. */
function unansweredFor(c) {
  const mine = attempts.filter(a => a.contact_id === c.id)
    .sort((x, y) => new Date(x.attempted_at) - new Date(y.attempted_at));
  // current unanswered streak = unanswered attempts after the most recent
  // answered/other outcome (and after any manual retry reset)
  let cutoff = c.retry_reset_at ? new Date(c.retry_reset_at).getTime() : -Infinity;
  for (const a of mine) {
    if (!UNANSWERED.has(a.outcome)) cutoff = Math.max(cutoff, new Date(a.attempted_at).getTime());
  }
  return mine.filter(a => UNANSWERED.has(a.outcome) && new Date(a.attempted_at).getTime() > cutoff);
}
function retryInfo(c) {
  const list = unansweredFor(c), n = list.length;
  if (n >= 9) return { count: n, stage: 3, stageName: 'Field verification', nextDue: null, attemptsLeft: 0 };
  const latest = lastOutcome(c);
  let nextDue = null, inRound = 0;
  if (latest && UNANSWERED.has(latest.outcome)) {
    const day = addisDayStr(new Date(latest.attempted_at));
    inRound = list.filter(a => addisDayStr(new Date(a.attempted_at)) === day).length;
    // <3 unanswered today → still callable today; ==3 → next round in 3 days
    nextDue = inRound >= 3 ? new Date(addisDayPlus(day, 2) + 'T09:30:00+03:00') : new Date(latest.attempted_at);
  }
  return { count: n, stage: Math.floor(n / 3), stageName: inRound >= 3 ? 'Retry round' : 'Calling day', nextDue, attemptsLeft: 9 - n };
}
function lastOutcome(c) {
  const mine = attempts.filter(a => a.contact_id === c.id).sort((x, y) => new Date(y.attempted_at) - new Date(x.attempted_at));
  return mine[0] || null;
}
function isCallable(c) { return !EXCLUDE_STATUS.has(c.status) && c.next_action !== 'none' && c.next_action !== 'field_verify'; }
function isWaiting(c) { return c.next_action === 'wait' || c.status === 'waiting_inbound'; }
function queueEntry(c) {
  if (isWaiting(c)) return null; // waiting-for-inbound never enters the outbound queue
  if (c.status === 'field_verification') return { rank: 6, kind: 'verify' }; // field visit — no phone needed, manual add only
  if (!hasUsablePhone(c)) return null;  // outbound queue requires a callable number
  if (!actionDue(c)) return null;       // future-scheduled actions are not due today
  const eod = addisEOD();
  const cbDue = c.next_action === 'callback' && c.next_action_at && new Date(c.next_action_at).getTime() <= eod.getTime();
  const schedDue = c.next_action === 'call' && c.next_action_at && new Date(c.next_action_at).getTime() <= eod.getTime();
  const fuDue = c.next_action_at && !['callback', 'call'].includes(c.next_action) && new Date(c.next_action_at).getTime() <= eod.getTime();
  const ri = retryInfo(c);
  const retryDue = ri.count > 0 && ri.nextDue && addisDayStr(ri.nextDue) <= addisToday();
  const fresh = !attempts.some(a => a.contact_id === c.id);
  if (cbDue && isCallable(c)) return { rank: 0, kind: 'callback' };
  if (schedDue && isCallable(c)) return { rank: 1, kind: 'scheduled' };
  if (c.priority === 'High' && isCallable(c)) return { rank: 2, kind: 'high' };
  if (fuDue && isCallable(c)) return { rank: 3, kind: 'followup' };
  if (fresh && isCallable(c)) return { rank: 4, kind: 'new' };
  if (retryDue && isCallable(c)) return { rank: 5, kind: 'retry' };
  return null;
}
const KIND_LABEL = { callback: 'Scheduled callback', scheduled: 'Call scheduled today', high: 'High priority', followup: 'Follow-up due', new: 'New contact', retry: 'Unanswered retry', verify: 'Field verification', waiting: 'Waiting for inbound' };

/* ---------- rendering ---------- */
function renderAll() { refreshDailyQueue(); renderProgress(); renderQueue(); renderActivity(); renderVerify(); renderAllContacts(); renderScriptInfo(); }

function todayAttempts() {
  const t = addisToday();
  return attempts.filter(a => addisDayStr(new Date(a.attempted_at)) === t);
}
function renderActivity() {
  const t = addisToday();
  const rows = attempts
    .filter(a => addisDayStr(new Date(a.attempted_at)) === t)
    .sort((x, y) => new Date(y.attempted_at) - new Date(x.attempted_at));
  $('activityCount').textContent = `${rows.length} call${rows.length === 1 ? '' : 's'} today`;
  $('activityList').innerHTML = rows.length ? rows.map(a => {
    const c = contacts.find(x => x.id === a.contact_id);
    const na = a.next_action ? (a.next_action === 'callback' ? 'Callback' : a.next_action === 'call' ? 'Call again' : a.next_action === 'field_verify' ? 'Field verify' : a.next_action) : (c ? (c.next_action === 'callback' ? 'Callback' : c.next_action === 'call' ? 'Call' : c.next_action === 'wait' ? 'Wait for inbound' : c.next_action === 'field_verify' ? 'Field verify' : c.next_action === 'none' ? 'None' : '—') : '—');
    const fu = a.follow_up_at ? ` · follow-up ${esc(fmtDT(a.follow_up_at))}` : '';
    return `<div class="activity-item">
      <div class="activity-time">${esc(fmtDT(a.attempted_at))}</div>
      <div class="activity-main">
        <strong>${esc(a.building_name)}</strong>${a.contact_name ? ' · ' + esc(a.contact_name) : ''}
        <div class="queue-sub">${esc(outcomeLabel(a.outcome))}${a.meaningful_conversation ? ' · meaningful' : ''} · next: ${esc(na)}${fu}</div>
      </div>
      <button class="icon-btn" data-hist="${esc(a.contact_id || '')}">History</button>
    </div>`;
  }).join('') : '<div class="empty">No calls logged yet today.</div>';
}
function renderProgress() {
  const t = todayAttempts();
  const meaningful = t.filter(a => a.meaningful_conversation).length;
  $('progAttempts').textContent = t.length;
  $('progAttemptsSub').textContent = `Target ${targets.attempts} · max ${targets.max}`;
  $('progMeaningful').textContent = meaningful;
  $('progMeaningfulSub').textContent = `Target ${targets.meaningful}`;
  const answered = t.filter(a => !UNANSWERED.has(a.outcome) && !FLAG_OUTCOMES.has(a.outcome)).length;
  const dm = t.filter(a => a.decision_maker_reached).length;
  const meetingsToday = meetings.filter(m => m.created_at && addisDayStr(new Date(m.created_at)) === t).length;
  let bar = document.getElementById('todayMetrics');
  if (!bar) { bar = document.createElement('div'); bar.id = 'todayMetrics'; bar.className = 'today-metrics'; document.querySelector('.stats').insertAdjacentElement('afterend', bar); }
  bar.innerHTML = [
    ['Answered', answered], ['Decision-makers', dm], ['Meetings booked', meetingsToday],
    ['Unique contacts', new Set(t.map(a => a.contact_id).filter(Boolean)).size]
  ].map(([k, v]) => `<span class="metric-chip"><b>${v}</b> ${k}</span>`).join('');
}

function contactMatchesFilters(c, q) {
  const f = {
    src: $('fltSource').value, pri: $('fltPriority').value, bt: $('fltBuildingType').value,
    st: $('fltStatus').value, kind: $('fltQueue').value, search: $('fltSearch').value.trim().toLowerCase()
  };
  if (f.src && c.source !== f.src) return false;
  if (f.pri && c.priority !== f.pri) return false;
  if (f.bt && c.building_type !== f.bt) return false;
  if (f.st) { const lo = lastOutcome(c); if ((lo ? lo.outcome : 'none') !== f.st) return false; }
  if (q && ![c.building_name, c.contact_name, c.phone, c.area].some(v => (v || '').toLowerCase().includes(q))) return false;
  return true;
}
function kindMatches(c, kind) {
  if (isWaiting(c)) return kind === 'waiting';
  if (!kind) return true;
  const e = queueEntry(c);
  if (kind === 'high') return e && e.kind === 'high';
  if (kind === 'verify') return c.status === 'field_verification';
  return e && e.kind === kind;
}

function renderQueue() {
  const q = $('fltSearch').value.trim().toLowerCase();
  $('queueProgress').textContent = `${dailyQueue.ids.length} / ${dailyQueue.target}`;
  $('queueTotal').textContent = `${dailyQueue.ids.length}/${dailyQueue.target}`;
  const fkind = $('fltQueue').value;
  const rows = dailyQueue.ids
    .map(id => contacts.find(c => c.id === id))
    .filter(Boolean)
    .map(c => ({ c, e: queueEntry(c), o: selectionOrder(c) }))
    .filter(x => x.e && kindMatches(x.c, fkind) && contactMatchesFilters(x.c, q))
    .sort((x, y) => (x.o ?? 9) - (y.o ?? 9) ||
      (PRIORITY_RANK[x.c.priority] ?? 1) - (PRIORITY_RANK[y.c.priority] ?? 1) ||
      (new Date(x.c.next_action_at || 8640000000000000) - new Date(y.c.next_action_at || 8640000000000000)) ||
      (x.c.building_name || '').localeCompare(y.c.building_name || ''));
  $('queueList').innerHTML = rows.length ? rows.map(({ c, e }) => {
    const ri = retryInfo(c);
    const retryHtml = ri.count > 0 && e.kind !== 'verify'
      ? `<div class="queue-retry">Unanswered ${ri.count}/9 · ${esc(ri.stageName)}${ri.nextDue ? ' · next suggested ' + esc(fmtDT(ri.nextDue)) : ''}</div>` : '';
    const fuHtml = c.next_action_at ? `<div class="queue-retry">${c.next_action === 'callback' ? 'Callback' : 'Follow-up'} ${esc(fmtDT(c.next_action_at))}</div>` : '';
    return `<div class="queue-item rank-${e.rank}">
      <div class="queue-kind">${esc(KIND_LABEL[e.kind] || e.kind)}</div>
      <div class="queue-main">
        <div class="queue-title"><strong>${esc(c.building_name)}</strong>${c.contact_name ? ' · ' + esc(c.contact_name) : ''}${c.role ? ` <small>${esc(c.role)}</small>` : ''}</div>
        <div class="queue-sub">${esc([c.building_type, c.area].filter(Boolean).join(' · ') || '—')}</div>
        <div class="queue-sub">${c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : 'No phone'} · ${esc(sourceLabel(c.source))} · <span class="priority-pill ${String(c.priority || 'Medium').toLowerCase().replace(' ', '-').replace('-low', '-low')}">${esc(c.priority || 'Medium')}</span></div>
        ${retryHtml}${fuHtml}
      </div>
      <div class="queue-actions">
        ${e.kind === 'verify' ? `<button class="btn soft" data-return="${esc(c.id)}">Return to queue</button>` : `<button class="btn soft" data-log="${esc(c.id)}">Log call</button>`}
        <button class="btn" data-hist="${esc(c.id)}">History</button>
        <button class="btn" data-editct="${esc(c.id)}">Edit</button>
        <button class="btn" data-removeq="${esc(c.id)}">Remove</button>
      </div>
    </div>`;
  }).join('') : `<div class="empty">Today's queue is empty.${contacts.length ? ' Use "View all contacts" to add eligible contacts manually.' : ' Import contacts or sync field leads first.'}</div>`;
}
function renderVerify() {
  const n = contacts.filter(c => c.status === 'field_verification').length;
  $('verifyTotal').textContent = n;
}
function renderAllContacts() {
  $('contactCount').textContent = `${contacts.length} contact${contacts.length === 1 ? '' : 's'}`;
  const body = $('contactTableBody');
  const sorted = [...contacts].sort((a, b) => (a.building_name || '').localeCompare(b.building_name || ''));
  body.innerHTML = sorted.length ? sorted.map(c => {
    const lo = lastOutcome(c);
    const na = c.next_action_at ? fmtDT(c.next_action_at) : '';
    return `<tr>
      <td class="building-cell">${esc(c.building_name)}</td>
      <td>${esc(c.contact_name || '—')}${c.role ? `<small style="display:block;color:#81909d;margin-top:2px">${esc(c.role)}</small>` : ''}</td>
      <td>${(() => { const pi = phoneInfo(c); if (pi.status === 'ok') return `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>`; if (pi.status === 'invalid') return `${esc(c.phone)} <span class="phone-flag" title="Phone number looks unusable — ${pi.digits.length} digits">check number</span>`; return '<span class="phone-flag muted" title="No phone number — cannot enter the calling queue">no phone</span>'; })()}</td>
      <td>${esc(sourceLabel(c.source))}</td>
      <td><span class="priority-pill ${String(c.priority || 'Medium').toLowerCase().replace(/ /g, '-')}">${esc(c.priority || 'Medium')}</span></td>
      <td>${esc((c.status || 'new').replace(/_/g, ' '))}</td>
      <td>${lo ? esc(outcomeLabel(lo.outcome)) : '—'}</td>
      <td>${c.next_action === 'callback' ? 'Callback' : c.next_action === 'field_verify' ? 'Field verify' : c.next_action === 'wait' ? 'Wait for inbound' : c.next_action === 'call' ? 'Call' : '—'}${na ? `<small style="display:block;color:#81909d;margin-top:2px">${esc(na)}</small>` : ''}</td>
      <td><div class="table-actions">${dailyQueue.ids.includes(c.id) ? '<button class="icon-btn" disabled>In queue</button>' : queueEntry(c) !== null ? `<button class="icon-btn" data-addq="${esc(c.id)}">Add</button>` : ''}<button class="icon-btn" data-hist="${esc(c.id)}">History</button><button class="icon-btn" data-editct="${esc(c.id)}">Edit</button></div></td>
    </tr>`;
  }).join('') : '<tr><td colspan="9" class="table-empty">No contacts yet. Import a list or sync field leads.</td></tr>';
}

/* ---------- call logging ---------- */
const DETAIL_FIELDS = {
  receptionist: [['detReceptionistName', 'Receptionist name', 'text', 'receptionist_name'], ['detReceptionistInfo', 'Info about reaching the responsible person', 'textarea', 'receptionist_info']],
  manager_unavailable: [['detCallbackAt', 'Requested callback date & time', 'datetime', 'callback_at']],
  existing_system: [['detSystemName', 'System name', 'text', 'system_name'], ['detSystemDetails', 'System details', 'textarea', 'system_details']],
  not_interested: [['detNotInterestedReason', 'Reason', 'textarea', 'not_interested_reason']],
  referral: [['detRefName', 'Referral name', 'text', 'referral_name'], ['detRefPhone', 'Referral phone', 'tel', 'referral_phone'], ['detRefRole', 'Referral role', 'text', 'referral_role']],
  meeting_booked: [['detMeetingAt', 'Meeting date & time', 'datetime', 'meeting_at'], ['detMeetingLocation', 'Meeting location', 'text', 'meeting_location'], ['detMeetingNotes', 'Meeting notes', 'textarea', 'meeting_notes']],
  follow_up_requested: [['detCallbackAt', 'Requested callback date & time', 'datetime', 'callback_at']],
  wrong_number: [['detCorrectInfo', 'Correct number / details', 'textarea', 'correct_info']],
  wrong_building: [['detCorrectInfo', 'Correct building / details', 'textarea', 'correct_info']]
};
function renderOutcomeOptions() {
  $('callOutcome').innerHTML = '<option value="">Select outcome</option>' + OUTCOMES.map(o => `<option value="${o[0]}">${esc(o[1])}</option>`).join('');
}
function renderOutcomeDetails() {
  const o = $('callOutcome').value, fields = DETAIL_FIELDS[o] || [];
  $('outcomeDetails').innerHTML = fields.length ? `<div class="form-grid" style="margin-top:4px">${fields.map(([id, label, kind]) =>
    `<div class="field"><label for="${id}">${esc(label)}</label>${kind === 'textarea' ? `<textarea id="${id}" rows="2"></textarea>` : `<input id="${id}" ${kind === 'datetime' ? 'type="datetime-local"' : kind === 'tel' ? 'type="tel" inputmode="tel"' : ''}>`}</div>`).join('')}</div>` : '';
  $('callNextActionAt').closest('.field').style.display = (o === 'follow_up_requested' || o === 'manager_unavailable') ? 'none' : '';
}
function fillContactSelect(selId, selectedId) {
  $(selId).innerHTML = contacts.map(c =>
    `<option value="${esc(c.id)}" ${c.id === selectedId ? 'selected' : ''}>${esc(c.building_name)}${c.contact_name ? ' — ' + esc(c.contact_name) : ''}${c.phone ? ' · ' + esc(c.phone) : ''}</option>`).join('');
}
let callFormDirty = false;
function openCallModal(contactId) {
  $('callForm').reset();
  callFormDirty = false;
  $('callContactId').value = contactId || '';
  fillContactSelect('callContact', contactId || (contacts[0] && contacts[0].id));
  $('callWhen').value = toLocalInput();
  const c = contacts.find(x => x.id === (contactId || $('callContact').value));
  $('callPriority').value = c ? (PRIORITIES.includes(c.priority) ? c.priority : 'Medium') : 'Medium';
  $('callNextAction').value = 'call';
  $('answeredByOtherWrap').style.display = 'none';
  renderOutcomeDetails();
  $('callModalTitle').textContent = c ? `Log call — ${c.building_name}` : 'Log call';
  $('callPanelSub').textContent = c ? [c.contact_name, c.phone].filter(Boolean).join(' · ') : '';
  resetPanelScript();
  $('callPanelWrap').classList.remove('hidden');
  setTimeout(() => $('callOutcome').focus(), 50);
}
function forceCloseCallPanel() {
  callFormDirty = false;
  $('callPanelWrap').classList.add('hidden');
  $('callPanel').classList.remove('expanded');
  resetPanelScript();
  $('panelScriptFrame').src = 'about:blank';
}
function closeCallModal() {
  if (callFormDirty && !confirm('Discard unsaved call details?')) return;
  forceCloseCallPanel();
}

async function saveCall(e) {
  e.preventDefault();
  const contactId = $('callContact').value || $('callContactId').value;
  const contact = contacts.find(c => c.id === contactId);
  const outcome = $('callOutcome').value;
  if (!contact || !outcome) { toast('Choose a contact and an outcome.'); return; }
  const cleanDetails = {};
  (DETAIL_FIELDS[outcome] || []).forEach(([id, , , key]) => { const v = $(id) ? $(id).value.trim() : ''; if (v) cleanDetails[key] = v; });
  if (cleanDetails.callback_at) cleanDetails.callback_at = fromLocalInput(cleanDetails.callback_at);
  if (cleanDetails.meeting_at) cleanDetails.meeting_at = fromLocalInput(cleanDetails.meeting_at);

  const answeredRaw = $('callAnsweredBy').value;
  const answeredBy = answeredRaw === 'Other' ? ($('callAnsweredByOther').value.trim() || 'Other') : answeredRaw;
  const prior = attempts.filter(a => a.contact_id === contact.id).length;
  const meaningful = $('callMeaningful').checked;
  const row = {
    contact_id: contact.id,
    building_name: contact.building_name,
    contact_name: contact.contact_name,
    phone: contact.phone,
    attempted_at: fromLocalInput($('callWhen').value) || new Date().toISOString(),
    attempt_number: prior + 1,
    answered_by: answeredBy || null,
    outcome,
    meaningful_conversation: meaningful,
    decision_maker_reached: $('callDecisionMaker').checked,
    receptionist_reached: outcome === 'receptionist',
    priority: $('callPriority').value,
    next_action: $('callNextAction').value || null,
    follow_up_at: null,
    notes: $('callNotes').value.trim() || null,
    details: cleanDetails
  };
  if (cleanDetails.callback_at) { row.follow_up_at = cleanDetails.callback_at; }
  if (cleanDetails.meeting_at) { row.follow_up_at = cleanDetails.meeting_at; }

  const { data, error } = await db.from('call_attempts').insert(row).select().single();
  if (error) { toast('Could not save the call: ' + error.message); return; }
  attempts.push(data);

  // referral → create linked contact on same building
  if (outcome === 'referral' && (cleanDetails.referral_name || cleanDetails.referral_phone)) {
    try {
      await upsertContactRows([{
        building_name: contact.building_name, building_type: contact.building_type, area: contact.area,
        contact_name: cleanDetails.referral_name || null, role: cleanDetails.referral_role || null,
        phone: cleanDetails.referral_phone || null, priority: 'Medium', status: 'new',
        next_action: 'call', source: 'referral',
        notes: `Referred during call on ${fmtD(data.attempted_at)}`
      }]);
    } catch (e2) { console.warn('referral contact failed', e2); }
  }
  // meeting booked → linked meeting record
  if (outcome === 'meeting_booked') {
    try {
      const { data: mt } = await db.from('meetings').insert({
        contact_id: contact.id, call_attempt_id: data.id, building_name: contact.building_name,
        title: `Meeting — ${contact.building_name}`, scheduled_at: cleanDetails.meeting_at || null,
        location: cleanDetails.meeting_location || null,
        notes: [cleanDetails.meeting_notes, $('callNotes').value.trim()].filter(Boolean).join(' · ') || null
      }).select().single();
      if (mt) meetings.push(mt);
    } catch (e2) { toast('Call saved, but the meeting record failed: ' + e2.message); }
  }

  // contact status / next action
  const unansweredCount = UNANSWERED.has(outcome) ? retryInfo(contact).count : 0;
  const patch = {
    last_call_at: data.attempted_at, last_outcome: outcome, priority: $('callPriority').value,
    next_action: $('callNextAction').value || 'call',
    next_action_at: $('callNextActionAt').value ? fromLocalInput($('callNextActionAt').value) : null
  };
  if (cleanDetails.callback_at) { patch.next_action = 'callback'; patch.next_action_at = cleanDetails.callback_at; }
  if (outcome === 'follow_up_requested' && !cleanDetails.callback_at && !patch.next_action_at) { patch.next_action = 'callback'; patch.next_action_at = new Date(Date.now() + 86400000).toISOString(); }
  if (outcome === 'meeting_booked') { patch.status = 'meeting_booked'; patch.next_action = 'none'; patch.next_action_at = null; }
  if (outcome === 'not_interested') { patch.status = 'not_interested'; patch.next_action = 'none'; patch.next_action_at = null; }
  if (FLAG_OUTCOMES.has(outcome)) { patch.status = 'field_verification'; patch.next_action = 'field_verify'; patch.next_action_at = null; }
  if (UNANSWERED.has(outcome)) {
    if (unansweredCount >= 9) { patch.status = 'field_verification'; patch.next_action = 'field_verify'; patch.next_action_at = null; }
    else { patch.next_action = 'call'; patch.next_action_at = null; } // retry due is computed from attempts
  }
  try {
    const { data: upd } = await db.from('contacts').update(patch).eq('id', contact.id).select().single();
    if (upd) { const i = contacts.findIndex(c => c.id === contact.id); if (i >= 0) contacts[i] = upd; }
  } catch (e3) { console.warn('contact update failed', e3); }
  if (unansweredCount >= 9) toast('9 unanswered attempts reached — this building now needs field verification.');
  forceCloseCallPanel();
  renderAll();
  toast('Call logged');
}

/* ---------- contact CRUD ---------- */
function openContactModal(id) {
  $('contactForm').reset();
  const c = id ? contacts.find(x => x.id === id) : null;
  $('contactModalTitle').textContent = c ? 'Edit contact' : 'Add contact';
  $('ctId').value = c ? c.id : '';
  if (c) {
    $('ctBuilding').value = c.building_name || ''; $('ctArea').value = c.area || '';
    $('ctBuildingType').value = c.building_type || ''; $('ctName').value = c.contact_name || '';
    $('ctRole').value = c.role || ''; $('ctPhone').value = c.phone || '';
    $('ctSource').value = c.source || 'manual'; $('ctPriority').value = PRIORITIES.includes(c.priority) ? c.priority : 'Medium';
    $('ctStatus').value = c.status || 'new'; $('ctNextAction').value = c.next_action || 'call';
    $('ctNextActionAt').value = c.next_action_at ? toLocalInput(new Date(c.next_action_at)) : '';
    $('ctNotes').value = c.notes || '';
  } else { $('ctPriority').value = 'Medium'; $('ctStatus').value = 'new'; $('ctNextAction').value = 'call'; }
  $('contactModal').classList.remove('hidden');
}
function closeContactModal() { $('contactModal').classList.add('hidden'); }
async function saveContact(e) {
  e.preventDefault();
  const id = $('ctId').value;
  const row = {
    building_name: $('ctBuilding').value.trim(), area: $('ctArea').value.trim() || null,
    building_type: $('ctBuildingType').value || null, contact_name: $('ctName').value.trim() || null,
    role: $('ctRole').value || null, phone: $('ctPhone').value.trim() || null,
    source: $('ctSource').value, priority: $('ctPriority').value, status: $('ctStatus').value,
    next_action: $('ctNextAction').value, next_action_at: fromLocalInput($('ctNextActionAt').value),
    notes: $('ctNotes').value.trim() || null
  };
  if (!row.building_name) { $('ctBuilding').focus(); return; }
  const q = id ? db.from('contacts').update(row).eq('id', id).select().single()
               : db.from('contacts').insert({ ...row, sources: [row.source] }).select().single();
  const { data, error } = await q;
  if (error) { toast('Could not save contact: ' + error.message); return; }
  if (id) { const i = contacts.findIndex(c => c.id === id); if (i >= 0) contacts[i] = data; }
  else contacts.unshift(data);
  closeContactModal(); renderAll(); toast(id ? 'Contact updated' : 'Contact added');
}

/* ---------- field verification return ---------- */
async function returnToQueue(id) {
  const c = contacts.find(x => x.id === id); if (!c) return;
  const { data, error } = await db.from('contacts').update({
    status: 'new', next_action: 'call', next_action_at: new Date().toISOString(), retry_reset_at: new Date().toISOString()
  }).eq('id', id).select().single();
  if (error) { toast('Could not update: ' + error.message); return; }
  const i = contacts.findIndex(x => x.id === id); if (i >= 0) contacts[i] = data;
  renderAll(); toast('Back in the calling queue — retry cycle restarted');
}

/* ---------- history ---------- */
function openHistory(id) {
  const c = contacts.find(x => x.id === id); if (!c) return;
  $('historyModalTitle').textContent = `Call history — ${c.building_name}`;
  const list = attempts.filter(a => a.contact_id === id).sort((x, y) => new Date(y.attempted_at) - new Date(x.attempted_at));
  $('historyList').innerHTML = list.length ? list.map(a => `<div class="history-item">
    <div class="history-head"><strong>#${a.attempt_number} · ${esc(outcomeLabel(a.outcome))}</strong><span>${esc(fmtDT(a.attempted_at))}</span></div>
    <div class="queue-sub">${a.answered_by ? 'Answered by ' + esc(a.answered_by) + ' · ' : ''}${a.meaningful_conversation ? 'Meaningful · ' : ''}${a.decision_maker_reached ? 'Decision-maker · ' : ''}Priority: ${esc(a.priority || '—')}</div>
    ${a.notes ? `<div class="history-notes">${esc(a.notes)}</div>` : ''}
    ${a.follow_up_at ? `<div class="queue-sub">Follow-up: ${esc(fmtDT(a.follow_up_at))}</div>` : ''}
  </div>`).join('') : '<div class="empty">No calls logged yet for this contact.</div>';
  $('historyModal').classList.remove('hidden');
}

/* ---------- import ---------- */
const HEADER_ALIASES = {
  phone: ['phone', 'phone number', 'phonenumber', 'tel', 'telephone', 'mobile', 'contact phone', 'number'],
  building_name: ['building', 'building name', 'building_name', 'company', 'property', 'buildingname', 'building name '],
  contact_name: ['contact', 'contact person', 'contact name', 'contact_name', 'contact_person', 'contactname', 'person', 'name'],
  role: ['role', 'position', 'title', 'designation'],
  area: ['area', 'location', 'city', 'address', 'woreda', 'subcity'],
  building_type: ['type', 'building type', 'building_type', 'category'],
  priority: ['priority', 'pri'],
  notes: ['notes', 'note', 'comments', 'comment', 'remarks'],
  // extra spreadsheet columns — preserved as metadata, never mapped to call history
  contact_status: ['contact status', 'contact_status', 'status', 'contact state'],
  date_called: ['date called', 'date_called', 'last called', 'called date', 'date of call', 'called on'],
  called_by: ['called by', 'called_by', 'caller', 'calledby'],
  data_code: ['data code', 'data_code', 'code', 'reference', 'ref']
};
/* Header cells and aliases are both run through norm(), so 'Phone Number',
   'phone_number' and 'PhoneNumber' all resolve to the same field. */
const HEADER_LOOKUP = {};
for (const [k, list] of Object.entries(HEADER_ALIASES)) {
  for (const a of list) { const n = normHeader(a); if (HEADER_LOOKUP[n] === undefined) HEADER_LOOKUP[n] = k; }
}
function normHeader(h) { return String(h || '').toLowerCase().trim().replace(/[\s\-]+/g, '_'); }
function parseDelimited(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',' || ch === '\t' || ch === ';') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.some(v => String(v).trim() !== '')) rows.push(row);
      row = [];
    } else cur += ch;
  }
  row.push(cur);
  if (row.some(v => String(v).trim() !== '')) rows.push(row);
  return rows;
}
const IMPORT_META_KEYS = ['contact_status', 'date_called', 'called_by', 'data_code'];
function rowsToContacts(rows) {
  const skipped = [];
  if (!rows.length) return { rows: [], skipped };
  const header = rows[0].map(normHeader);
  const isHeader = header.some(h => HEADER_LOOKUP[h] !== undefined);
  const mapIdx = {};
  if (isHeader) {
    header.forEach((h, i) => { const k = HEADER_LOOKUP[h]; if (k !== undefined && mapIdx[k] === undefined) mapIdx[k] = i; });
  }
  const dataRows = isHeader ? rows.slice(1) : rows;
  const pos = ['phone', 'building_name', 'contact_name', 'role', 'area', 'building_type', 'priority', 'notes'];
  const out = [];
  dataRows.forEach((r, idx) => {
    if (r.every(v => String(v == null ? '' : v).trim() === '')) return; // blank row — not counted
    const rowNo = idx + (isHeader ? 2 : 1);
    const get = k => {
      if (isHeader) { const i = mapIdx[k]; return i === undefined ? '' : (r[i] || ''); }
      return r[pos.indexOf(k)] || '';
    };
    const building = String(get('building_name')).trim();
    if (!building) { skipped.push({ row: rowNo, reason: 'missing building name', preview: r.slice(0, 4).map(v => String(v == null ? '' : v).trim()).filter(Boolean).join(' | ') }); return; }
    const pri = String(get('priority')).toLowerCase();
    const import_meta = {};
    for (const k of IMPORT_META_KEYS) { const v = String(get(k)).trim(); if (v) import_meta[k] = v; }
    out.push({
      phone: String(get('phone')).trim() || null,
      building_name: building,
      contact_name: String(get('contact_name')).trim() || null,
      role: String(get('role')).trim() || null,
      area: String(get('area')).trim() || null,
      building_type: String(get('building_type')).trim() || null,
      priority: pri.startsWith('high') ? 'High' : pri.startsWith('low') ? 'Low' : pri.includes('medium') && pri.includes('low') ? 'Medium-low' : 'Medium',
      notes: String(get('notes')).trim() || null,
      import_meta
    });
  });
  return { rows: out, skipped };
}
async function doImport() {
  const source = $('impSource').value;
  $('impResult').textContent = '';
  let rows = [], label = '';
  const file = $('impFile').files[0];
  try {
    if (file) {
      label = 'file ' + file.name;
      if (/\.xlsx?$/.test(file.name) || file.type.includes('spreadsheet') || file.type.includes('excel')) {
        if (!window.XLSX) throw new Error('Excel reader failed to load.');
        const wb = XLSX.read(await file.arrayBuffer());
        const ws = wb.Sheets[wb.SheetNames[0]];
        rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      } else rows = parseDelimited(await file.text());
    } else if ($('impPaste').value.trim()) {
      label = 'pasted data';
      rows = parseDelimited($('impPaste').value);
    } else if ($('impSheetUrl').value.trim()) {
      label = 'Google Sheet';
      const res = await fetch($('impSheetUrl').value.trim());
      if (!res.ok) throw new Error('Sheet fetch failed (' + res.status + ')');
      rows = parseDelimited(await res.text());
    } else { $('impResult').textContent = 'Choose a file, paste rows, or enter a published Google Sheets CSV link.'; return; }
    const parsed = rowsToContacts(rows);
    const cands = parsed.rows.map(c => {
      const { import_meta, ...rest } = c;
      return {
        ...rest, source, status: 'new', next_action: 'call', sources: [source],
        extra: import_meta && Object.keys(import_meta).length
          ? { import: { ...import_meta, imported_at: new Date().toISOString() } }
          : {}
      };
    });
    if (!cands.length && !parsed.skipped.length) { $('impResult').textContent = 'No valid rows found — each row needs at least a building name.'; return; }
    const r = await reconcileImportRows(cands, parsed.skipped);
    let msg = `Done (${label}): ${r.inserted} new, ${r.updated} updated, ${r.identical} already identical, ${r.invalid.length} skipped, ${r.ambiguous.length} need review.`;
    if (r.ambiguous.length) {
      msg += ' Review: ' + r.ambiguous.slice(0, 4).map(a =>
        `${a.building_name}${a.contact_name ? ' / ' + a.contact_name : ''}${a.phone ? ' · ' + a.phone : ''} (${a.reason}; matches: ${a.candidates.map(c => c.building_name + (c.contact_name ? ' / ' + c.contact_name : '')).join('; ')})`
      ).join(' | ') + (r.ambiguous.length > 4 ? ` +${r.ambiguous.length - 4} more` : '');
    }
    if (r.invalid.length) {
      msg += ' Skipped: ' + r.invalid.slice(0, 4).map(s => `row ${s.row} (${s.reason})`).join(', ') + (r.invalid.length > 4 ? '…' : '');
    }
    $('impResult').textContent = msg;
    await loadAll();
  } catch (err) {
    $('impResult').textContent = 'Import failed: ' + err.message + (label === 'Google Sheet' ? ' — the sheet must be published to the web (File → Share → Publish to web → CSV).' : '');
  }
}

/* ---------- script library (multi-script, stored in crm-files bucket) ----------
   app_settings 'call_scripts' → [{id,name,path,uploadedAt}].
   Legacy single-script 'call_script' meta is migrated into the list on load. */
const SCRIPT_SETTING = 'call_scripts';
let scripts = [], selectedScriptId = null;
function selectedScript() { return scripts.find(s => s.id === selectedScriptId) || scripts[scripts.length - 1] || null; }
async function saveScripts() {
  try { await db.from('app_settings').upsert({ key: SCRIPT_SETTING, value: scripts }, { onConflict: 'key' }); } catch (e) { }
}
async function loadScripts() {
  try {
    const { data } = await db.from('app_settings').select('value').eq('key', SCRIPT_SETTING).maybeSingle();
    if (data && Array.isArray(data.value) && data.value.length) scripts = data.value;
  } catch (e) { scripts = []; }
  if (!scripts.length) {
    try {
      const { data: old } = await db.from('app_settings').select('value').eq('key', SETTING_SCRIPT).maybeSingle();
      if (old && old.value && (old.value.fileName || old.value.path)) {
        scripts = [{ id: 'legacy', name: old.value.fileName || 'call-script.pdf', path: old.value.path || SCRIPT_PATH, uploadedAt: old.value.uploadedAt || null }];
        await saveScripts();
      }
    } catch (e) { }
  }
  if (!scripts.some(s => s.id === selectedScriptId)) selectedScriptId = scripts.length ? scripts[scripts.length - 1].id : null;
  renderScriptInfo();
}
function renderScriptInfo() {
  const sel = $('scriptSelect');
  sel.innerHTML = scripts.length
    ? scripts.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')
    : '<option value="">No scripts uploaded</option>';
  const s = selectedScript();
  if (s) sel.value = s.id;
  $('scriptInfo').innerHTML = s
    ? `Selected: <strong>${esc(s.name)}</strong>${s.uploadedAt ? ' · uploaded ' + esc(fmtD(s.uploadedAt)) : ''} · ${scripts.length} script${scripts.length === 1 ? '' : 's'} saved`
    : 'No call script uploaded yet. Upload a PDF to share it with the team.';
  ['btnScriptPreview', 'btnScriptDownload', 'btnScriptReplace', 'btnScriptRemove'].forEach(id => { $(id).disabled = !s; });
}
async function scriptSignedUrl(s) {
  const target = s || selectedScript();
  if (!target) return null;
  const { data, error } = await db.storage.from(BUCKET).createSignedUrl(target.path, 3600);
  if (error || !data) { toast('Could not open the script: ' + (error ? error.message : 'not found')); return null; }
  return data.signedUrl;
}
async function previewScript() {
  const url = await scriptSignedUrl(); if (!url) return;
  $('scriptPreview').src = url;
  $('scriptPreview').classList.remove('hidden');
}
async function downloadScript() {
  const s = selectedScript(); if (!s) return;
  const url = await scriptSignedUrl(s); if (!url) return;
  try {
    const res = await fetch(url); const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = s.name || 'call-script.pdf';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (e) { window.open(url, '_blank'); }
}
async function saveScriptFile(file, existing) {
  if (!file) return;
  if (!/pdf/i.test(file.type) && !/\.pdf$/i.test(file.name)) { toast('Please choose a PDF file.'); return; }
  const s = existing || { id: 's' + Date.now().toString(36) + Math.floor(Math.random() * 999), name: file.name, uploadedAt: null };
  const path = s.path || `call-script/${s.id}.pdf`;
  toast('Uploading script…');
  const { error } = await db.storage.from(BUCKET).upload(path, file, { upsert: true, contentType: 'application/pdf' });
  if (error) { toast('Upload failed: ' + error.message); return; }
  s.path = path; s.name = file.name; s.uploadedAt = new Date().toISOString();
  if (!existing) scripts.push(s);
  selectedScriptId = s.id;
  await saveScripts(); renderScriptInfo(); toast(existing ? 'Script replaced' : 'Script uploaded');
}
async function removeScript() {
  const s = selectedScript(); if (!s) return;
  if (!confirm(`Remove "${s.name}"? This cannot be undone.`)) return;
  try { await db.storage.from(BUCKET).remove([s.path]); } catch (e) { }
  scripts = scripts.filter(x => x.id !== s.id);
  if (selectedScriptId === s.id) selectedScriptId = scripts.length ? scripts[scripts.length - 1].id : null;
  $('scriptPreview').classList.add('hidden'); $('scriptPreview').src = 'about:blank';
  await saveScripts(); renderScriptInfo(); toast('Script removed');
}
/* Script inside the call workspace panel */
function resetPanelScript() {
  $('panelScriptWrap').classList.add('hidden');
  $('btnPanelScript').textContent = 'Open script';
}
async function togglePanelScript() {
  const wrap = $('panelScriptWrap');
  if (!wrap.classList.contains('hidden')) { resetPanelScript(); return; }
  const s = selectedScript();
  if (!s) { toast('No call script uploaded yet — add one in the Call scripts section.'); return; }
  const url = await scriptSignedUrl(s); if (!url) return;
  $('panelScriptFrame').src = url;
  wrap.classList.remove('hidden');
  $('btnPanelScript').textContent = 'Close script';
}

/* ---------- reports ---------- */
function reportMetrics(rows, rangeMeetings) {
  const answered = rows.filter(a => !UNANSWERED.has(a.outcome) && !FLAG_OUTCOMES.has(a.outcome));
  return {
    attempts: rows.length,
    unique: new Set(rows.map(a => a.contact_id).filter(Boolean)).size,
    answered: answered.length,
    meaningful: rows.filter(a => a.meaningful_conversation).length,
    decisionMakers: rows.filter(a => a.decision_maker_reached).length,
    receptionists: rows.filter(a => a.receptionist_reached || a.outcome === 'receptionist').length,
    noAnswers: rows.filter(a => a.outcome === 'no_answer').length,
    busy: rows.filter(a => a.outcome === 'busy').length,
    wrongNumbers: rows.filter(a => FLAG_OUTCOMES.has(a.outcome)).length,
    existingSystems: rows.filter(a => a.outcome === 'existing_system').length,
    interested: rows.filter(a => a.outcome === 'interested').length,
    followUps: rows.filter(a => a.next_action === 'callback' || a.outcome === 'follow_up_requested' || a.outcome === 'manager_unavailable').length,
    meetings: rangeMeetings.length
  };
}
function metricRows(m) {
  return [
    ['Total call attempts', m.attempts], ['Unique contacts attempted', m.unique], ['Calls answered', m.answered],
    ['Meaningful conversations', m.meaningful], ['Decision-makers reached', m.decisionMakers],
    ['Receptionists reached', m.receptionists], ['No answers', m.noAnswers], ['Busy / switched off', m.busy],
    ['Wrong numbers / buildings', m.wrongNumbers], ['Existing systems', m.existingSystems],
    ['Interested prospects', m.interested], ['Follow-ups scheduled', m.followUps], ['Meetings booked', m.meetings]
  ];
}
async function generateReport() {
  const from = $('repFrom').value, to = $('repTo').value;
  if (!from || !to) { toast('Pick both dates.'); return; }
  const { start } = addisDayRange(from), end = addisDayRange(to).end;
  const { data: rows, error } = await db.from('call_attempts').select('*').gte('attempted_at', start).lte('attempted_at', end).order('attempted_at');
  if (error) { toast('Report failed: ' + error.message); return; }
  const { data: mts } = await db.from('meetings').select('*').gte('created_at', start).lte('created_at', end);
  const m = reportMetrics(rows || [], mts || []);
  lastReport = { from, to, rows: rows || [], meetings: mts || [], metrics: m };
  const notesRows = (rows || []).filter(a => a.notes || a.next_action || a.follow_up_at);
  const latestByContact = {};
  (rows || []).forEach(a => {
    if (!a.contact_id) return;
    const cur = latestByContact[a.contact_id];
    if (!cur || new Date(a.attempted_at) > new Date(cur.attempted_at)) latestByContact[a.contact_id] = a;
  });
  const latestRows = Object.values(latestByContact).sort((x, y) => new Date(y.attempted_at) - new Date(x.attempted_at));
  $('reportOutput').innerHTML = `<div>
    <div style="display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap"><div><b style="font-size:15px">Call Report</b><div style="color:#718091;font-size:11px">${esc(from)} → ${esc(to)} · Betsy's CRM</div></div><span class="chip">${m.attempts} attempts</span></div>
    <div class="dash-panel"><h3>Totals</h3><div class="table-wrap"><table class="summary-table"><thead><tr><th>Metric</th><th class="num">Count</th></tr></thead><tbody>${metricRows(m).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${v}</td></tr>`).join('')}</tbody></table></div></div>
    ${latestRows.length ? `<div class="report-block"><h3>Latest result per contact</h3><div class="table-wrap"><table class="report-table"><thead><tr><th>Building</th><th>Contact</th><th>Latest outcome</th><th>Latest attempt</th><th class="num">Attempts</th></tr></thead><tbody>${latestRows.map(a => { const n = rows.filter(x => x.contact_id === a.contact_id).length; return `<tr><td>${esc(a.building_name)}</td><td>${esc(a.contact_name || '—')}</td><td>${esc(outcomeLabel(a.outcome))}</td><td>${esc(fmtDT(a.attempted_at))}</td><td class="num">${n}</td></tr>`; }).join('')}</tbody></table></div></div>` : ''}
    ${notesRows.length ? `<div class="report-block"><h3>Notes &amp; next steps</h3><div class="table-wrap"><table class="report-table"><thead><tr><th>Date</th><th>Building</th><th>Contact</th><th>Outcome</th><th>Notes</th><th>Next step</th></tr></thead><tbody>${notesRows.map(a => `<tr><td>${esc(fmtD(a.attempted_at))}</td><td>${esc(a.building_name)}</td><td>${esc(a.contact_name || '—')}</td><td>${esc(outcomeLabel(a.outcome))}</td><td>${esc(a.notes || '—')}</td><td>${esc(a.follow_up_at ? 'Follow-up ' + fmtDT(a.follow_up_at) : (a.next_action || '—'))}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
    <div class="report-note">A meaningful conversation is a two-way discussion with someone relevant to the building's operations or decision-making; unanswered calls and wrong numbers are never counted.</div>
  </div>`;
  $('btnRepPrint').disabled = $('btnRepTelegram').disabled = $('btnRepCopy').disabled = false;
}
function reportText() {
  if (!lastReport) return '';
  const { from, to, metrics: m } = lastReport;
  return [`CALL REPORT — Betsy's CRM`, `Period: ${from} to ${to}`, '', ...metricRows(m).map(([k, v]) => `${k}: ${v}`)].join('\n');
}
function printReport() {
  if (!lastReport) return;
  const w = window.open('', '_blank');
  if (!w) { toast('Popup blocked — allow popups to print the report.'); return; }
  const { from, to, metrics: m, rows } = lastReport;
  w.document.write(`<!DOCTYPE html><html><head><title>Call Report ${from} to ${to}</title><style>
    body{font:14px/1.5 system-ui,sans-serif;color:#202b38;max-width:800px;margin:24px auto;padding:0 16px}
    h1{font-size:20px}table{border-collapse:collapse;width:100%;margin:12px 0}th,td{border:1px solid #ddd;padding:6px 8px;text-align:left;font-size:12px}th{background:#f3f6f3}.num{text-align:right}.note{color:#718091;font-size:11px;margin-top:16px}</style></head><body>
    <h1>Call Report — Betsy's CRM</h1><p>${from} → ${to} · generated ${new Date().toLocaleString()}</p>
    <table><tr><th>Metric</th><th style="text-align:right">Count</th></tr>${metricRows(m).map(([k, v]) => `<tr><td>${esc(k)}</td><td style="text-align:right">${v}</td></tr>`).join('')}</table>
    <h2 style="font-size:15px">Attempts</h2><table><tr><th>Date</th><th>Building</th><th>Contact</th><th>Outcome</th><th>Meaningful</th><th>Notes</th></tr>
    ${rows.map(a => `<tr><td>${esc(fmtD(a.attempted_at))}</td><td>${esc(a.building_name)}</td><td>${esc(a.contact_name || '—')}</td><td>${esc(outcomeLabel(a.outcome))}</td><td>${a.meaningful_conversation ? 'Yes' : ''}</td><td>${esc(a.notes || '')}</td></tr>`).join('')}</table>
    <p class="note">Meaningful conversation = two-way discussion with someone relevant to building operations or decision-making. Unanswered calls and wrong numbers are excluded.</p>
    <script>window.onload=()=>{window.print()}<\/script></body></html>`);
  w.document.close();
}
function shareTelegram() {
  if (!lastReport) return;
  const text = reportText();
  window.open(`https://t.me/share/url?url=${encodeURIComponent(location.href)}&text=${encodeURIComponent(text.slice(0, 3500))}`, '_blank');
}
async function copyReport() {
  try { await navigator.clipboard.writeText(reportText()); toast('Report summary copied'); }
  catch (e) { toast('Copy failed'); }
}

/* ---------- wiring ---------- */
function buildStatusFilter() {
  const sel = $('fltStatus');
  const current = sel.value;
  sel.innerHTML = '<option value="">All call statuses</option><option value="none">No calls yet</option>' +
    OUTCOMES.map(o => `<option value="${o[0]}">${esc(o[1])}</option>`).join('');
  sel.value = current;
}
['fltSearch', 'fltQueue', 'fltSource', 'fltPriority', 'fltBuildingType', 'fltStatus']
  .forEach(id => $(id).addEventListener(id === 'fltSearch' ? 'input' : 'change', renderQueue));

$('btnLogCall').onclick = () => openCallModal();
$('btnAddContact') && ($('btnAddContact').onclick = () => openContactModal());
$('closeCallModal').onclick = $('cancelCallForm').onclick = closeCallModal;
$('closeContactModal').onclick = $('cancelContactForm').onclick = closeContactModal;
$('closeImportModal').onclick = $('cancelImport').onclick = () => $('importModal').classList.add('hidden');
$('closeHistoryModal').onclick = () => $('historyModal').classList.add('hidden');
$('closeTargetsModal').onclick = $('cancelTargets').onclick = () => $('targetsModal').classList.add('hidden');
$('btnPanelScript').onclick = togglePanelScript;
$('btnPanelScriptClose').onclick = resetPanelScript;
$('btnPanelExpand').onclick = () => $('callPanel').classList.toggle('expanded');
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || $('callPanelWrap').classList.contains('hidden')) return;
  if (!$('panelScriptWrap').classList.contains('hidden')) { resetPanelScript(); return; }
  closeCallModal();
});
$('callForm').addEventListener('input', () => { callFormDirty = true; });
$('callOutcome').addEventListener('change', renderOutcomeDetails);
$('callAnsweredBy').addEventListener('change', () => { $('answeredByOtherWrap').style.display = $('callAnsweredBy').value === 'Other' ? '' : 'none'; });
$('callContact').addEventListener('change', () => { const c = contacts.find(x => x.id === $('callContact').value); if (c) $('callPriority').value = PRIORITIES.includes(c.priority) ? c.priority : 'Medium'; });
$('callForm').addEventListener('submit', saveCall);
$('contactForm').addEventListener('submit', saveContact);
$('btnImport').onclick = () => { $('impResult').textContent = ''; $('importModal').classList.remove('hidden'); };
$('btnDoImport').onclick = doImport;
$('btnSyncLeads').onclick = async () => { toast('Syncing field leads…'); await syncFieldLeads(); await loadAll(); };
function onListClick(e) {
  const log = e.target.closest('[data-log]'), hist = e.target.closest('[data-hist]'), ed = e.target.closest('[data-editct]'), ret = e.target.closest('[data-return]'), addq = e.target.closest('[data-addq]'), remq = e.target.closest('[data-removeq]');
  if (log) openCallModal(log.dataset.log);
  if (hist) openHistory(hist.dataset.hist);
  if (ed) openContactModal(ed.dataset.editct);
  if (ret) returnToQueue(ret.dataset.return);
  if (addq) addToQueue(addq.dataset.addq);
  if (remq) removeFromQueue(remq.dataset.removeq);
}
$('queueList').addEventListener('click', onListClick);
$('contactTableBody').addEventListener('click', onListClick);
$('activityList').addEventListener('click', onListClick);
$('btnTargets').onclick = () => {
  $('tgtAttempts').value = targets.attempts; $('tgtMax').value = targets.max; $('tgtMeaningful').value = targets.meaningful;
  $('tgtQueue').value = dailyQueue.target;
  $('targetsModal').classList.remove('hidden');
};
$('targetsForm').addEventListener('submit', async e => {
  e.preventDefault();
  targets = { attempts: +$('tgtAttempts').value || 15, max: +$('tgtMax').value || 20, meaningful: +$('tgtMeaningful').value || 3 };
  await saveTargets();
  setDailyTarget($('tgtQueue').value);
  renderAll();
  $('targetsModal').classList.add('hidden'); toast('Targets saved');
});
$('btnViewAll').onclick = () => {
  const sec = $('allContactsSection'), hidden = sec.classList.toggle('hidden');
  $('btnViewAll').textContent = hidden ? 'View all contacts' : 'Hide contacts';
};
$('btnScriptUpload').onclick = () => $('scriptInput').click();
$('scriptInput').addEventListener('change', () => { saveScriptFile($('scriptInput').files[0]); $('scriptInput').value = ''; });
$('btnScriptReplace').onclick = () => { if (selectedScript()) $('scriptReplaceInput').click(); };
$('scriptReplaceInput').addEventListener('change', () => { saveScriptFile($('scriptReplaceInput').files[0], selectedScript()); $('scriptReplaceInput').value = ''; });
$('scriptSelect').addEventListener('change', () => { selectedScriptId = $('scriptSelect').value; renderScriptInfo(); $('scriptPreview').classList.add('hidden'); });
$('btnScriptPreview').onclick = previewScript;
$('btnScriptDownload').onclick = downloadScript;
$('btnScriptRemove').onclick = removeScript;
$('btnGenReport').onclick = generateReport;
$('btnRepPrint').onclick = printReport;
$('btnRepTelegram').onclick = shareTelegram;
$('btnRepCopy').onclick = copyReport;
$('callPanelWrap').addEventListener('click', e => { if (e.target === $('callPanelWrap')) closeCallModal(); });
$('contactModal').addEventListener('click', e => { if (e.target === $('contactModal')) closeContactModal(); });
$('importModal').addEventListener('click', e => { if (e.target === $('importModal')) $('importModal').classList.add('hidden'); });
$('historyModal').addEventListener('click', e => { if (e.target === $('historyModal')) $('historyModal').classList.add('hidden'); });
$('targetsModal').addEventListener('click', e => { if (e.target === $('targetsModal')) $('targetsModal').classList.add('hidden'); });

/* ---------- boot ---------- */
renderOutcomeOptions();
$('repFrom').value = addisToday(); $('repTo').value = addisToday();
(async () => {
  const user = await window.Betsy.requireAuth();
  if (!user) { $('queueList').innerHTML = '<div class="empty">Sign in to load the calling queue.</div>'; return; }
  await loadSharedTargets();
  await loadScripts();
  await loadDailyQueue();
  await loadAll();
  const cid = new URLSearchParams(location.search).get('contact');
  if (cid && contacts.some(c => c.id === cid)) openCallModal(cid);
})();
// test hook: exposes pure queue/retry logic for offline verification
if (typeof window !== 'undefined') window.BetsyTest = {
  retryInfo, unansweredFor, queueEntry, selectionOrder, eligibleSorted,
  isInterestedFollowup, hasUsablePhone, phoneInfo, actionDue,
  addisDayStr, addisToday, addisEOD, addisDayPlus,
  get contacts() { return contacts; }, set contacts(v) { contacts = v; },
  get attempts() { return attempts; }, set attempts(v) { attempts = v; },
  get meetings() { return meetings; }, set meetings(v) { meetings = v; },
  get dailyQueue() { return dailyQueue; }, set dailyQueue(v) { dailyQueue = v; },
  refreshDailyQueue, fillQueue, renderAll,
  rowsToContacts, planImportRow, reconcileImportRows, setDailyTarget
};
})();
