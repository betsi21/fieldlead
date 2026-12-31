/* Betsy's CRM — Calendar page.
   Load AFTER supabase CDN + javascript/db.js. Read-only view over
   contacts.next_action_at (scheduled calls/follow-ups) and
   meetings.scheduled_at. All dates use Africa/Addis_Ababa. */
(() => {
const db = window.Betsy && window.Betsy.db;
if (!db) { document.getElementById('calGrid').innerHTML = '<div class="empty">Supabase failed to load.</div>'; return; }
const esc = window.Betsy.esc, $ = id => document.getElementById(id);

const TZ = 'Africa/Addis_Ababa';
const addisFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
function addisParts(d) { const p = {}; addisFmt.formatToParts(d).forEach(x => { if (x.type !== 'literal') p[x.type] = x.value; }); return p; }
function addisDayStr(d) { const p = addisParts(d); return `${p.year}-${p.month}-${p.day}`; }
function fmtTime(v) { const d = new Date(v); if (isNaN(d)) return ''; const p = addisParts(d); return `${p.hour === '24' ? '00' : p.hour}:${p.minute}`; }
function fmtDay(v) { const d = new Date(v); if (isNaN(d)) return '—'; return d.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' }); }
const todayKey = () => addisDayStr(new Date());

let contacts = [], meetings = [], viewY = 0, viewM = 0, selectedDay = null;

function buildEvents() {
  const map = {};
  const push = (day, ev) => { (map[day] = map[day] || []).push(ev); };
  contacts.forEach(c => {
    if (!c.next_action_at || !['call', 'callback'].includes(c.next_action)) return;
    const t = new Date(c.next_action_at); if (isNaN(t)) return;
    push(addisDayStr(t), {
      type: 'call', time: fmtTime(c.next_action_at),
      title: c.building_name + (c.contact_name ? ' · ' + c.contact_name : ''),
      sub: c.next_action === 'callback' ? 'Callback' : 'Call',
      href: 'calls.html?contact=' + encodeURIComponent(c.id)
    });
  });
  meetings.forEach(m => {
    if (!m.scheduled_at) return;
    const t = new Date(m.scheduled_at); if (isNaN(t)) return;
    push(addisDayStr(t), {
      type: 'meeting', time: fmtTime(m.scheduled_at),
      title: m.building_name + (m.title && m.title !== 'Meeting — ' + m.building_name ? ' · ' + m.title : ''),
      sub: 'Meeting' + (m.location ? ' · ' + m.location : ''),
      href: 'meetings.html?meeting=' + encodeURIComponent(m.id)
    });
  });
  Object.values(map).forEach(list => list.sort((a, b) => (a.time || '').localeCompare(b.time || '')));
  return map;
}

function renderMonth() {
  const first = new Date(Date.UTC(viewY, viewM, 1));
  const daysInMonth = new Date(Date.UTC(viewY, viewM + 1, 0)).getUTCDate();
  // Monday-start: JS getUTCDay 0=Sun → shift so Mon=0
  const lead = (first.getUTCDay() + 6) % 7;
  const monthName = first.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  $('calTitle').textContent = monthName;
  const events = buildEvents();
  const tKey = todayKey();
  let html = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<div class="cal-dow">${d}</div>`).join('');
  for (let i = 0; i < lead; i++) html += '<div class="cal-cell empty-day"></div>';
  for (let d = 1; d <= daysInMonth; d++) {
    const key = `${viewY}-${String(viewM + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const evs = events[key] || [];
    const shown = evs.slice(0, 3).map(e =>
      `<button class="cal-item ${e.type}" data-day="${key}" data-href="${esc(e.href)}" title="${esc(e.title)} — ${esc(e.sub)}"><i></i>${esc(e.time ? e.time + ' ' : '')}${esc(e.title.length > 22 ? e.title.slice(0, 22) + '…' : e.title)}</button>`).join('');
    const more = evs.length > 3 ? `<div class="cal-more">+${evs.length - 3} more</div>` : '';
    html += `<div class="cal-cell${key === tKey ? ' today' : ''}${key === selectedDay ? ' selected' : ''}" data-day="${key}">
      <div class="cal-num">${d}</div>${shown}${more}</div>`;
  }
  $('calGrid').innerHTML = html;
  $('calGrid').querySelectorAll('.cal-cell[data-day]').forEach(cell => {
    cell.addEventListener('click', () => selectDay(cell.dataset.day));
  });
  $('calGrid').querySelectorAll('.cal-item').forEach(btn => {
    btn.addEventListener('click', ev => { ev.stopPropagation(); selectDay(btn.dataset.day); if (btn.dataset.href) location.href = btn.dataset.href; });
  });
}

function selectDay(day) {
  selectedDay = day;
  const events = buildEvents()[day] || [];
  $('calSideTitle').textContent = fmtDay(day + 'T12:00:00+03:00');
  $('calDayList').innerHTML = events.length ? events.map(e =>
    `<a class="activity-item cal-link" href="${esc(e.href)}">
      <div class="activity-time">${esc(e.time || '—')}</div>
      <div class="activity-main"><strong>${esc(e.title)}</strong>
      <div class="queue-sub"><span class="cal-tag ${e.type}">${e.type === 'call' ? 'Call' : 'Meeting'}</span> ${esc(e.sub)}</div></div>
      <span class="icon-btn">Open →</span>
    </a>`).join('') : '<div class="empty">Nothing scheduled on this day.</div>';
  renderMonth(); // refresh selected highlight
}

function shiftMonth(delta) {
  viewM += delta;
  if (viewM < 0) { viewM = 11; viewY--; } else if (viewM > 11) { viewM = 0; viewY++; }
  renderMonth();
}
$('calPrev').onclick = () => shiftMonth(-1);
$('calNext').onclick = () => shiftMonth(1);
$('calToday').onclick = () => { const p = addisParts(new Date()); viewY = +p.year; viewM = +p.month - 1; renderMonth(); };

(async () => {
  const user = await window.Betsy.requireAuth();
  if (!user) return;
  const [c, m] = await Promise.all([
    db.from('contacts').select('id,building_name,contact_name,next_action,next_action_at'),
    db.from('meetings').select('id,building_name,title,scheduled_at,location,status,contact_id')
  ]);
  contacts = c.data || []; meetings = m.data || [];
  const p = addisParts(new Date());
  viewY = +p.year; viewM = +p.month - 1;
  renderMonth();
  selectDay(todayKey());
})();
})();
