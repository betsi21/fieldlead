# FieldLead CRM (Betselot FieldDesk)

A multi-page CRM for tracking building visits, sales leads, calls, and
meetings in Addis Ababa. Records are stored locally in the browser
(`localStorage`) with optional cloud sync to a private Supabase database.
Deployed on Vercel, connected to GitHub.

## File structure

```
index.html              Main dashboard (landing page)
field-leads.html        Field Lead Collection app (pipeline, reports, sync)
calls.html              Call Management (placeholder — later stage)
meetings.html           Meetings & Visits (placeholder — later stage)
css/style.css           All styles, including responsive media queries
javascript/script.js    Lead app logic: CRUD, filters, pagination, modal, reports
javascript/cloud.js     Supabase cloud sync (loaded only on field-leads.html)
README.md               This file
```

All pages share the same top navigation: Dashboard · Field Leads · Calls ·
Meetings & Visits. The active page is highlighted.

Script load order on `field-leads.html` matters:
`javascript/script.js` → Supabase CDN → `javascript/cloud.js`.
`cloud.js` requires `#leadModal` and `.footer`, so it is intentionally not
loaded on the other pages.

## Running locally

No build step or dependencies are required.

- Easiest: open `index.html` directly in a browser.
- Or serve the folder statically, e.g. `npx serve .` or VS Code Live Server.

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
