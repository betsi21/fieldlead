# Betsy's CRM (Betselot FieldDesk)

A multi-page CRM for tracking building visits, sales leads, calls, and
meetings in Addis Ababa. Records are stored locally in the browser
(`localStorage`) with optional cloud sync to a private Supabase database.
Deployed on Vercel, connected to GitHub.

## File structure

```
index.html              Main dashboard (landing page)
field-leads.html        Field Lead Collection app (pipeline, reports, sync)
calls.html              Call Management (daily queue, call workspace, reports)
calendar.html           Calendar (scheduled calls, follow-ups, meetings)
meetings.html           Meetings & Visits (list + detail view)
login.html              Sign-in page (Supabase Auth, session per tab)
css/style.css           All styles, including responsive media queries
javascript/script.js    Lead app logic: CRUD, filters, pagination, modal, reports
javascript/cloud.js     Supabase cloud sync (loaded only on field-leads.html)
README.md               This file
```

All pages share the same top navigation: Dashboard · Field Leads · Calls ·
Calendar · Meetings & Visits · Sign out. The active page is highlighted.
All dates use the Africa/Addis_Ababa calendar (UTC+3).

Script load order on `field-leads.html` matters:
`javascript/script.js` → Supabase CDN → `javascript/cloud.js`.
`cloud.js` requires `#leadModal` and `.footer`, so it is intentionally not
loaded on the other pages.

## Running locally

No build step or dependencies are required.

- Easiest: open `index.html` directly in a browser.
- Or serve the folder statically, e.g. `npx serve .` or VS Code Live Server.

## Stage 2 — Calls Management

`calls.html` is a full calling module backed by Supabase (not localStorage):

- **Unified calling queue** — contacts from the boss's list, your research,
  Field Leads (synced directly from the Supabase `leads` table, deduped by
  lead id → phone → building+contact, with the raw lead snapshot preserved
  in `contacts.extra`) and manual entries. Contacts become "call-owned"
  after their first logged call — lead sync then only refreshes the
  snapshot, never overwrites call data. Leads with next step "Wait for
  them to call" get status `waiting_inbound` and never enter the queue.
- **Import** — CSV, Excel (.xlsx via SheetJS CDN), pasted rows, or a
  published Google Sheets CSV link. Duplicates merge by phone number first,
  then building + contact name; every record keeps its source.
- **Daily queue** — ordered: scheduled callbacks → high priority →
  follow-ups due → new contacts → unanswered retries → field verification.
- **Call logging** — every attempt saved individually with 12 outcomes,
  outcome-specific fields (receptionist info, callback date, system name,
  refusal reason, referral, meeting details), manual priority, meaningful-
  conversation and decision-maker flags. Referrals create linked contacts;
  meeting bookings create linked `meetings` records for the next stage.
- **Retry engine** — 3 attempts day 1, 3 more after 3 days, 3 more after
  another 3 days (suggested times 09:30 / 13:00 / 16:30), then a field-
  verification task instead of disqualification. Requested callbacks are
  scheduled callbacks, never retries. "Return to queue" resets the cycle.
- **Targets & metrics** — configurable daily targets (default 15 attempts,
  max 20, 3 meaningful conversations) stored in `app_settings` +
  localStorage; today's progress and metrics shown on the page.
- **Call Script** — private Supabase Storage bucket `crm-files`; PDF
  upload/replace, signed-URL view and download. Requires sign-in.
- **Reports** — daily / weekly (preset range) / custom range, on-screen
  table, print-to-PDF, Telegram share link, clipboard copy.

### One-time setup required

1. **Database**: run `supabase/migrations/001_calls_module.sql` in the
   Supabase Dashboard → SQL Editor. It creates `contacts`, `call_attempts`,
   `meetings`, `app_settings`, RLS policies and the private `crm-files`
   storage bucket. Until then the Calls page shows a setup notice.
2. **Auth model**: policies allow *all authenticated users* full access —
   intended for the boss + co-operators. Restrict further only if needed.
3. **Google Sheets**: no API keys are used. Either paste rows copied from
   Sheets, or publish the sheet to the web (File → Share → Publish to web →
   CSV) and paste the `…/export?format=csv` link. Direct Sheets API access
   would require a service account, which cannot live in frontend code.

## Features (current stage)

- Shared navigation across all four pages; dashboard is the landing page
- Dashboard with placeholder stat cards (buildings, calls, follow-ups,
  meetings — populated in a later stage)
- Field leads: pipeline table with search/filters/pagination, add/edit/
  view/delete with undo, follow-up due list
- Daily sales report with on-screen summary and CSV exports
- JSON backup export/import
- Supabase sync across devices (sign-in required, field-leads page only)

Data lives in this browser on this device — export backups regularly.
