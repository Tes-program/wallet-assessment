import { Logger } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const storage = new AsyncLocalStorage<{ requestId: string }>();
const logger = new Logger('Http');

export const currentRequestId = (): string | undefined => storage.getStore()?.requestId;

/** Gives each request an id, and logs one line when it completes. */
export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const given = req.headers['x-request-id'];
  // A caller's id is kept only if it is short and plain, so it cannot forge log content.
  const requestId = typeof given === 'string' && /^[\w.-]{1,64}$/.test(given) ? given : randomUUID();
  res.setHeader('x-request-id', requestId);
  const started = Date.now();
  res.on('finish', () => {
    logger.log({
      event: 'request',
      requestId,
      method: req.method,
      // The route pattern, not the URL: no ids or query values.
      route: req.route?.path ?? 'unmatched',
      status: res.statusCode,
      durationMs: Date.now() - started,
    });
  });
  storage.run({ requestId }, next);
}
