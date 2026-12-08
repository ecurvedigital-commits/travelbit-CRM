import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { env } from '../config/env';
import { randomToken, sha256 } from '../lib/crypto';
import { signAccessToken } from '../middleware/auth';
import { unauthorized } from '../lib/http';
import { permissionsFor, ROLE_LABELS } from '../config/permissions';

export const hashPassword = (p: string) => bcrypt.hash(p, 12);

export async function issueTokens(user: { id: string; role: { key: import('@prisma/client').RoleKey } }, meta: { ip?: string; ua?: string }, familyId?: string) {
  const refresh = randomToken(48);
  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash: sha256(refresh),
      familyId: familyId ?? crypto.randomUUID(),
      expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
      ip: meta.ip,
      userAgent: meta.ua?.slice(0, 300),
    },
  });
  return { accessToken: signAccessToken({ id: user.id, role: user.role.key }), refreshToken: refresh };
}

export async function login(email: string, password: string, meta: { ip?: string; ua?: string }) {
  const user = await prisma.user.findFirst({ where: { email: email.toLowerCase(), deletedAt: null }, include: { role: true } });
  // Compare against a dummy hash when the user is missing so timing does not reveal accounts.
  const ok = await bcrypt.compare(password, user?.passwordHash ?? '$2a$12$C6UzMDM.H6dfI/f/IKcEeO5V1bVYqVJl0E0j8T6fN2nI4J8R0V3a.');
  if (!user || !ok || !user.isActive) throw unauthorized('Invalid email or password');
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  const tokens = await issueTokens(user, meta);
  return { ...tokens, user: profile(user) };
}

/**
 * A token rotated this recently is treated as a concurrent refresh (two tabs whose access
 * tokens expired together, or a browser restoring several tabs), not as theft.
 */
const ROTATION_GRACE_MS = 30_000;

/** Rotation with reuse detection: presenting an already-rotated token revokes the whole family. */
export async function refresh(token: string | undefined, meta: { ip?: string; ua?: string }) {
  if (!token) throw unauthorized('No session');
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: { include: { role: true } } } });
  if (!row) throw unauthorized('Invalid session');
  if (row.revokedAt && row.replacedBy && Date.now() - row.revokedAt.getTime() < ROTATION_GRACE_MS) {
    // Only if the family is still alive (logout / password change revoke the whole family).
    const live = await prisma.refreshToken.findFirst({ where: { familyId: row.familyId, revokedAt: null, expiresAt: { gt: new Date() } } });
    if (live && row.user.isActive && !row.user.deletedAt) {
      const tokens = await issueTokens(row.user, meta, row.familyId);
      return { ...tokens, user: profile(row.user) };
    }
  }
  if (row.revokedAt) {
    await prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
    throw unauthorized('Session reuse detected – please sign in again');
  }
  if (row.expiresAt < new Date() || !row.user.isActive || row.user.deletedAt) throw unauthorized('Session expired');
  const tokens = await issueTokens(row.user, meta, row.familyId);
  // Conditional update: if a parallel request rotated this token first, ours still succeeds
  // (it falls inside the grace window above) instead of overwriting the other rotation.
  await prisma.refreshToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: new Date(), replacedBy: sha256(tokens.refreshToken) } });
  return { ...tokens, user: profile(row.user) };
}

export async function logout(token: string | undefined) {
  if (!token) return;
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: sha256(token) } });
  if (row) await prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
}

export function profile(user: {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  partnerAgentId: string | null;
  role: { key: import('@prisma/client').RoleKey };
}) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role.key,
    roleLabel: ROLE_LABELS[user.role.key],
    partnerAgentId: user.partnerAgentId,
    permissions: [...permissionsFor(user.role.key)],
  };
}
