# FieldLead CRM

A single-page CRM for tracking building visits and sales leads in Addis Ababa.
Records are stored locally in the browser (`localStorage`) with optional cloud
sync to a private Supabase database.

## File structure

```
index.html      Markup only — links to the CSS and JS files
css/style.css   All styles, including responsive media queries
js/script.js    Core app logic: leads CRUD, filters, pagination, modal, reports
cloud.js        Supabase cloud sync (requires internet + sign-in)
README.md       This file
```

Script load order matters: `js/script.js` → Supabase CDN → `cloud.js`.
`cloud.js` depends on the app having already initialized.

## Running locally

No build step or dependencies are required.

- Easiest: open `index.html` directly in a browser.
- Or serve the folder statically, e.g. `npx serve .` or VS Code Live Server.

## Features

- Lead pipeline table with search, priority/interest/next-step filters, and pagination
- Add/edit/delete leads via modal form (only building name required)
- Follow-up due list (today / overdue highlighting)
- Daily sales report with on-screen summary and CSV exports
- JSON backup export/import
- Optional Supabase sync across devices (sign-in required)

Data lives in this browser on this device — export backups regularly.
