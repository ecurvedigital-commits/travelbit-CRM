import { execSync } from 'child_process';
import path from 'path';
import crypto from 'crypto';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import type { RoleKey } from '@prisma/client';
import type { Express } from 'express';

const root = path.resolve(__dirname, '../..');
let migrated = false;

export async function resetDatabase() {
  const { prisma } = await import('../../src/lib/prisma');
  if (!migrated) {
    execSync('npx prisma migrate deploy', { cwd: root, env: { ...process.env }, stdio: 'pipe' });
    migrated = true;
  }
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
  execSync('npx tsx prisma/seed.ts', { cwd: root, env: { ...process.env, SEED_ADMIN_PASSWORD: 'Admin@123456' }, stdio: 'pipe' });
  const { clearSettingsCache } = await import('../../src/lib/settings');
  clearSettingsCache();
}

export async function getApp(): Promise<Express> {
  const { createApp } = await import('../../src/app');
  return createApp();
}

export async function createUser(role: RoleKey, overrides: { email?: string; name?: string; partnerAgentId?: string } = {}) {
  const { prisma } = await import('../../src/lib/prisma');
  const r = await prisma.role.findUniqueOrThrow({ where: { key: role } });
  const email = overrides.email ?? `${role.toLowerCase()}-${crypto.randomBytes(3).toString('hex')}@test.local`;
  return prisma.user.create({
    data: { name: overrides.name ?? `${role} user`, email, passwordHash: await bcrypt.hash('Password@123', 4), roleId: r.id, partnerAgentId: overrides.partnerAgentId, acceptsLeads: role === 'CONSULTANT' },
  });
}

export async function login(app: Express, email: string, password = 'Password@123') {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return { token: res.body.accessToken as string, cookie: res.headers['set-cookie'] as unknown as string[] };
}

export async function createWebsiteKey() {
  const { prisma } = await import('../../src/lib/prisma');
  const key = `tbk_test_${crypto.randomBytes(8).toString('hex')}`;
  await prisma.website.create({ data: { name: 'test', domain: 'travelbitholidays.co', keyPrefix: key.slice(0, 10), apiKeyHash: crypto.createHash('sha256').update(key).digest('hex') } });
  return key;
}

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
