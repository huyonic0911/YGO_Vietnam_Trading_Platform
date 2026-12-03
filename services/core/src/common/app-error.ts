import { HttpException } from '@nestjs/common';

/** Lỗi nghiệp vụ với mã máy đọc được. Định dạng trả về: { error: { code, message } }. */
export class AppError extends HttpException {
  constructor(status: number, public readonly code: string, message: string, public readonly retryAfterSec?: number) {
    super({ code, message }, status);
  }
}
