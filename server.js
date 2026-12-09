/**
 * Entry point for single-app hosting (Hostinger Node.js web apps).
 * 1. Applies pending database migrations (prisma migrate deploy; safe to run on every start).
 * 2. Starts the API, which also serves the built frontend from frontend/dist.
 * Run `npm run build` first. Docker deployments don't use this file.
 */
const { execSync } = require('child_process');
const path = require('path');

const backendDir = path.join(__dirname, 'backend');

if (process.env.SKIP_MIGRATIONS !== 'true') {
  try {
    execSync('npx prisma migrate deploy', { cwd: backendDir, stdio: 'inherit', env: process.env });
  } catch {
    console.error('Database migration failed – check DATABASE_URL. The app was not started.');
    process.exit(1);
  }
}

require(path.join(backendDir, 'dist', 'index.js'));
