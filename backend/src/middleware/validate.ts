import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny, z } from 'zod';

/** Validates and replaces req.body / req.query with the parsed (coerced, stripped) value. */
export const validate =
  (schema: ZodTypeAny, where: 'body' | 'query' = 'body') =>
  (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req[where]);
    if (!result.success) return next(result.error);
    if (where === 'query') {
      Object.defineProperty(req, 'query', { value: result.data, writable: true, configurable: true });
    } else {
      req.body = result.data;
    }
    next();
  };

export type Infer<T extends ZodTypeAny> = z.infer<T>;
