import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** A port number, or a socket/pipe path: some hosting runners (Hostinger web apps) pass a path. */
  PORT: z
    .string()
    .default('4000')
    .transform((v): number | string => (/^\d+$/.test(v.trim()) ? Number(v) : v)),
  APP_URL: z.string().default('http://localhost:5173'),
  API_URL: z.string().default('http://localhost:4000'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  PUBLIC_CORS_ORIGINS: z.string().default('https://travelbitholidays.co,https://www.travelbitholidays.co,https://travelbitholidays.co.in,https://www.travelbitholidays.co.in'),
  DATABASE_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(30),
  ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be 64 hex chars (32 bytes)'),
  UPLOAD_DIR: z.string().default('./storage'),
  /** Largest document upload. A proxy in front must allow it too (nginx client_max_body_size). */
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(500).default(50),
  /** Optional programs for previews; found on the PATH when not set. */
  SOFFICE_PATH: z.string().optional(),
  FFMPEG_PATH: z.string().optional(),
  /** ClamAV daemon that checks every upload. Not set = no virus scan. */
  CLAMAV_HOST: z.string().optional(),
  CLAMAV_PORT: z.coerce.number().default(3310),
  /** Built frontend to serve from the API (single-app hosting). Default: ../frontend/dist when it exists. */
  STATIC_DIR: z.string().optional(),
  JOBS_ENABLED: z
    .string()
    .default('true')
    .transform((v) => v === 'true'),
  WHATSAPP_VERIFY_TOKEN: z.string().optional(),
  /**
   * Number of reverse proxies in front of the API (Express "trust proxy"). It decides which
   * X-Forwarded-For entry is the client IP that the rate limits key on.
   * 1 = nginx only (default); 2 = TLS proxy (Caddy / load balancer) → nginx → API.
   * Too low: every visitor shares the proxy's IP. Too high: clients can spoof their IP.
   */
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(1),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  throw new Error('Invalid environment configuration – see .env.example');
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';
export const splitList = (v: string) =>
  v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
