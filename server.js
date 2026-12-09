/**
 * Entry point for single-app hosting (Hostinger Node.js web apps).
 * Hosting runners may load this file with require() and may pass PORT as a socket path;
 * both are handled (the backend reads PORT as a number or a path).
 *
 * 1. Applies pending database migrations with the local Prisma CLI (no npx, so it works
 *    even when npm is not on the runner's PATH). A failure is logged but does not stop the
 *    app: the database is usually already up to date, and a crash would only show a 503.
 * 2. Starts the API, which also serves the built frontend from frontend/dist.
 * Run `npm run build` first. Docker deployments don't use this file.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const backendDir = path.join(__dirname, 'backend');
const entry = path.join(backendDir, 'dist', 'index.js');

function log(msg) {
  console.log(`[server.js] ${new Date().toISOString()} ${msg}`);
}

if (!fs.existsSync(entry)) {
  console.error(`[server.js] ${entry} not found: the build did not run or failed. Build command must be "npm run build".`);
  process.exit(1);
}

if (process.env.SKIP_MIGRATIONS !== 'true') {
  const prismaCli = path.join(backendDir, 'node_modules', 'prisma', 'build', 'index.js');
  if (!fs.existsSync(prismaCli)) {
    log('Prisma CLI not found, skipping migrations.');
  } else {
    try {
      log('Applying database migrations...');
      execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], { cwd: backendDir, stdio: 'inherit', env: process.env, timeout: 90_000 });
      log('Migrations done.');
    } catch (e) {
      console.error(`[server.js] Migration step failed (${e.message}). Starting anyway; check DATABASE_URL if the app cannot reach the database.`);
    }
  }
}

log(`Starting app (PORT=${process.env.PORT || '4000'}, NODE_ENV=${process.env.NODE_ENV || 'development'})`);
require(entry);
