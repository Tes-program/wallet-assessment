import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Response } from 'express';

/** Statement timeout, lock timeout, database unreachable or restarting. */
const UNAVAILABLE_CODES = new Set(['57014', '55P03', '57P01', '57P03', '53300', 'ECONNREFUSED', 'ECONNRESET']);
const UNAVAILABLE_MESSAGES = /timeout exceeded when trying to connect|Connection terminated/;

/**
 * Business errors (HttpException) pass through. Everything else is a system failure:
 * logged with detail, and described to the client only as 500 or 503.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (exception instanceof HttpException) {
      response.status(exception.getStatus()).json(exception.getResponse());
      return;
    }
    // Errors from the body parser carry their own 4xx status.
    const status = (exception as { status?: number })?.status;
    if (status && status >= 400 && status < 500) {
      response.status(status).json({ statusCode: status, message: 'Invalid request' });
      return;
    }
    // Deliberately not the whole error object: PostgreSQL's `detail` can contain row data.
    const { code, constraint, message, stack } = exception as Record<string, string | undefined>;
    this.logger.error({ event: 'unhandled_error', code, constraint, message: message ?? String(exception) }, stack);
    if (UNAVAILABLE_CODES.has(code ?? '') || UNAVAILABLE_MESSAGES.test(message ?? '')) {
      response.status(503).setHeader('retry-after', '1').json({ statusCode: 503, message: 'Service temporarily unavailable' });
      return;
    }
    response.status(500).json({ statusCode: 500, message: 'Internal server error' });
  }
}
