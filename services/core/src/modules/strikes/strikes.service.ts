import { Inject, Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import type { Executor } from '../audit/audit.service';

/** Chủ sở hữu `user_strikes`. Hệ quả của strike (hạn chế/khóa) được bổ sung ở Bước 6. */
@Injectable()
export class StrikesService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  async add(
    e: { userId: string; reason: string; sourceType: string; sourceId?: string; createdBy?: string },
    trx?: Executor,
  ): Promise<void> {
    await (trx ?? this.db)
      .insertInto('user_strikes')
      .values({ user_id: e.userId, reason: e.reason, source_type: e.sourceType, source_id: e.sourceId ?? null, created_by: e.createdBy ?? null })
      .execute();
  }

  async count(userId: string): Promise<number> {
    const r = await this.db
      .selectFrom('user_strikes')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('user_id', '=', userId)
      .executeTakeFirstOrThrow();
    return Number(r.n);
  }
}
