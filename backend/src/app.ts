import express from 'express';
import fs from 'fs';
import path from 'path';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { env, splitList } from './config/env';
import { logger } from './lib/logger';
import { prisma } from './lib/prisma';
import { authenticate, requirePermission } from './middleware/auth';
import { errorHandler, notFoundHandler } from './middleware/error';
import { apiLimiter, webhookLimiter } from './middleware/rateLimits';
import { openapi } from './docs/openapi';
import { serialize } from './lib/money';

import authRoutes from './routes/auth.routes';
import publicRoutes from './routes/public.routes';
import webhookRoutes from './routes/webhooks.routes';
import enquiryRoutes from './routes/enquiries.routes';
import customerRoutes from './routes/customers.routes';
import catalogueRoutes from './routes/catalogue.routes';
import quotationRoutes from './routes/quotations.routes';
import bookingRoutes from './routes/bookings.routes';
import paymentRoutes from './routes/payments.routes';
import supplierRoutes from './routes/suppliers.routes';
import followUpRoutes from './routes/followups.routes';
import inboxRoutes from './routes/inbox.routes';
import agentRoutes, { portalRouter } from './routes/agents.routes';
import reviewRoutes from './routes/reviews.routes';
import dashboardRoutes from './routes/dashboard.routes';
import reportRoutes from './routes/reports.routes';
import settingsRoutes from './routes/settings.routes';
import miscRoutes from './routes/misc.routes';
import filesRoutes, { fileContentRouter } from './routes/files.routes';
import legalRoutes from './routes/legal.routes';
import automationRoutes from './routes/automations.routes';
import assistantRoutes from './routes/assistant.routes';
import { registerInternalApp } from './services/assistant/internalApi';

export function createApp() {
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY); // hops of nginx / TLS proxy in front – see env.ts
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          // connect.facebook.net + facebook.com frames: Meta's Embedded Signup popup (Settings → WhatsApp)
          // unsafe-inline: swagger-ui bootstrap; wasm-unsafe-eval: PDF.js image decoders (WebAssembly only, no eval)
          scriptSrc: ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", 'https://connect.facebook.net'],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          mediaSrc: ["'self'", 'blob:'],
          workerSrc: ["'self'", 'blob:'],
          frameSrc: ["'self'", 'https://*.facebook.com', 'https://facebook.com'],
          connectSrc: ["'self'", 'https://*.facebook.com', 'https://connect.facebook.net', 'https://graph.facebook.com'],
        },
      },
      // The Facebook login popup must be able to message back to this window.
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );
  if (env.NODE_ENV !== 'test') app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/api/health' || !!req.url?.includes('state=wa_') || !!req.url?.startsWith('/api/files/c/') } }));

  // Keep the raw body for webhook signature verification.
  const rawSaver = (req: express.Request, _res: express.Response, buf: Buffer) => {
    req.rawBody = buf;
  };
  app.use(express.json({ limit: '1mb', verify: rawSaver }));
  app.use(express.urlencoded({ extended: false, limit: '256kb', verify: rawSaver }));
  app.use(cookieParser());
  // Money is Prisma.Decimal internally; every JSON response sends plain numbers.
  app.use((_req, res, next) => {
    const original = res.json.bind(res);
    res.json = (body?: unknown) => original(serialize(body));
    next();
  });

  app.get('/api/health', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: 'ok', db: 'ok', time: new Date().toISOString() });
    } catch {
      res.status(503).json({ status: 'degraded', db: 'unreachable' });
    }
  });

  // Public (website) – own CORS allow-list; text/plain allowed for no-preflight beacons.
  const publicCors = cors({ origin: splitList(env.PUBLIC_CORS_ORIGINS), methods: ['GET', 'POST', 'OPTIONS'], allowedHeaders: ['Content-Type', 'X-Api-Key'], maxAge: 86_400 });
  app.use('/api/public', publicCors, express.text({ type: 'text/plain', limit: '64kb' }), publicRoutes);
  app.use('/api/webhooks', webhookLimiter, webhookRoutes);
  // Public legal pages linked from the Meta app (privacy policy, data deletion, terms).
  app.use(legalRoutes);

  // Staff API
  app.use('/api', cors({ origin: splitList(env.CORS_ORIGINS), credentials: true }));
  app.use('/api', apiLimiter);
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openapi, { customSiteTitle: 'TravelBit CRM API' }));
  app.get('/api/openapi.json', (_req, res) => res.json(openapi));
  app.use('/api/auth', authRoutes);

  // File content for <img>, <video> and PDF.js: the signed link stands in for the access token.
  app.use('/api/files/c', fileContentRouter);

  app.use('/api', authenticate);
  app.use('/api/portal', portalRouter);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/enquiries', enquiryRoutes);
  app.use('/api/customers', customerRoutes);
  app.use('/api/catalogue', catalogueRoutes);
  app.use('/api/quotations', quotationRoutes);
  app.use('/api/bookings', bookingRoutes);
  app.use('/api/accounts', paymentRoutes);
  app.use('/api/suppliers', supplierRoutes);
  app.use('/api/follow-ups', followUpRoutes);
  app.use('/api/inbox', inboxRoutes);
  app.use('/api/automations', automationRoutes);
  app.use('/api/assistant', assistantRoutes);
  app.use('/api/marketplace', agentRoutes);
  app.use('/api/reviews', reviewRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/files', requirePermission('dashboard.read'), filesRoutes);
  app.use('/api', requirePermission('dashboard.read', 'agent.portal'), miscRoutes);

  app.use('/api', notFoundHandler);
  serveFrontend(app);
  app.use(errorHandler);
  registerInternalApp(app); // the CRM assistant calls the API through this same app
  return app;
}

/**
 * Single-app hosting (e.g. Hostinger Node.js web apps): when the built SPA exists, Express
 * serves it on the same origin as the API, which the same-site refresh cookie requires.
 * In Docker the SPA is served by nginx instead, and the folder is simply absent.
 */
function serveFrontend(app: express.Express) {
  const dir = path.resolve(env.STATIC_DIR || path.join(__dirname, '../../frontend/dist'));
  const indexFile = path.join(dir, 'index.html');
  if (env.NODE_ENV === 'test' || !fs.existsSync(indexFile)) return;
  logger.info(`Serving frontend from ${dir}`);
  // Hashed bundles never change, so they can be cached for a year.
  app.use('/assets', express.static(path.join(dir, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
  app.use(express.static(dir, { index: false, maxAge: '1h' }));
  // SPA fallback: every other GET page loads index.html; the client router takes over.
  app.get(/^\/(?!api\/|socket\.io\/).*/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexFile);
  });
}
