/* Offline tests for the spreadsheet importer in javascript/calls.js.
   Run: node _test_import.js */
'use strict';

/* ---------- DOM / browser stubs (same as _test_queue.js) ---------- */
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

const DB = { contacts: [], call_attempts: [], meetings: [], leads: [], app_settings: [] };
function qb(table) {
  const self = {};
  ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'order', 'range', 'gte', 'lte'].forEach(m => { self[m] = () => self; });
  self.maybeSingle = () => Promise.resolve({ data: null, error: null });
  self.single = () => Promise.resolve({ data: null, error: null });
  self.then = (f, r) => Promise.resolve({ data: DB[table] || [], error: null }).then(f, r);
  return self;
}
global.Betsy = {
  db: {
    from: t => qb(t),
    storage: { from: () => ({ upload: async () => ({ error: null }), createSignedUrl: async () => ({ data: { signedUrl: 'x' }, error: null }), remove: async () => ({ }) }) },
    auth: { signInWithPassword: async () => ({ data: {}, error: null }), signOut: async () => ({ }), onAuthStateChange: () => ({ }) }
  },
  user: { id: 'test-user' }, ready: Promise.resolve(),
  requireAuth: async () => ({ id: 'test-user' }),
  onAuth: () => { }, clearCaches: () => { },
  esc: v => String(v == null ? '' : v)
};

require('./javascript/calls.js');
const T = window.BetsyTest;

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('  PASS', name); }
  else { fail++; console.log('  FAIL', name, extra); }
}
const mkContact = (over = {}) => ({
  id: 'c' + Math.random().toString(36).slice(2, 8),
  building_name: 'B', phone: null, contact_name: null, role: null,
  area: null, building_type: null, priority: 'Medium', status: 'new',
  next_action: 'call', next_action_at: null, sources: ['manual'],
  notes: null, extra: {}, ...over
});
const mkCand = (over = {}) => ({
  phone: null, building_name: 'B', contact_name: null, role: null,
  area: null, building_type: null, priority: 'Medium', notes: null,
  import_meta: {}, source: 'boss', status: 'new', next_action: 'call',
  sources: ['boss'], extra: {}, ...over
});

(async () => {
  await new Promise(r => setTimeout(r, 150));

  /* ===== 1. Header mapping ===== */
  console.log('\n1. Header recognition (real spreadsheet headers)');
  {
    const csv = [
      'Building name,Area,Phone number,Contact name,Contact status,Data code,Date called,Called by,Notes',
      'Sunrise Hotel,CMC,251911234567,Alem,Decision maker,DC-01,2025-12-01,Betty,Gate code 123',
      'Blue Building,Nifas Silk,0911223344,,,,,'
    ].join('\n');
    const { rows, skipped } = T.rowsToContacts(csv.split('\n').map(l => l.split(',')));
    check('2 data rows parsed', rows.length === 2, rows.length);
    check('phone number → phone', rows[0].phone === '251911234567', rows[0].phone);
    check('building name → building_name', rows[0].building_name === 'Sunrise Hotel');
    check('area mapped', rows[0].area === 'CMC');
    check('contact name mapped', rows[0].contact_name === 'Alem');
    check('contact_status captured in meta', rows[0].import_meta.contact_status === 'Decision maker');
    check('data_code captured', rows[0].import_meta.data_code === 'DC-01');
    check('date_called captured', rows[0].import_meta.date_called === '2025-12-01');
    check('called_by captured', rows[0].import_meta.called_by === 'Betty');
    check('notes mapped', rows[0].notes === 'Gate code 123');
    check('no skipped rows', skipped.length === 0);
    // header variants
    for (const [hdr, val] of [['PhoneNumber', '111'], ['phone_number', '222'], ['Phone #', '333']]) {
      const r = T.rowsToContacts([[hdr, 'Bldg X'], ['t', 'Bldg X']][0] ? [[hdr, 'Bldg X'], ['t', 'Bldg X']] : []);
    }
    const v1 = T.rowsToContacts([['PhoneNumber', 'Building'], ['911000001', 'VarOne']]);
    const v2 = T.rowsToContacts([['phone_number', 'Building'], ['911000002', 'VarTwo']]);
    const v3 = T.rowsToContacts([['Building', 'Phone'], ['VarThree', '911000003']]);
    check('PhoneNumber variant maps', v1.rows[0].phone === '911000001');
    check('phone_number variant maps', v2.rows[0].phone === '911000002');
    check('positional fallback still works', v3.rows[0].building_name === 'VarThree' && v3.rows[0].phone === '911000003');
  }

  /* ===== 2. Repair: previously imported contact with null phone ===== */
  console.log('\n2. Re-import repairs null phone without duplicating');
  {
    const existing = mkContact({ id: 'e1', building_name: 'Sunrise Hotel', phone: null, contact_name: null, sources: ['manual'], status: 'new', next_action: 'call', last_call_at: null });
    const pool = [existing];
    const cand = mkCand({ building_name: 'Sunrise Hotel', phone: '+251 911 234 567', contact_name: 'Alem', area: 'CMC', source: 'boss', extra: { import: { contact_status: 'Decision maker' } } });
    const plan = T.planImportRow(cand, pool);
    check('matches existing (not insert)', plan.action === 'update', plan.action);
    check('patch fills phone', plan.patch.phone === '+251 911 234 567');
    check('patch fills contact_name', plan.patch.contact_name === 'Alem');
    check('patch fills area', plan.patch.area === 'CMC');
    check('sources union applied', Array.isArray(plan.patch.sources) && plan.patch.sources.includes('boss'));
    check('import meta merged into extra', plan.patch.extra && plan.patch.extra.import && plan.patch.extra.import.contact_status === 'Decision maker');
    check('status/next_action/last_call_at untouched', !('status' in plan.patch) && !('next_action' in plan.patch) && !('last_call_at' in plan.patch));
    // simulate applied → re-plan should be identical
    const merged = { ...existing, ...plan.patch };
    const plan2 = T.planImportRow(cand, [merged]);
    check('re-import of same row → identical', plan2.action === 'identical', plan2.action);
  }

  /* ===== 3. Existing valid phone never overwritten ===== */
  console.log('\n3. Valid existing phone preserved');
  {
    const existing = mkContact({ id: 'e2', building_name: 'Beta', phone: '+251900000001', contact_name: 'Sara' });
    const cand = mkCand({ building_name: 'Beta', phone: '+251900000099', contact_name: 'Sara', source: 'research' });
    const plan = T.planImportRow(cand, [existing]);
    check('building+contact match', plan.action === 'update' || plan.action === 'identical', plan.action);
    check('existing phone NOT overwritten', !plan.patch || plan.patch.phone === undefined, JSON.stringify(plan.patch));
    check('conflicting phone kept as alt_phone in meta', plan.patch && plan.patch.extra && plan.patch.extra.import && plan.patch.extra.import.alt_phone === '+251900000099');
  }

  /* ===== 4. Invalid existing phone gets repaired ===== */
  console.log('\n4. Invalid phone repaired');
  {
    const existing = mkContact({ id: 'e3', building_name: 'Delta', phone: '123', contact_name: null });
    const cand = mkCand({ building_name: 'Delta', phone: '+251911000000', contact_name: 'Liya' });
    const plan = T.planImportRow(cand, [existing]);
    check('matches phoneless-invalid contact', plan.action === 'update', plan.action);
    check('invalid phone replaced by valid', plan.patch.phone === '+251911000000');
  }

  /* ===== 5. Genuinely new contact inserts ===== */
  console.log('\n5. New contact');
  {
    const pool = [mkContact({ id: 'x', building_name: 'Elsewhere', phone: '+251911111111' })];
    const cand = mkCand({ building_name: 'Brand New Tower', phone: '+251922222222', contact_name: 'Kidus' });
    const plan = T.planImportRow(cand, pool);
    check('no match → insert', plan.action === 'insert');
  }

  /* ===== 6. Ambiguity: two phoneless contacts in same building ===== */
  console.log('\n6. Ambiguous matches reported, not guessed');
  {
    const pool = [
      mkContact({ id: 'a1', building_name: 'Gamma', phone: null, contact_name: null }),
      mkContact({ id: 'a2', building_name: 'Gamma', phone: null, contact_name: 'Other Person' })
    ];
    // unnamed incoming row → both phoneless contacts are compatible → ambiguous
    const cand = mkCand({ building_name: 'Gamma', phone: '+251933333333' });
    const plan = T.planImportRow(cand, pool);
    check('unnamed row + two phoneless → ambiguous', plan.action === 'ambiguous', plan.action);
    check('candidates listed for review', plan.info.candidates.length === 2);
    // named rows resolve to the compatible contact only
    const planOmar = T.planImportRow(mkCand({ building_name: 'Gamma', phone: '+251933333333', contact_name: 'Omar' }), pool);
    check('name "Omar" → merges into unnamed phoneless contact', planOmar.action === 'update' && planOmar.match.id === 'a1', planOmar.action);
    const cand2 = mkCand({ building_name: 'Gamma', phone: '+251933333333', contact_name: 'Other Person' });
    const plan2 = T.planImportRow(cand2, pool);
    check('exact contact-name match resolves', plan2.action === 'update', plan2.action);
    check('matched the named contact', plan2.match.id === 'a2');
  }

  /* ===== 7. Phone match beats building match ===== */
  console.log('\n7. Phone precedence');
  {
    const pool = [
      mkContact({ id: 'p1', building_name: 'Wrong Building', phone: '+251 944 555 666', contact_name: null }),
      mkContact({ id: 'p2', building_name: 'Right Building', phone: null, contact_name: null })
    ];
    const cand = mkCand({ building_name: 'Right Building', phone: '0944555666', contact_name: 'Test' });
    const plan = T.planImportRow(cand, pool);
    check('phone suffix match wins over building', plan.action === 'update' && plan.match.id === 'p1', plan.action + ' ' + (plan.match && plan.match.id));
  }

  /* ===== 8. Full reconcile run ===== */
  console.log('\n8. reconcileImportRows end-to-end (stub db)');
  {
    T.contacts = [
      mkContact({ id: 'r1', building_name: 'Repair Me', phone: null, contact_name: null }),
      mkContact({ id: 'r2', building_name: 'Ambig', phone: null }),
      mkContact({ id: 'r3', building_name: 'Ambig', phone: null })
    ];
    const cands = [
      mkCand({ building_name: 'Repair Me', phone: '+251955555555', contact_name: 'Sara', source: 'boss', extra: { import: { called_by: 'Amy' } } }),
      mkCand({ building_name: 'Ambig', phone: '+251966666666' }),
      mkCand({ building_name: 'Fresh Place', phone: '+251977777777', contact_name: 'New' })
    ];
    const res = await T.reconcileImportRows(cands, [{ row: 9, reason: 'missing building name', preview: 'x' }]);
    check('1 updated', res.updated === 1, res.updated);
    check('1 inserted', res.inserted === 1, res.inserted);
    check('1 ambiguous', res.ambiguous.length === 1, res.ambiguous.length);
    check('1 invalid carried through', res.invalid.length === 1);
    check('Repair Me got phone', T.contacts.find(c => c.id === 'r1').phone === '+251955555555');
    check('no duplicate Ambig inserted', T.contacts.filter(c => c.building_name === 'Ambig').length === 2);
    check('Fresh Place inserted', T.contacts.some(c => c.building_name === 'Fresh Place'));
  }

  /* ===== 9. Date-called does NOT create call history ===== */
  console.log('\n9. No fake call attempts');
  {
    const before = T.attempts.length;
    T.contacts = [];
    const { rows } = T.rowsToContacts([
      ['Building name', 'Phone number', 'Date called', 'Called by'],
      ['Hist Bldg', '251988888888', '2024-01-15', 'Someone']
    ]);
    const cand = { ...rows[0], source: 'manual', status: 'new', next_action: 'call', sources: ['manual'], extra: { import: rows[0].import_meta } };
    delete cand.import_meta;
    await T.reconcileImportRows([cand], []);
    check('call_attempts untouched', T.attempts.length === before);
    check('date_called stored in extra.import only', T.contacts[0].extra.import.date_called === '2024-01-15');
    check('contact has no last_call_at', !T.contacts[0].last_call_at);
  }

  console.log(`\n===== ${pass} passed, ${fail} failed =====`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(2); });
