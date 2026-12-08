# TravelBit Holidays CRM

This is the sales and operations CRM for [travelbitholidays.co](https://travelbitholidays.co). It covers every step from a website, WhatsApp or phone enquiry, through quotation, booking, payments, vouchers and the trip itself, to post-trip feedback.

```
backend/   Express + TypeScript + Prisma (PostgreSQL) REST API, Socket.IO, PDF generation, background jobs
frontend/  React 18 + Vite + Tailwind SPA (brand: saffron #FEA116 · forest #08342C · navy #0F172B · mint #DCECE5)
docs/      API.md · DEPLOYMENT.md · WEBSITE_INTEGRATION.md · website-snippet/tb-crm.js
```

## Modules

| Module | What it does |
|---|---|
| Dashboard | Leads, conversion, revenue, collections, source mix, funnel, today's follow-ups, departures, consultant leaderboard, Char Dham season status. |
| Enquiries | Filterable list (saved filters, bulk assign, CSV/Excel export), duplicate detection and merge, auto-assignment (round robin or destination specialist), first-response SLA alerts. |
| Pipeline | Kanban drag and drop through New → Contacted → Requirement gathered → Quote sent → Negotiation → Advance pending → Booked, plus Lost, Not interested and Invalid (Lost requires a reason). |
| Enquiry 360° | Timeline, WhatsApp/email thread, quotations with side-by-side compare, follow-ups, partner quotes, documents. |
| Packages | Itinerary builder (day-wise), price matrix by hotel tier and departure city, inclusions and exclusions. |
| Quotations | Live pricing (GST, TCS for international trips, discount approval above a limit), versioned revisions, branded PDF, tracked share link, accept and convert to booking. |
| Partner marketplace | Share an anonymised requirement with up to 3 partner agents, collect quotes in their portal, rate them, and sell the chosen one with your margin. |
| Bookings and operations | Status flow, travellers, services and suppliers (creating payables), vouchers, departure manifest, slab-based cancellation with an automatic refund entry. |
| Accounts | Payments and receipts, Razorpay payment links, GST invoices (CGST+SGST or IGST), refunds, supplier payables, outstanding balances. |
| Follow-ups | Today, overdue, upcoming and completed; reschedule history; reminders. |
| Inbox | WhatsApp-first shared inbox with templates. A message that was not delivered is shown as NOT sent, with a manual-send link. |
| Customers | Profile, travellers with encrypted ID numbers (each reveal is audited), trip history. |
| Reviews | Automatic post-trip feedback link; ratings of 3 or below are flagged for resolution. |
| Reports | 14 reports plus a Google Ads offline-conversion CSV; every report exports to CSV, Excel and PDF. |
| Settings | Company, tax, numbering, sales rules, cancellation slabs, users and roles, templates, website forms, API keys, integrations (verified status), campaigns, yatra seasons, lookups, audit log, webhook log. |

Six staff roles have their own permissions: Super Admin, Admin, Sales Manager, Consultant, Operations and Accounts. A seventh role, Partner Agent, can only use the restricted partner portal.

## Run locally (no Docker needed)

Requirements: Node 20 or later.

```bash
# 1. API
cd backend
cp .env.example .env              # edit SEED_ADMIN_PASSWORD; generate real secrets for anything beyond local use
npm install
npm run db:local                  # terminal 1 – embedded PostgreSQL 17 on :5433 (leave running)
npx prisma migrate deploy         # terminal 2
npm run db:seed                   # roles, catalogue, form registry, templates, first Super Admin
npm run db:seed:demo              # OPTIONAL demo data (labelled; remove with -- --remove)
npm run dev                       # API on http://localhost:4000  (docs at /api/docs)

# 2. Frontend
cd ../frontend
npm install
npm run dev                       # http://localhost:5173 (proxies /api and /socket.io to :4000)
```

Sign in with `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` from `backend/.env`. Demo staff accounts (`…@demo.travelbit.local`) use the password `Demo@12345`. They exist only if you loaded the demo seed.

If you already run PostgreSQL yourself, skip `db:local` and point `DATABASE_URL` at your server.

## Tests

```bash
cd backend
npm run db:local          # integration tests use the travelbit_crm_test database on :5433
npm test                  # unit (pricing, form mapping, security) + API integration tests
npm run typecheck
cd ../frontend && npm run build    # type-check + production build
```

## Production

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): Docker Compose (`docker compose up -d --build`), TLS, backups and the post-deploy checklist.

## Integrations

None are pre-connected. Each needs credentials entered under **Settings → Integrations** and a successful **Verify** before it shows as Connected.

| Provider | Needed from TravelBit |
|---|---|
| WhatsApp Cloud API (Meta) | Phone number ID, WABA ID, permanent access token, app secret, webhook verify token, and approved message templates for messages outside the 24-hour window. |
| Email (SMTP) | Host, port, user, password, from-address. |
| Razorpay | Key ID, key secret, webhook secret. |
| IVR / toll-free | Provider name and a shared secret; the provider must be able to POST signed webhooks. |
| Google reCAPTCHA v3 | Site key and secret key. |
| Google Ads | Customer ID and conversion action name (the GCLID CSV is uploaded manually). |
| Meta Lead Ads | Page ID, page access token, app secret, verify token. |

Until an integration is connected, the CRM never claims a message was sent. The user gets a one-click `wa.me` or `mailto:` link and marks the item as sent manually.

## Security

- **Sessions.** Access tokens are short-lived and held in memory. Refresh tokens rotate and are stored in an httpOnly SameSite=strict cookie.
- **Passwords.** Hashed with bcrypt; login is rate limited.
- **Access control.** RBAC on every route, plus per-consultant data scoping.
- **Encryption at rest.** AES-256-GCM protects integration credentials, traveller ID numbers and ID-proof uploads.
- **Webhooks.** Verified by HMAC signature and processed idempotently.
- **Public endpoint.** Protected by an API key, a CORS allow-list, honeypots, a rate limit and optional reCAPTCHA.
- **Audit log.** Covers money movements, settings changes, exports and sensitive reveals.
- **Hardening.** Helmet headers, zod validation on every input, upload type and size limits.
- **Secrets.** None in the frontend bundle; `.env` files are git-ignored.

## Logo

Place the official logo file at `frontend/public/img/travelbit-logo.png` and `backend/assets/travelbit-logo.png`. Until it is there, the CRM uses a drawn placeholder mark and the PDFs print the company name.
