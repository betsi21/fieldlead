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

let contacts = [], attempts = [], meetings = [], targets = loadTargets(), lastReport = null, scriptMeta = null;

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
const dayStr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayStr = () => dayStr(new Date());
function dateValue(v) { if (!v) return null; const d = new Date(v); return isNaN(d) ? null : d; }
function fmtDT(v) { const d = dateValue(v); return d ? d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'; }
function fmtD(v) { const d = dateValue(v); return d ? d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '—'; }
function toLocalInput(d) { const x = d || new Date(); return `${dayStr(x)}T${pad(x.getHours())}:${pad(x.getMinutes())}`; }
function fromLocalInput(v) { return v ? new Date(v).toISOString() : null; }
const normText = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const digits = s => String(s || '').replace(/\D/g, '');
function phonesMatch(a, b) {
  const da = digits(a), dbb = digits(b);
  if (!da || !dbb) return false;
  if (da === dbb) return true;
  const [s, l] = da.length >= dbb.length ? [dbb, da] : [da, dbb];
  return s.length >= 7 && l.endsWith(s);
}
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
    if (local && local.date === todayStr() && (!dailyQueue.date || local.date >= dailyQueue.date)) dailyQueue = { ...dailyQueue, ...local };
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
    (c.next_action === 'callback' || (c.next_action_at && new Date(c.next_action_at).getTime() <= Date.now()));
}
/* user's selection priority: callbacks → high → interested follow-ups →
   other follow-ups → new → retries → field verification */
function selectionOrder(c) {
  const e = queueEntry(c);
  if (!e) return null;
  if (e.kind === 'callback') return 0;
  if (e.rank === 1) return 1;
  if (isInterestedFollowup(c)) return 2;
  if (e.kind === 'followup') return 3;
  if (e.kind === 'new') return 4;
  if (e.kind === 'retry') return 5;
  if (e.kind === 'verify') return 6;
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
  return e.kind === 'callback' || e.kind === 'retry' || e.kind === 'verify' ||
    (c.next_action_at && new Date(c.next_action_at).getTime() <= Date.now());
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
  const t = todayStr();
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
      return c && selectionOrder(c) !== null && !(dailyQueue.dismissed || []).includes(id);
    });
  }
  fillQueue();
  if (JSON.stringify(dailyQueue) !== before) saveDailyQueue();
}
function addToQueue(id) {
  const c = contacts.find(x => x.id === id);
  if (!c || selectionOrder(c) === null) { toast('This contact is not eligible for calling.'); return; }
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
async function upsertContactRows(rows) {
  const toInsert = [], toUpdate = [];
  for (const cand of rows) {
    const m = findContactMatch(cand, contacts);
    if (m) {
      const patch = {}, srcs = Array.isArray(m.sources) ? [...m.sources] : [];
      if (cand.source && !srcs.includes(cand.source)) srcs.push(cand.source);
      for (const k of ['building_type', 'area', 'contact_name', 'role', 'phone', 'notes', 'next_action_at']) {
        if (!m[k] && cand[k]) patch[k] = cand[k];
      }
      if (srcs.length !== (m.sources || []).length) patch.sources = srcs;
      if (cand.priority && m.priority === 'Medium' && cand.priority !== 'Medium') patch.priority = cand.priority;
      if (cand.source === 'field_leads' && !m.last_call_at && cand.next_action_at) patch.next_action_at = cand.next_action_at;
      if (Object.keys(patch).length) { patch.id = m.id; toUpdate.push(patch); }
    } else toInsert.push(cand);
  }
  if (toInsert.length) {
    const { data, error } = await db.from('contacts').insert(toInsert).select();
    if (error) throw error;
    contacts.push(...(data || []));
  }
  for (const p of toUpdate) {
    const { data, error } = await db.from('contacts').update(p).eq('id', p.id).select().single();
    if (!error && data) { const i = contacts.findIndex(c => c.id === p.id); if (i >= 0) contacts[i] = data; }
  }
  return { inserted: toInsert.length, merged: toUpdate.length };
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

/* ---------- retry engine ---------- */
function unansweredFor(c) {
  return attempts.filter(a => a.contact_id === c.id && UNANSWERED.has(a.outcome) &&
    (!c.retry_reset_at || a.attempted_at > c.retry_reset_at))
    .sort((x, y) => new Date(x.attempted_at) - new Date(y.attempted_at));
}
function retryInfo(c) {
  const list = unansweredFor(c), n = list.length;
  if (n >= 9) return { count: n, stage: 3, stageName: 'Field verification', nextDue: null, attemptsLeft: 0 };
  const stage = Math.floor(n / 3), inStage = n % 3;
  let anchor;
  if (stage === 0) anchor = list[0] ? new Date(list[0].attempted_at) : new Date();
  else { anchor = new Date(list[stage * 3 - 1].attempted_at); anchor.setDate(anchor.getDate() + 3); }
  const [h, m] = RETRY_SLOTS[inStage].split(':');
  anchor.setHours(+h, +m, 0, 0);
  const names = ['Initial attempts (day 1)', 'First retry (+3 days)', 'Second retry (+6 days)'];
  return { count: n, stage, stageName: names[stage], nextDue: anchor, attemptsLeft: 9 - n };
}
function lastOutcome(c) {
  const mine = attempts.filter(a => a.contact_id === c.id).sort((x, y) => new Date(y.attempted_at) - new Date(x.attempted_at));
  return mine[0] || null;
}
function isCallable(c) { return !EXCLUDE_STATUS.has(c.status) && c.next_action !== 'none' && c.next_action !== 'field_verify'; }
function isWaiting(c) { return c.next_action === 'wait' || c.status === 'waiting_inbound'; }
function queueEntry(c) {
  if (isWaiting(c)) return null; // waiting-for-inbound never enters the outbound queue
  if (c.status === 'field_verification') return { rank: 5, kind: 'verify' };
  const eod = new Date(); eod.setHours(23, 59, 59, 999); // due today or overdue
  const cbDue = c.next_action === 'callback' && c.next_action_at && new Date(c.next_action_at).getTime() <= eod.getTime();
  const fuDue = c.next_action_at && c.next_action !== 'callback' && new Date(c.next_action_at).getTime() <= eod.getTime();
  const ri = retryInfo(c);
  const retryDue = ri.count > 0 && ri.nextDue && dayStr(ri.nextDue) <= todayStr();
  const fresh = !attempts.some(a => a.contact_id === c.id);
  if (cbDue) return { rank: 0, kind: 'callback' };
  if (c.priority === 'High' && isCallable(c)) return { rank: 1, kind: 'high' };
  if (fuDue && isCallable(c)) return { rank: 2, kind: 'followup' };
  if (fresh && isCallable(c)) return { rank: 3, kind: 'new' };
  if (retryDue) return { rank: 4, kind: 'retry' };
  return null;
}
const KIND_LABEL = { callback: 'Scheduled callback', high: 'High priority', followup: 'Follow-up due', new: 'New contact', retry: 'Unanswered retry', verify: 'Field verification', waiting: 'Waiting for inbound' };

/* ---------- rendering ---------- */
function renderAll() { refreshDailyQueue(); renderProgress(); renderQueue(); renderVerify(); renderAllContacts(); renderScriptInfo(); }

function todayAttempts() {
  const t = todayStr();
  return attempts.filter(a => dayStr(new Date(a.attempted_at)) === t);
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
  const meetingsToday = meetings.filter(m => m.created_at && dayStr(new Date(m.created_at)) === t).length;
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
  if (kind === 'high') return e && e.rank === 1;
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
      <td>${c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : '—'}</td>
      <td>${esc(sourceLabel(c.source))}</td>
      <td><span class="priority-pill ${String(c.priority || 'Medium').toLowerCase().replace(/ /g, '-')}">${esc(c.priority || 'Medium')}</span></td>
      <td>${esc((c.status || 'new').replace(/_/g, ' '))}</td>
      <td>${lo ? esc(outcomeLabel(lo.outcome)) : '—'}</td>
      <td>${c.next_action === 'callback' ? 'Callback' : c.next_action === 'field_verify' ? 'Field verify' : c.next_action === 'wait' ? 'Wait for inbound' : c.next_action === 'call' ? 'Call' : '—'}${na ? `<small style="display:block;color:#81909d;margin-top:2px">${esc(na)}</small>` : ''}</td>
      <td><div class="table-actions">${dailyQueue.ids.includes(c.id) ? '<button class="icon-btn" disabled>In queue</button>' : selectionOrder(c) !== null ? `<button class="icon-btn" data-addq="${esc(c.id)}">Add</button>` : ''}<button class="icon-btn" data-hist="${esc(c.id)}">History</button><button class="icon-btn" data-editct="${esc(c.id)}">Edit</button></div></td>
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
function openCallModal(contactId) {
  $('callForm').reset();
  $('callContactId').value = contactId || '';
  fillContactSelect('callContact', contactId || (contacts[0] && contacts[0].id));
  $('callWhen').value = toLocalInput();
  const c = contacts.find(x => x.id === (contactId || $('callContact').value));
  $('callPriority').value = c ? (PRIORITIES.includes(c.priority) ? c.priority : 'Medium') : 'Medium';
  $('callNextAction').value = 'call';
  $('answeredByOtherWrap').style.display = 'none';
  renderOutcomeDetails();
  $('callModal').classList.remove('hidden');
  setTimeout(() => $('callOutcome').focus(), 50);
}
function closeCallModal() { $('callModal').classList.add('hidden'); }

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
  closeCallModal();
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
  building_name: ['building', 'building name', 'building_name', 'company', 'property', 'buildingname'],
  contact_name: ['contact', 'contact person', 'contact name', 'contact_person', 'contactname', 'person', 'name'],
  role: ['role', 'position', 'title', 'designation'],
  area: ['area', 'location', 'city', 'address', 'woreda', 'subcity'],
  building_type: ['type', 'building type', 'building_type', 'category'],
  priority: ['priority', 'pri'],
  notes: ['notes', 'note', 'comments', 'comment', 'remarks']
};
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
function rowsToContacts(rows) {
  if (!rows.length) return [];
  const norm = h => String(h || '').toLowerCase().trim().replace(/[\s\-]+/g, '_');
  const header = rows[0].map(norm);
  const isHeader = header.some(h => Object.values(HEADER_ALIASES).flat().includes(h));
  const mapIdx = {};
  if (isHeader) {
    header.forEach((h, i) => { for (const [k, aliases] of Object.entries(HEADER_ALIASES)) if (aliases.includes(h) && mapIdx[k] === undefined) mapIdx[k] = i; });
  }
  const dataRows = isHeader ? rows.slice(1) : rows;
  const pos = ['phone', 'building_name', 'contact_name', 'role', 'area', 'building_type', 'priority', 'notes'];
  return dataRows.map(r => {
    const get = k => {
      if (isHeader) { const i = mapIdx[k]; return i === undefined ? '' : (r[i] || ''); }
      return r[pos.indexOf(k)] || '';
    };
    const pri = String(get('priority')).toLowerCase();
    return {
      phone: String(get('phone')).trim() || null,
      building_name: String(get('building_name')).trim(),
      contact_name: String(get('contact_name')).trim() || null,
      role: String(get('role')).trim() || null,
      area: String(get('area')).trim() || null,
      building_type: String(get('building_type')).trim() || null,
      priority: pri.startsWith('high') ? 'High' : pri.startsWith('low') ? 'Low' : pri.includes('medium') && pri.includes('low') ? 'Medium-low' : 'Medium',
      notes: String(get('notes')).trim() || null
    };
  }).filter(x => x.building_name);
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
    const cands = rowsToContacts(rows).map(c => ({ ...c, source, status: 'new', next_action: 'call', sources: [source] }));
    if (!cands.length) { $('impResult').textContent = 'No valid rows found — each row needs at least a building name.'; return; }
    const r = await upsertContactRows(cands);
    $('impResult').textContent = `Done (${label}): ${r.inserted} new contacts added, ${r.merged} existing contacts updated/merged.`;
    await loadAll();
  } catch (err) {
    $('impResult').textContent = 'Import failed: ' + err.message + (label === 'Google Sheet' ? ' — the sheet must be published to the web (File → Share → Publish to web → CSV).' : '');
  }
}

/* ---------- script library ---------- */
async function loadScriptMeta() {
  try {
    const { data } = await db.from('app_settings').select('value').eq('key', SETTING_SCRIPT).maybeSingle();
    scriptMeta = data ? data.value : null;
  } catch (e) { scriptMeta = null; }
  renderScriptInfo();
}
function renderScriptInfo() {
  const el = $('scriptInfo');
  const hasFile = !!$('scriptInput').files.length;
  if (scriptMeta && scriptMeta.fileName) {
    el.innerHTML = `Current script: <strong>${esc(scriptMeta.fileName)}</strong> · uploaded ${esc(fmtD(scriptMeta.uploadedAt))} · replace anytime`;
    $('btnScriptView').disabled = $('btnScriptDownload').disabled = false;
  } else {
    el.textContent = 'No call script uploaded yet. Upload your PDF to share it with the team.';
    $('btnScriptView').disabled = $('btnScriptDownload').disabled = true;
  }
}
async function uploadScript(file) {
  if (!file) return;
  if (!/pdf/i.test(file.type) && !/\.pdf$/i.test(file.name)) { toast('Please choose a PDF file.'); return; }
  toast('Uploading script…');
  const { error } = await db.storage.from(BUCKET).upload(SCRIPT_PATH, file, { upsert: true, contentType: 'application/pdf' });
  if (error) { toast('Upload failed: ' + error.message); return; }
  scriptMeta = { fileName: file.name, uploadedAt: new Date().toISOString(), path: SCRIPT_PATH };
  try { await db.from('app_settings').upsert({ key: SETTING_SCRIPT, value: scriptMeta }, { onConflict: 'key' }); } catch (e) { }
  renderScriptInfo(); toast('Call script uploaded');
}
async function scriptSignedUrl() {
  const { data, error } = await db.storage.from(BUCKET).createSignedUrl(SCRIPT_PATH, 3600);
  if (error || !data) { toast('Could not open the script: ' + (error ? error.message : 'not found')); return null; }
  return data.signedUrl;
}
async function viewScript() {
  const url = await scriptSignedUrl(); if (url) { $('scriptFrame').src = url; $('scriptModal').classList.remove('hidden'); }
}
async function downloadScript() {
  const url = await scriptSignedUrl(); if (!url) return;
  try {
    const res = await fetch(url); const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = scriptMeta ? scriptMeta.fileName : 'call-script.pdf';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (e) { window.open(url, '_blank'); }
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
  const start = new Date(from + 'T00:00:00'), end = new Date(to + 'T23:59:59');
  const { data: rows, error } = await db.from('call_attempts').select('*').gte('attempted_at', start.toISOString()).lte('attempted_at', end.toISOString()).order('attempted_at');
  if (error) { toast('Report failed: ' + error.message); return; }
  const { data: mts } = await db.from('meetings').select('*').gte('created_at', start.toISOString()).lte('created_at', end.toISOString());
  const m = reportMetrics(rows || [], mts || []);
  lastReport = { from, to, rows: rows || [], meetings: mts || [], metrics: m };
  const notesRows = (rows || []).filter(a => a.notes || a.next_action || a.follow_up_at);
  $('reportOutput').innerHTML = `<div>
    <div style="display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap"><div><b style="font-size:15px">Call Report</b><div style="color:#718091;font-size:11px">${esc(from)} → ${esc(to)} · Betsy's CRM</div></div><span class="chip">${m.attempts} attempts</span></div>
    <div class="dash-panel"><h3>Totals</h3><div class="table-wrap"><table class="summary-table"><thead><tr><th>Metric</th><th class="num">Count</th></tr></thead><tbody>${metricRows(m).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${v}</td></tr>`).join('')}</tbody></table></div></div>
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
$('closeScriptModal').onclick = () => $('scriptModal').classList.add('hidden');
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
$('btnTargets').onclick = () => {
  $('tgtAttempts').value = targets.attempts; $('tgtMax').value = targets.max; $('tgtMeaningful').value = targets.meaningful;
  $('tgtQueue').value = dailyQueue.target;
  $('targetsModal').classList.remove('hidden');
};
$('targetsForm').addEventListener('submit', async e => {
  e.preventDefault();
  targets = { attempts: +$('tgtAttempts').value || 15, max: +$('tgtMax').value || 20, meaningful: +$('tgtMeaningful').value || 3 };
  await saveTargets();
  dailyQueue.target = clampQueueTarget($('tgtQueue').value);
  saveDailyQueue(); refreshDailyQueue(); renderAll();
  $('targetsModal').classList.add('hidden'); toast('Targets saved');
});
$('btnViewAll').onclick = () => {
  const sec = $('allContactsSection'), hidden = sec.classList.toggle('hidden');
  $('btnViewAll').textContent = hidden ? 'View all contacts' : 'Hide contacts';
};
$('btnScriptUpload').onclick = () => $('scriptInput').click();
$('scriptInput').addEventListener('change', () => uploadScript($('scriptInput').files[0]));
$('btnScriptView').onclick = viewScript;
$('btnScriptDownload').onclick = downloadScript;
$('btnGenReport').onclick = generateReport;
$('btnRepPrint').onclick = printReport;
$('btnRepTelegram').onclick = shareTelegram;
$('btnRepCopy').onclick = copyReport;
$('callModal').addEventListener('click', e => { if (e.target === $('callModal')) closeCallModal(); });
$('contactModal').addEventListener('click', e => { if (e.target === $('contactModal')) closeContactModal(); });
$('importModal').addEventListener('click', e => { if (e.target === $('importModal')) $('importModal').classList.add('hidden'); });
$('historyModal').addEventListener('click', e => { if (e.target === $('historyModal')) $('historyModal').classList.add('hidden'); });
$('targetsModal').addEventListener('click', e => { if (e.target === $('targetsModal')) $('targetsModal').classList.add('hidden'); });
$('scriptModal').addEventListener('click', e => { if (e.target === $('scriptModal')) $('scriptModal').classList.add('hidden'); });

/* ---------- boot ---------- */
renderOutcomeOptions();
$('repFrom').value = todayStr(); $('repTo').value = todayStr();
(async () => {
  const user = await window.Betsy.requireAuth();
  if (!user) { $('queueList').innerHTML = '<div class="empty">Sign in to load the calling queue.</div>'; return; }
  await loadSharedTargets();
  await loadScriptMeta();
  await loadDailyQueue();
  await loadAll();
})();
})();
