/* Offline test harness for the Daily Queue logic in javascript/calls.js.
   Stubs DOM + Supabase, loads the real file, injects test data via
   window.BetsyTest, and asserts the approved retry/priority rules.
   Run: node _test_queue.js */
'use strict';

/* ---------- DOM / browser stubs ---------- */
function makeEl(id) {
  const t = {
    _id: id, style: {}, dataset: {}, value: '', innerHTML: '', textContent: '',
    disabled: false, files: [], required: false, href: '', scrollTop: 0
  };
  t.classList = { add() { }, remove() { }, toggle() { return false; }, contains() { return false; } };
  return new Proxy(t, {
    get(o, k) {
      if (k in o) return o[k];
      if (k === 'addEventListener' || k === 'removeEventListener') return () => { };
      if (k === 'querySelector') return () => makeEl(id + '.q');
      if (k === 'querySelectorAll') return () => [];
      if (k === 'closest') return () => null;
      if (['focus', 'click', 'remove', 'reset', 'appendChild', 'insertAdjacentElement', 'select'].includes(k)) return () => { };
      return (o[k] = makeEl(id + '.' + String(k)));
    },
    set(o, k, v) { o[k] = v; return true; }
  });
}
const elCache = {};
global.document = {
  getElementById: id => (elCache[id] = elCache[id] || makeEl(id)),
  createElement: () => makeEl('created'),
  querySelector: () => makeEl('qs'),
  querySelectorAll: () => [],
  addEventListener: () => { },
  body: makeEl('body')
};
const store = {};
global.localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: k => { delete store[k]; }
};
global.location = { search: '', href: '', pathname: '/calls.html' };
try { Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true }); } catch (e) { }
global.confirm = () => true;
global.window = globalThis;

/* ---------- Supabase stub ---------- */
const DB = { contacts: [], call_attempts: [], meetings: [], leads: [], app_settings: [] };
function qb(table) {
  const self = {};
  ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'order', 'range', 'gte', 'lte'].forEach(m => { self[m] = () => self; });
  self.maybeSingle = () => Promise.resolve({ data: null, error: null });
  self.single = () => Promise.resolve({ data: null, error: null });
  self.then = (f, r) => Promise.resolve({ data: DB[table] || [], error: null }).then(f, r);
  return self;
}
const fakeDb = {
  from: t => qb(t),
  storage: { from: () => ({ upload: async () => ({ error: null }), createSignedUrl: async () => ({ data: { signedUrl: 'x' }, error: null }), remove: async () => ({ }) }) },
  auth: { signInWithPassword: async () => ({ data: {}, error: null }), signOut: async () => ({ }), onAuthStateChange: () => ({ }) }
};
global.Betsy = {
  db: fakeDb, user: { id: 'test-user' }, ready: Promise.resolve(),
  requireAuth: async () => ({ id: 'test-user' }),
  onAuth: () => { }, clearCaches: () => { },
  esc: v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
};

require('./javascript/calls.js');
const T = window.BetsyTest;

/* ---------- helpers ---------- */
let seq = 0;
const mkContact = (over = {}) => ({
  id: 'c' + (++seq), building_name: 'Bldg ' + seq, phone: '+25191100000' + String(seq).padStart(2, '0'),
  priority: 'Medium', status: 'new', next_action: 'call', next_action_at: null,
  sources: ['manual'], extra: {}, ...over
});
const mkAttempt = (contactId, outcome, dayOffset, h = 10) => ({
  id: 'a' + (++seq), contact_id: contactId, building_name: 'x', contact_name: null, phone: null,
  attempted_at: new Date(Date.parse(T.addisToday() + 'T00:00:00+03:00') + dayOffset * 86400000 + h * 3600000).toISOString(),
  attempt_number: 1, answered_by: null, outcome, meaningful_conversation: false,
  decision_maker_reached: false, receptionist_reached: false, priority: 'Medium',
  next_action: null, follow_up_at: null, notes: null, details: {}
});
let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('  PASS', name); }
  else { fail++; console.log('  FAIL', name, extra); }
}
const isoAt = (dayStr, hhmm) => new Date(dayStr + 'T' + hhmm + ':00+03:00').toISOString();

(async () => {
  await new Promise(r => setTimeout(r, 150)); // let boot() finish
  const today = T.addisToday();
  console.log('Today (Addis):', today);

  /* ===== 1. Retry round rule ===== */
  console.log('\n1. Three-attempts-per-round retry rule');
  {
    const dayX = T.addisDayPlus(today, -2);           // 3 unanswered → eligible today
    const dayY = T.addisDayPlus(today, -1);           // 3 unanswered → eligible tomorrow (NOT today)
    const cX = mkContact(), cY = mkContact(), cZ = mkContact();
    T.contacts = [cX, cY, cZ];
    T.attempts = [
      mkAttempt(cX.id, 'no_answer', -2, 9), mkAttempt(cX.id, 'busy', -2, 13), mkAttempt(cX.id, 'no_answer', -2, 16),
      mkAttempt(cY.id, 'no_answer', -1, 9), mkAttempt(cY.id, 'busy', -1, 13), mkAttempt(cY.id, 'no_answer', -1, 16),
      mkAttempt(cZ.id, 'no_answer', -2, 9)            // only 1 unanswered → still callable today
    ];
    const riX = T.retryInfo(cX), riY = T.retryInfo(cY), riZ = T.retryInfo(cZ);
    check('3 unanswered 2 days ago → nextDue is today', T.addisDayStr(riX.nextDue) === today, T.addisDayStr(riX.nextDue));
    check('3 unanswered yesterday → nextDue is tomorrow', T.addisDayStr(riY.nextDue) === T.addisDayPlus(today, 1), T.addisDayStr(riY.nextDue));
    check('1 unanswered 2 days ago → eligible today (same-day retries allowed)', T.addisDayStr(riZ.nextDue) <= today);
    check('queueEntry: 3-unanswered-2-days-ago → retry kind', T.queueEntry(cX) && T.queueEntry(cX).kind === 'retry');
    check('queueEntry: 3-unanswered-yesterday → excluded', T.queueEntry(cY) === null);
    check('queueEntry: 1 unanswered → retry kind', T.queueEntry(cZ) && T.queueEntry(cZ).kind === 'retry');
  }

  /* ===== 2. Latest attempt authoritative ===== */
  console.log('\n2. Answered attempt supersedes older unanswered');
  {
    const c = mkContact({ priority: 'Medium' });
    T.contacts = [c];
    T.attempts = [mkAttempt(c.id, 'no_answer', -6, 10), mkAttempt(c.id, 'existing_system', -1, 11)];
    const ri = T.retryInfo(c);
    check('streak count resets to 0 after answered outcome', ri.count === 0, 'count=' + ri.count);
    check('nextDue null after answered outcome', ri.nextDue === null);
    check('queueEntry null — contact leaves queue', T.queueEntry(c) === null, JSON.stringify(T.queueEntry(c)));
    check('unansweredFor keeps only post-answer streak', T.unansweredFor(c).length === 0);
  }

  /* ===== 3. Nine unanswered → field verification ===== */
  console.log('\n3. Nine unanswered attempts → verification');
  {
    const c9 = mkContact(), c8 = mkContact();
    T.contacts = [c9, c8];
    const att = [];
    [-8, -5, -2].forEach(d => [9, 13, 16].forEach(h => att.push(mkAttempt(c9.id, 'no_answer', d, h))));
    [-8, -5].forEach(d => [9, 13, 16].forEach(h => att.push(mkAttempt(c8.id, 'no_answer', d, h))));
    att.push(mkAttempt(c8.id, 'no_answer', -2, 9)); // 7th.. let’s make exactly 8: 3+3+2
    T.attempts = att.filter((a, i) => i < att.length); // c9:9, c8:7+? count below
    // recount: c8 got 6 + 1 = 7 → make it 8
    T.attempts.push(mkAttempt(c8.id, 'no_answer', -2, 13));
    const ri9 = T.retryInfo(c9), ri8 = T.retryInfo(c8);
    check('9 unanswered → stage field verification', ri9.stageName === 'Field verification' && ri9.nextDue === null);
    check('8 unanswered → not yet verification', ri8.stageName !== 'Field verification');
    check('queueEntry null for 9-unanswered contact', T.queueEntry(c9) === null);
  }

  /* ===== 4. Priority order ===== */
  console.log('\n4. selectionOrder priority mapping');
  {
    const yesterday = T.addisDayPlus(today, -1), tomorrow = T.addisDayPlus(today, 1);
    const cbOd = mkContact({ next_action: 'callback', next_action_at: isoAt(yesterday, '10:00') });
    const cbTd = mkContact({ next_action: 'callback', next_action_at: isoAt(today, '10:00') });
    const fuTd = mkContact({ next_action: null, next_action_at: isoAt(today, '15:00') });
    const scTd = mkContact({ next_action: 'call', next_action_at: isoAt(today, '11:00') });
    const hi = mkContact({ priority: 'High' });
    const nw = mkContact();
    const rtDay = T.addisDayPlus(today, -2);
    const rt = mkContact();
    T.contacts = [cbOd, cbTd, fuTd, scTd, hi, nw, rt];
    T.attempts = [mkAttempt(rt.id, 'no_answer', -2, 9), mkAttempt(rt.id, 'busy', -2, 13), mkAttempt(rt.id, 'no_answer', -2, 16)];
    const orders = T.contacts.map(c => T.selectionOrder(c));
    check('overdue callback → 0', orders[0] === 0, orders[0]);
    check('due-today callback → 1', orders[1] === 1, orders[1]);
    check('due-today follow-up → 1', orders[2] === 1, orders[2]);
    check('scheduled call today → 2', orders[3] === 2, orders[3]);
    check('high priority → 3', orders[4] === 3, orders[4]);
    check('new contact → 6', orders[5] === 6, orders[5]);
    check('retry due → 7', orders[6] === 7, orders[6]);
    // sorted eligible order should be strictly non-decreasing
    const sorted = T.eligibleSorted().map(x => x.o);
    check('eligibleSorted order non-decreasing', sorted.every((v, i) => i === 0 || v >= sorted[i - 1]), JSON.stringify(sorted));
  }

  /* ===== 5. Daily target & uniqueness ===== */
  console.log('\n5. Daily target fill');
  {
    const pool = [];
    for (let i = 0; i < 18; i++) pool.push(mkContact({ building_name: 'T' + i }));
    T.contacts = pool; T.attempts = [];
    T.dailyQueue = { date: today, target: 10, ids: [], dismissed: [] };
    T.refreshDailyQueue();
    check('target 10 → exactly 10 selected', T.dailyQueue.ids.length === 10, T.dailyQueue.ids.length);
    check('no duplicate ids', new Set(T.dailyQueue.ids).size === T.dailyQueue.ids.length);
    T.dailyQueue = { date: today, target: 15, ids: [], dismissed: [] };
    T.refreshDailyQueue();
    check('target 15 → exactly 15 selected', T.dailyQueue.ids.length === 15, T.dailyQueue.ids.length);
    T.contacts = pool.slice(0, 4); T.attempts = [];
    T.dailyQueue = { date: today, target: 15, ids: [], dismissed: [] };
    T.refreshDailyQueue();
    check('only 4 eligible → shows 4, no padding', T.dailyQueue.ids.length === 4, T.dailyQueue.ids.length);
  }

  /* ===== 6. Phone eligibility ===== */
  console.log('\n6. Phone validation');
  {
    const noPhone = mkContact({ phone: null }), blank = mkContact({ phone: '  ' }), bad = mkContact({ phone: '123' }), good = mkContact({ phone: '+251 911 234 567' });
    T.contacts = [noPhone, blank, bad, good]; T.attempts = [];
    check('missing phone → excluded', T.queueEntry(noPhone) === null);
    check('blank phone → excluded', T.queueEntry(blank) === null);
    check('invalid (3 digits) → excluded + flagged', T.queueEntry(bad) === null && T.phoneInfo(bad).status === 'invalid');
    check('valid phone → eligible', T.queueEntry(good) !== null);
    check('correcting phone re-qualifies (re-eval is stateless)', T.hasUsablePhone({ ...bad, phone: '+251911234567' }) === true);
  }

  /* ===== 7. Future dates & misc exclusions ===== */
  console.log('\n7. Exclusions');
  {
    const tomorrow = T.addisDayPlus(today, 1);
    const futCb = mkContact({ next_action: 'callback', next_action_at: isoAt(tomorrow, '10:00'), priority: 'High' });
    const futNew = mkContact({ next_action_at: isoAt(tomorrow, '10:00') });
    const wait = mkContact({ next_action: 'wait', status: 'waiting_inbound' });
    const ni = mkContact({ status: 'not_interested', next_action: 'none' });
    const mb = mkContact({ status: 'meeting_booked', next_action: 'none' });
    const fv = mkContact({ status: 'field_verification', next_action: 'field_verify' });
    T.contacts = [futCb, futNew, wait, ni, mb, fv]; T.attempts = [];
    check('future callback on HIGH contact → excluded', T.queueEntry(futCb) === null);
    check('future next_action_at on new contact → excluded', T.queueEntry(futNew) === null);
    check('waiting_inbound → excluded', T.queueEntry(wait) === null);
    check('not_interested → excluded', T.queueEntry(ni) === null);
    check('meeting_booked → excluded', T.queueEntry(mb) === null);
    check('field_verification → verify kind (manual only, not auto-selected)', T.queueEntry(fv) && T.queueEntry(fv).kind === 'verify' && T.selectionOrder(fv) === null);
  }

  /* ===== 8. Action-due boundary ===== */
  console.log('\n8. actionDue boundary');
  {
    const eod = T.addisEOD();
    check('no next_action_at → due', T.actionDue({ next_action_at: null }) === true);
    check('past timestamp → due', T.actionDue({ next_action_at: new Date(Date.now() - 86400000).toISOString() }) === true);
    check('tomorrow → not due', T.actionDue({ next_action_at: new Date(Date.now() + 86400000).toISOString() }) === false);
    check('eod is end of today Addis', T.addisDayStr(eod) === today);
  }

  /* ===== 9. Daily target changes ===== */
  console.log('\n9. setDailyTarget — mandatory preserved, cold prospects trimmed');
  {
    const yest = T.addisDayPlus(today, -1);
    // 4 mandatory-kind contacts that actually get queued + 1 retry that ranks last
    const mand = [
      mkContact({ building_name: 'M-CB-OD', next_action: 'callback', next_action_at: isoAt(yest, '09:00') }),
      mkContact({ building_name: 'M-CB-TD', next_action: 'callback', next_action_at: isoAt(today, '10:00') }),
      mkContact({ building_name: 'M-SCHED', next_action: 'call', next_action_at: isoAt(today, '11:00') }),
      mkContact({ building_name: 'M-FU', next_action: null, next_action_at: isoAt(today, '14:00') }),
      mkContact({ building_name: 'M-RETRY' })
    ];
    T.attempts = [mkAttempt(mand[4].id, 'no_answer', -2, 9), mkAttempt(mand[4].id, 'busy', -2, 13), mkAttempt(mand[4].id, 'no_answer', -2, 16)];
    const highs = [mkContact({ building_name: 'H-1', priority: 'High' }), mkContact({ building_name: 'H-2', priority: 'High' })];
    const news = [];
    for (let i = 1; i <= 30; i++) news.push(mkContact({ building_name: 'New ' + String(i).padStart(2, '0') }));
    T.contacts = [...mand, ...highs, ...news];
    T.dailyQueue = { date: today, target: 20, ids: [], dismissed: [] }; // target clamps to QUEUE_MAX=20
    T.refreshDailyQueue();
    check('target fills to 20 (clamp max)', T.dailyQueue.ids.length === 20, T.dailyQueue.ids.length);
    check('4 dated mandatory + 2 high + 14 new selected; retry waits (rank 7)',
      mand.slice(0, 4).every(c => T.dailyQueue.ids.includes(c.id)) &&
      highs.every(c => T.dailyQueue.ids.includes(c.id)) &&
      !T.dailyQueue.ids.includes(mand[4].id));

    T.setDailyTarget(10);
    const ids10 = [...T.dailyQueue.ids];
    check('target 20→10 → exactly 10', ids10.length === 10, ids10.length);
    check('all queued mandatory kept', mand.slice(0, 4).every(c => ids10.includes(c.id)));
    check('high-priority kept over new', highs.every(c => ids10.includes(c.id)));
    check('cold new trimmed to fill remainder', ids10.filter(id => news.some(c => c.id === id)).length === 4);
    check('kept new are top of selection order', ['New 01', 'New 02', 'New 03', 'New 04'].every(n => ids10.includes(news.find(c => c.building_name === n).id)));
    check('no duplicates', new Set(ids10).size === ids10.length);
    check('trimmed contacts NOT dismissed', news.slice(4).every(c => !T.dailyQueue.dismissed.includes(c.id)));

    // target cannot go below 10 (clamp) — reducing to 10 keeps mandatory + tops up
    T.setDailyTarget(3); // clamps to 10
    check('target clamps to min 10 → refills to 10', T.dailyQueue.ids.length === 10, T.dailyQueue.ids.length);
    check('mandatory still all present at min target', mand.slice(0, 4).every(c => T.dailyQueue.ids.includes(c.id)));

    // raise target → refills by selection order
    T.setDailyTarget(15);
    check('target 3→15 refills to 15', T.dailyQueue.ids.length === 15, T.dailyQueue.ids.length);
    check('refill includes previously trimmed new contacts', news.slice(4, 9).every(c => T.dailyQueue.ids.includes(c.id)));

    // a later refresh must not undo the trim
    T.refreshDailyQueue();
    check('re-render refresh keeps trimmed membership', T.dailyQueue.ids.length === 15);

    // mandatory work exceeding the target is fully retained:
    // 12 dated/mandatory contacts + 3 new, target 15 → trim to 10 keeps all 12
    const mand12 = [];
    for (let i = 0; i < 12; i++) {
      mand12.push(mkContact({
        building_name: 'X-M' + String(i).padStart(2, '0'),
        next_action: i % 2 ? 'call' : 'callback',
        next_action_at: isoAt(i % 3 === 0 ? yest : today, '09:00')
      }));
    }
    const fewNew = [mkContact({ building_name: 'X-N1' }), mkContact({ building_name: 'X-N2' }), mkContact({ building_name: 'X-N3' })];
    T.contacts = [...mand12, ...fewNew]; T.attempts = [];
    T.dailyQueue = { date: today, target: 15, ids: [], dismissed: [] };
    T.refreshDailyQueue();
    check('12 mandatory + 3 new → 15 queued', T.dailyQueue.ids.length === 15, T.dailyQueue.ids.length);
    T.setDailyTarget(10);
    check('mandatory 12 > target 10 → all 12 mandatory kept', T.dailyQueue.ids.length === 12 && mand12.every(c => T.dailyQueue.ids.includes(c.id)), T.dailyQueue.ids.length);

    // only-new pool: reduce then increase
    T.contacts = news.slice(0, 18); T.attempts = [];
    T.dailyQueue = { date: today, target: 15, ids: [], dismissed: [] };
    T.refreshDailyQueue();
    check('18 new, target 15 → 15 queued', T.dailyQueue.ids.length === 15);
    T.setDailyTarget(10);
    check('target 15→10 keeps top 10 new', T.dailyQueue.ids.length === 10 && T.dailyQueue.ids.every(id => ['New 01', 'New 02', 'New 03', 'New 04', 'New 05', 'New 06', 'New 07', 'New 08', 'New 09', 'New 10'].includes(T.contacts.find(c => c.id === id).building_name)));
    T.setDailyTarget(15);
    check('target 10→15 refills to 15', T.dailyQueue.ids.length === 15);

    // dismissed stays dismissed through target changes
    const dismissedId = T.dailyQueue.ids[0];
    T.dailyQueue.dismissed.push(dismissedId);
    T.setDailyTarget(10);
    check('dismissed contact not re-added after trim+refill', !T.dailyQueue.ids.includes(dismissedId) && T.dailyQueue.ids.length === 10);

    // manually-added field-verification contact survives trim
    const fv = mkContact({ building_name: 'FV Manual', status: 'field_verification', next_action: 'field_verify', phone: null });
    T.contacts = [...news.slice(0, 12), fv]; T.attempts = [];
    T.dailyQueue = { date: today, target: 10, ids: [], dismissed: [] };
    T.refreshDailyQueue();
    T.dailyQueue.ids.push(fv.id); // simulate manual Add (queue may exceed target)
    T.setDailyTarget(10);
    check('manual field-verification kept, one new trimmed to fit', T.dailyQueue.ids.includes(fv.id) && T.dailyQueue.ids.length === 10, T.dailyQueue.ids.length);

    // records untouched — target logic only adjusts queue membership
    check('contacts/attempts arrays not modified', T.contacts.length === 13 && T.attempts.length === 0);
  }

  console.log(`\n===== ${pass} passed, ${fail} failed =====`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(2); });
