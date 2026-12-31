/* Betsy's CRM — Meetings & Visits (minimal viewer).
   Load AFTER supabase CDN + javascript/db.js.
   Lists meetings from public.meetings; ?meeting=<id> opens the detail modal. */
(() => {
const db = window.Betsy && window.Betsy.db;
if (!db) { document.getElementById('meetingList').innerHTML = '<div class="empty">Supabase failed to load.</div>'; return; }
const esc = window.Betsy.esc, $ = id => document.getElementById(id);

const TZ = 'Africa/Addis_Ababa';
const addisFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
function addisParts(d) { const p = {}; addisFmt.formatToParts(d).forEach(x => { if (x.type !== 'literal') p[x.type] = x.value; }); return p; }
function fmtDT(v) {
  const d = v ? new Date(v) : null; if (!d || isNaN(d)) return 'Not scheduled';
  const p = addisParts(d);
  return d.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) +
    ' · ' + `${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}

let meetings = [], contacts = [];
const STATUS_LABEL = { scheduled: 'Scheduled', completed: 'Completed', cancelled: 'Cancelled', no_show: 'No show' };

function renderList() {
  const sorted = [...meetings].sort((a, b) => new Date(a.scheduled_at || 8640000000000000) - new Date(b.scheduled_at || 8640000000000000));
  $('meetingCount').textContent = `${meetings.length} meeting${meetings.length === 1 ? '' : 's'}`;
  $('meetingList').innerHTML = sorted.length ? sorted.map(m => {
    const c = contacts.find(x => x.id === m.contact_id);
    return `<button class="activity-item cal-link" data-meeting="${esc(m.id)}" style="width:100%;text-align:left;background:none;border:1px solid var(--line)">
      <div class="activity-time">${m.scheduled_at ? esc(fmtDT(m.scheduled_at)) : '—'}</div>
      <div class="activity-main"><strong>${esc(m.building_name)}</strong>${m.title ? ' · ' + esc(m.title) : ''}
      <div class="queue-sub"><span class="cal-tag meeting">Meeting</span> ${esc(STATUS_LABEL[m.status] || m.status || 'scheduled')}${m.location ? ' · ' + esc(m.location) : ''}${c && c.contact_name ? ' · ' + esc(c.contact_name) : ''}</div></div>
      <span class="icon-btn">Open →</span>
    </button>`;
  }).join('') : '<div class="empty">No meetings recorded yet. Meetings booked during calls appear here.</div>';
}

function openMeeting(id) {
  const m = meetings.find(x => x.id === id); if (!m) return;
  const c = contacts.find(x => x.id === m.contact_id);
  $('meetingModalTitle').textContent = m.building_name || 'Meeting';
  $('meetingDetail').innerHTML = `<div class="form-grid">
    <div class="field"><label>Building</label><div>${esc(m.building_name || '—')}</div></div>
    <div class="field"><label>Title</label><div>${esc(m.title || '—')}</div></div>
    <div class="field"><label>Scheduled</label><div>${esc(fmtDT(m.scheduled_at))}</div></div>
    <div class="field"><label>Location</label><div>${esc(m.location || '—')}</div></div>
    <div class="field"><label>Status</label><div>${esc(STATUS_LABEL[m.status] || m.status || '—')}</div></div>
    <div class="field"><label>Contact</label><div>${c ? esc([c.contact_name, c.phone].filter(Boolean).join(' · ') || c.building_name) : '—'}</div></div>
    ${m.notes ? `<div class="field full"><label>Notes</label><div>${esc(m.notes)}</div></div>` : ''}
    ${c ? `<div class="field full"><a class="btn soft" href="calls.html?contact=${esc(c.id)}" style="display:inline-block;text-decoration:none">Open contact call workspace →</a></div>` : ''}
  </div>`;
  $('meetingModal').classList.remove('hidden');
}

$('meetingList').addEventListener('click', e => {
  const b = e.target.closest('[data-meeting]'); if (b) openMeeting(b.dataset.meeting);
});
$('closeMeetingModal').onclick = () => $('meetingModal').classList.add('hidden');
$('meetingModal').addEventListener('click', e => { if (e.target === $('meetingModal')) $('meetingModal').classList.add('hidden'); });

(async () => {
  const user = await window.Betsy.requireAuth();
  if (!user) { $('meetingList').innerHTML = '<div class="empty">Sign in to view meetings.</div>'; return; }
  const [m, c] = await Promise.all([
    db.from('meetings').select('*').order('scheduled_at', { ascending: true }),
    db.from('contacts').select('id,building_name,contact_name,phone')
  ]);
  meetings = m.data || []; contacts = c.data || [];
  renderList();
  const mid = new URLSearchParams(location.search).get('meeting');
  if (mid && meetings.some(x => x.id === mid)) openMeeting(mid);
})();
})();
