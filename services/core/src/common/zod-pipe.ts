import { PipeTransform } from '@nestjs/common';
import { ZodType } from 'zod';
import { AppError } from './app-error';

export class ZodPipe<T> implements PipeTransform {
  constructor(private readonly schema: ZodType<T, any, any>) {}
  transform(value: unknown): T {
    const r = this.schema.safeParse(value);
    if (!r.success) {
      const err = new AppError(422, 'validation_failed', 'Dữ liệu không hợp lệ');
      (err as any).response.details = r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
      throw err;
    }
    return r.data;
  }
}
