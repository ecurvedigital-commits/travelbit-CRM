import { Router, type CookieOptions, type Response } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ah, badRequest } from '../lib/http';
import { validate } from '../middleware/validate';
import { authenticate } from '../middleware/auth';
import { loginLimiter } from '../middleware/rateLimits';
import * as auth from '../services/auth.service';
import { prisma } from '../lib/prisma';
import { isProd, env } from '../config/env';
import { audit } from '../lib/audit';

const r = Router();
const COOKIE = 'tb_rt';
const cookieOpts: CookieOptions = {
  httpOnly: true,
  secure: isProd,
  sameSite: 'strict',
  path: '/api/auth',
  maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
};
const setCookie = (res: Response, token: string) => res.cookie(COOKIE, token, cookieOpts);
const meta = (req: import('express').Request) => ({ ip: req.ip, ua: req.headers['user-agent'] });

const loginSchema = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) });

r.post(
  '/login',
  loginLimiter,
  validate(loginSchema),
  ah(async (req, res) => {
    const out = await auth.login(req.body.email, req.body.password, meta(req));
    setCookie(res, out.refreshToken);
    res.json({ accessToken: out.accessToken, user: out.user });
  }),
);

r.post(
  '/refresh',
  ah(async (req, res) => {
    try {
      const out = await auth.refresh(req.cookies?.[COOKIE], meta(req));
      setCookie(res, out.refreshToken);
      res.json({ accessToken: out.accessToken, user: out.user });
    } catch (e) {
      res.clearCookie(COOKIE, { ...cookieOpts, maxAge: undefined });
      throw e;
    }
  }),
);

r.post(
  '/logout',
  ah(async (req, res) => {
    await auth.logout(req.cookies?.[COOKIE]);
    res.clearCookie(COOKIE, { ...cookieOpts, maxAge: undefined });
    res.json({ ok: true });
  }),
);

r.get(
  '/me',
  authenticate,
  ah(async (req, res) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, include: { role: true } });
    res.json({ user: auth.profile(user) });
  }),
);

const pwSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z
    .string()
    .min(10, 'Use at least 10 characters')
    .regex(/[A-Za-z]/, 'Include a letter')
    .regex(/\d/, 'Include a number'),
});

r.post(
  '/change-password',
  authenticate,
  validate(pwSchema),
  ah(async (req, res) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
    if (!(await bcrypt.compare(req.body.currentPassword, user.passwordHash))) throw badRequest('Current password is incorrect');
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await auth.hashPassword(req.body.newPassword) } });
    await prisma.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await audit(req, 'PASSWORD_CHANGED', 'User', user.id);
    res.json({ ok: true });
  }),
);

export default r;
