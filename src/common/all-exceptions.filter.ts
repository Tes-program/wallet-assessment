import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Response } from 'express';

/** Expected errors pass through; everything else is logged and hidden from the client. */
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
    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    response.status(500).json({ statusCode: 500, message: 'Internal server error' });
  }
}
