# Deploying on Hostinger (Business plan, Node.js web app)

The CRM runs as **one** Node.js web app: the API also serves the built frontend, so the
login cookie and `/api` calls stay on one domain. The Business plan has no PostgreSQL,
so the database is a managed PostgreSQL (Neon, Mumbai region, works well).

## 1. Database (Neon)

1. Create a project at neon.tech, region **AWS Asia Pacific (Mumbai)**.
2. Copy the **direct** connection string (not "pooled"), e.g.
   `postgresql://user:pass@ep-xxx.ap-south-1.aws.neon.tech/neondb?sslmode=require`.
3. From your PC, in `backend/`, put that string in `.env` as `DATABASE_URL`, then run once:
   ```
   npx prisma migrate deploy
   npm run db:seed
   ```
   Copy the website API key the seed prints (shown once). Set `SEED_ADMIN_EMAIL` /
   `SEED_ADMIN_PASSWORD` in `.env` before seeding: they become the first Super Admin.
4. Put `DATABASE_URL` in `backend/.env` back to the local database afterwards.

## 2. Create the web app

hPanel → **Websites → Create site → Web app (Node.js)** → **Import from GitHub** →
repository `travelbit-CRM`, branch `main`.

| Field | Value |
|---|---|
| Framework | Express (or Other) |
| Node.js version | 20 or 22 |
| Root directory | `/` (repository root) |
| Build command | `npm run build` |
| Start command / entry file | `npm start` (entry file: `server.js`) |
| Output directory | leave empty |

`npm start` runs `server.js`: it applies pending migrations, then starts the app.

## 3. Environment variables

Add these in the web app's settings before the first deploy:

```
NODE_ENV=production
DATABASE_URL=<Neon direct connection string>
APP_URL=https://crm.your-domain
API_URL=https://crm.your-domain
CORS_ORIGINS=https://crm.your-domain
PUBLIC_CORS_ORIGINS=https://travelbitholidays.co,https://www.travelbitholidays.co
JWT_ACCESS_SECRET=<random, 96 hex chars>
JWT_REFRESH_SECRET=<different random, 96 hex chars>
ENCRYPTION_KEY=<random, 64 hex chars>
UPLOAD_DIR=/home/<hosting-user>/travelbit-storage
TRUST_PROXY=1
TZ=Asia/Kolkata
JOBS_ENABLED=true
```

- Generate secrets: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`
  (use `randomBytes(32)` for `ENCRYPTION_KEY`). **Back up `ENCRYPTION_KEY` separately**:
  without it, integration credentials, ID numbers and ID-proof files cannot be read.
- Do not set `PORT`; Hostinger provides it.
- `UPLOAD_DIR` must be **outside** the app folder, or a redeploy can delete uploaded documents.
- File previews work without extra programs. LibreOffice and ffmpeg cannot be installed on this
  plan, so Word and PowerPoint files show a simplified preview, and AVI and WMA files can
  only be downloaded.

## 4. Domain and SSL

Connect a domain or subdomain (e.g. `crm.travelbitholidays.co`) to the web app and enable
SSL. Login needs https (the refresh cookie is `Secure` in production).

## 5. Check

- `https://crm.your-domain/api/health` → `{"status":"ok","db":"ok"}`
- Log in, change the admin password, then follow the checklist in `DEPLOYMENT.md`.
- Webhooks: `https://crm.your-domain/api/webhooks/whatsapp` and `/api/webhooks/meta-leads`.
- Website snippet: `data-endpoint="https://crm.your-domain/api/public/enquiries"`.

## Updates

Push to `main`, then redeploy from hPanel (or enable auto-deploy). Migrations run on start.

## Limits to watch on shared hosting

- The plan's CPU/RAM is shared with your other sites: watch resource usage.
- If the app is idled when nobody uses it, background jobs (reminders, SLA alerts) pause.
- If WebSockets are blocked, live updates fall back to polling (slower, still works).

If any of these is a problem, move to a Hostinger VPS and use Docker (`DEPLOYMENT.md`, Option A).
