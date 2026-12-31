# Deployment

## Option A – Docker Compose (single server)

You need a Linux VPS with Docker 24 or later, at least 2 GB of RAM, and a domain such as `crm.travelbitholidays.co` pointed at the server.

```bash
git clone <repo> travelbit-crm && cd travelbit-crm
cp .env.docker.example .env
# fill every value in .env (see "Secrets" below)
docker compose up -d --build
docker compose exec api npm run db:seed     # once: roles, base catalogue, first Super Admin
```

The seed prints a website API key **once**. Copy it, or generate a new one later under Settings → Website API keys.

The stack is:

- **db** (PostgreSQL 17, volume `pgdata`)
- **api** (Express; runs `prisma migrate deploy` on start; uploads are stored in volume `storage`)
- **web** (nginx serving the SPA and proxying `/api` and `/socket.io`). It listens on `WEB_PORT`, default 8080.

### TLS

Put a TLS terminator in front of `web`. With Caddy, for example:

```
crm.travelbitholidays.co {
  reverse_proxy localhost:8080
}
```

Alternatively, use nginx with certbot, or a cloud load balancer. `APP_URL` and `API_URL` must be the public `https://` URL. The refresh cookie is `Secure` in production, so plain HTTP logins will fail.

Set `TRUST_PROXY` to the number of proxies in front of the API: `2` for a TLS proxy in front of the bundled nginx (the setup above, and the value in `.env.docker.example`), `1` if nginx faces the internet directly. Rate limits (login lockout, website form) key on the client IP this setting yields. Too low, and every visitor shares one IP, so one person's failed logins lock out all staff. Too high, and clients can fake their IP.

`TZ` defaults to `Asia/Kolkata`. Day boundaries ("today's follow-ups", dashboard, date filters) use it.

### Secrets

| Variable | How to generate | Note |
|---|---|---|
| POSTGRES_PASSWORD | a long random string | |
| JWT_ACCESS_SECRET, JWT_REFRESH_SECRET | `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` | Must differ from each other. |
| ENCRYPTION_KEY | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` | **Back this up offline.** It encrypts integration credentials, traveller ID numbers and ID-proof files. Losing it makes those unreadable. Changing it requires re-entering integration credentials. |
| SEED_ADMIN_PASSWORD | at least 10 characters, with a letter and a digit | Change it after first login (Account page). |

Never commit `.env`. The repo's `.gitignore` already excludes it.

### Updates

```bash
git pull
docker compose up -d --build     # migrations run automatically on api start
```

### File previews

The API image includes LibreOffice and ffmpeg for the file viewer. Word and PowerPoint files are converted one at a time; each takes some seconds and a few hundred MB of RAM. Converted previews are kept in `storage/preview-cache` and removed after a week without use, so that folder needs no backup.

To scan uploads for viruses, run a ClamAV daemon next to the API and set `CLAMAV_HOST`. While it is set but not reachable, uploads are refused.

A proxy in front of nginx must allow request bodies of at least 60 MB.

### Backups

```bash
# database (daily cron)
docker compose exec -T db pg_dump -U travelbit -Fc travelbit_crm > backup_$(date +%F).dump
# uploaded documents
docker run --rm -v travelbit-crm_storage:/s -v $PWD:/b alpine tar czf /b/storage_$(date +%F).tgz -C /s .
```

Restore with `pg_restore -c -d travelbit_crm`. Keep ENCRYPTION_KEY with the backups, but stored separately from them.

For Hostinger (Business plan) single-app hosting, see [HOSTINGER.md](HOSTINGER.md).

## Option B – managed services

- **Database.** Any PostgreSQL 14 or later (AWS RDS, Supabase, Neon, DigitalOcean). Set `DATABASE_URL`.
- **API.** Node 20 or later.
  - Build: `npm ci && npx prisma generate && npm run build`.
  - Start: `npx prisma migrate deploy && node dist/index.js`.
  - Needs a persistent disk for `UPLOAD_DIR`, or mount object storage at that path.
  - Optional: install LibreOffice (Writer, Impress) and ffmpeg for exact Office previews and AVI/WMA playback.
  - Run **one** instance: background jobs (SLA alerts, follow-up reminders, quote expiry, payment reminders) run in-process. To run more instances, set `JOBS_ENABLED=false` on all but one.
- **Frontend.** `npm ci && npm run build` produces static files in `frontend/dist`. Serve them from any static host with an SPA fallback to `index.html`, and proxy `/api` and `/socket.io` to the API on the same origin (see `frontend/nginx.conf`). The refresh cookie is same-site, so serving the API on a different domain is not supported without changes.

## After the first deploy – checklist

1. Log in as the seeded Super Admin and change the password.
2. **Settings → Company.** Check the legal name, GSTIN, address, bank details and toll-free number. They print on every PDF.
3. Upload the logo: `frontend/public/img/travelbit-logo.png` and `backend/assets/travelbit-logo.png`, then rebuild.
4. **Settings → Users & roles.** Create staff accounts and set destination specialities.
5. **Settings → Yatra seasons.** Enter this year's officially announced Kedarnath, Badrinath, Gangotri and Yamunotri opening and closing dates.
6. **Packages.** Review the seeded package list. Starting prices were copied from the website and are marked *unconfirmed*: confirm each one, and fill the price matrix, before quoting.
7. **Settings → Integrations.** For each provider: enter credentials, **Verify**, then configure the provider's webhook URL (listed on the card). Status shows Connected only after a successful verification.
8. **Settings → Website API keys.** Generate a key and install the snippet on the website (docs/WEBSITE_INTEGRATION.md). Check **Settings → Website forms** for incoming submissions.
9. Optional: **Settings → Campaigns**. Add campaigns with their spend to get cost-per-lead reports.

## Demo data

`npm run db:seed:demo` loads clearly labelled sample data: staff emails end in `@demo.travelbit.local` and customers are tagged `DEMO`. It refuses to run with `NODE_ENV=production`. Remove it with `npm run db:seed:demo -- --remove`.
