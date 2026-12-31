import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '@prisma/client';
import { MulterError } from 'multer';
import { HttpError } from '../lib/http';
import { env } from '../config/env';
import { logger } from '../lib/logger';

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({ error: { message: `Route ${req.method} ${req.path} not found` } });
}

export function errorHandler(err: unknown, req: Request, res: Response, next: NextFunction) {
  // Webhooks acknowledge first and process afterwards: a later failure can't change the response.
  if (res.headersSent) {
    logger.error({ err, path: req.path }, 'Error after response was sent');
    return next(err);
  }
  if (err instanceof MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: { message: req.path.startsWith('/api/documents') ? `File is too large (maximum ${env.MAX_UPLOAD_MB} MB)` : 'File is too large' } });
    return res.status(400).json({ error: { message: err.code === 'LIMIT_FILE_COUNT' ? 'Too many files at once' : err.message } });
  }
  if (err instanceof ZodError) {
    return res.status(422).json({ error: { message: 'Validation failed', details: err.flatten() } });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: { message: err.message, code: err.code, details: err.details } });
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') return res.status(409).json({ error: { message: 'A record with these details already exists', details: err.meta } });
    if (err.code === 'P2025') return res.status(404).json({ error: { message: 'Record not found' } });
    if (err.code === 'P2003') return res.status(409).json({ error: { message: 'Related record missing or still in use' } });
  }
  if ((err as { type?: string })?.type === 'entity.too.large') {
    return res.status(413).json({ error: { message: 'Payload too large' } });
  }
  logger.error({ err, path: req.path }, 'Unhandled error');
  res.status(500).json({ error: { message: 'Something went wrong. Please try again.' } });
}
