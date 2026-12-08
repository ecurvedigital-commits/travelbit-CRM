import type { Server as HttpServer } from 'http';
import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { logger } from './logger';
import { prisma } from './prisma';

let io: Server | null = null;

interface AccessPayload {
  sub: string;
  role: string;
}

export function initSocket(server: HttpServer, origins: string[]) {
  io = new Server(server, { cors: { origin: origins, credentials: true }, path: '/socket.io' });
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token as string | undefined;
    if (!token) return next(new Error('unauthorized'));
    let payload: AccessPayload;
    try {
      payload = jwt.verify(token, process.env.JWT_ACCESS_SECRET as string) as AccessPayload;
    } catch {
      return next(new Error('unauthorized'));
    }
    try {
      // Same check as the REST authenticate(): a disabled or deleted account gets no live feed,
      // and the room is chosen from the current role, not the one baked into the token.
      const user = await prisma.user.findFirst({ where: { id: payload.sub, isActive: true, deletedAt: null }, select: { id: true, role: { select: { key: true } } } });
      if (!user) return next(new Error('unauthorized'));
      socket.data.userId = user.id;
      socket.data.role = user.role.key;
      next();
    } catch (e) {
      logger.error({ err: e }, 'socket auth failed');
      next(new Error('server error'));
    }
  });
  io.on('connection', (socket) => {
    socket.join(`user:${socket.data.userId}`);
    socket.join(`role:${socket.data.role}`);
    if (socket.data.role !== 'PARTNER_AGENT') socket.join('staff');
    logger.debug({ userId: socket.data.userId }, 'socket connected');
  });
  return io;
}

export const emitToUser = (userId: string, event: string, payload: unknown) => io?.to(`user:${userId}`).emit(event, payload);
/** Drops a user's open live connections (deactivated, role changed, password reset). */
export const disconnectUser = (userId: string) => io?.in(`user:${userId}`).disconnectSockets(true);
export const emitToStaff =(event: string, payload: unknown) => io?.to('staff').emit(event, payload);
