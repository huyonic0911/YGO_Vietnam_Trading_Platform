import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { AppError } from './app-error';

const DEFAULT_CODES: Record<number, string> = {
  400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found',
  409: 'conflict', 413: 'payload_too_large', 415: 'unsupported_media_type', 422: 'validation_failed', 429: 'rate_limited',
};

/** Mọi lỗi trả về cùng một dạng, không lộ stack trace. */
@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpError');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (exception instanceof AppError && exception.retryAfterSec) res.setHeader('Retry-After', String(exception.retryAfterSec));
      const body = exception.getResponse();
      const obj = typeof body === 'string' ? { message: body } : (body as Record<string, unknown>);
      return res.status(status).json({
        error: {
          code: (obj.code as string) ?? DEFAULT_CODES[status] ?? 'error',
          message: (obj.message as string | string[]) ?? exception.message,
          ...(obj.details ? { details: obj.details } : {}),
        },
      });
    }
    // Lỗi của body-parser (http-errors): JSON hỏng, thân quá lớn... là lỗi của client, không phải 500.
    const e = exception as { status?: number; statusCode?: number; expose?: boolean };
    const clientStatus = e?.status ?? e?.statusCode;
    if (e?.expose === true && typeof clientStatus === 'number' && clientStatus >= 400 && clientStatus < 500) {
      return res.status(clientStatus).json({ error: { code: DEFAULT_CODES[clientStatus] ?? 'bad_request', message: clientStatus === 413 ? 'Yêu cầu quá lớn' : 'Yêu cầu không hợp lệ' } });
    }
    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: { code: 'internal', message: 'Lỗi hệ thống' } });
  }
}
