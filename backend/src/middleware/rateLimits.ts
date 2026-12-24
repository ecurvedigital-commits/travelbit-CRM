import rateLimit from 'express-rate-limit';
import { isInternalRequest } from '../services/assistant/internalApi';

const isTest = process.env.NODE_ENV === 'test';
const json = (message: string) => ({ error: { message } });

export const apiLimiter = rateLimit({
  windowMs: 60_000,
  limit: isTest ? 10_000 : 600,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  // the CRM assistant's own loopback calls (still authenticated as the user) – see assistant/internalApi.ts
  skip: (req) => isInternalRequest(req.headers),
  message: json('Too many requests'),
});

export const loginLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: isTest ? 10_000 : 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: json('Too many login attempts. Try again in 15 minutes.'),
});

/** Public website enquiry endpoint: per-IP limit. */
export const publicEnquiryLimiter = rateLimit({
  windowMs: 10 * 60_000,
  limit: isTest ? 10_000 : 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: json('Too many submissions. Please call 1800-8890-379 or WhatsApp us.'),
});

export const webhookLimiter = rateLimit({ windowMs: 60_000, limit: isTest ? 10_000 : 1200, standardHeaders: 'draft-7', legacyHeaders: false });
