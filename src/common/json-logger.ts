import { LoggerService } from '@nestjs/common';
import { currentRequestId } from './request-context';

/** One JSON object per line. Pass an object as the message to add searchable fields. */
export class JsonLogger implements LoggerService {
  constructor(private readonly write: (line: string) => void = (line) => process.stdout.write(`${line}\n`)) {}

  log(message: unknown, ...params: unknown[]) {
    this.emit('info', message, params);
  }

  warn(message: unknown, ...params: unknown[]) {
    this.emit('warn', message, params);
  }

  error(message: unknown, ...params: unknown[]) {
    this.emit('error', message, params);
  }

  fatal(message: unknown, ...params: unknown[]) {
    this.emit('fatal', message, params);
  }

  /** Nest passes the class name last, and for errors the stack before it. */
  private emit(level: string, message: unknown, params: unknown[]) {
    const context = params[params.length - 1];
    const stack = params.length > 1 ? params[0] : undefined;
    const fields = typeof message === 'object' && message !== null ? message : { message: String(message) };
    this.write(
      JSON.stringify({ time: new Date().toISOString(), level, context, requestId: currentRequestId(), ...fields, stack }),
    );
  }
}
