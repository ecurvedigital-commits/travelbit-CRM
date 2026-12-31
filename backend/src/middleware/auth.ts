import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { RoleKey } from '@prisma/client';
import { env } from '../config/env';
import { permissionsFor, type PermissionKey } from '../config/permissions';
import { prisma } from '../lib/prisma';
import { forbidden, unauthorized } from '../lib/http';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: RoleKey;
  permissions: Set<PermissionKey>;
  partnerAgentId: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      rawBody?: Buffer;
    }
  }
}

interface AccessPayload {
  sub: string;
  role: RoleKey;
}

export function signAccessToken(user: { id: string; role: RoleKey }) {
  return jwt.sign({ sub: user.id, role: user.role } satisfies AccessPayload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.ACCESS_TOKEN_TTL as jwt.SignOptions['expiresIn'],
  });
}

/** The user with today's role and permissions, or null when the account is disabled. */
export async function loadAuthUser(id: string): Promise<AuthUser | null> {
  const user = await prisma.user.findFirst({ where: { id, isActive: true, deletedAt: null }, include: { role: true } });
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role.key,
    permissions: permissionsFor(user.role.key),
    partnerAgentId: user.partnerAgentId,
  };
}

/** Verifies the Bearer access token and re-checks the user is still active. */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw unauthorized();
    let payload: AccessPayload;
    try {
      payload = jwt.verify(token, env.JWT_ACCESS_SECRET) as AccessPayload;
    } catch {
      throw unauthorized('Session expired');
    }
    const user = await loadAuthUser(payload.sub);
    if (!user) throw unauthorized('Account disabled');
    req.user = user;
    next();
  } catch (e) {
    next(e);
  }
}

/** Passes if the user holds ANY of the listed permissions. */
export const requirePermission =
  (...perms: PermissionKey[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (perms.some((p) => req.user!.permissions.has(p))) return next();
    next(forbidden());
  };

export const can = (req: Request, p: PermissionKey) => !!req.user?.permissions.has(p);
