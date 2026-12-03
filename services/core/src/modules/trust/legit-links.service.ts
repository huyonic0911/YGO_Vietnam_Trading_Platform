import { Inject, Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { FacebookUrlError, normalizeFacebookLink } from './facebook-url';

export const MAX_LEGIT_LINKS = 5;

/** Link bài legit do người dùng tự khai (tùy chọn). Hệ thống không kiểm chứng và không truy cập link. */
@Injectable()
export class LegitLinksService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  list(userId: string) {
    return this.db
      .selectFrom('legit_links')
      .select(['id', 'url', 'created_at'])
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .execute();
  }

  async add(userId: string, rawUrl: unknown) {
    let n;
    try {
      n = normalizeFacebookLink(rawUrl);
    } catch (e) {
      if (e instanceof FacebookUrlError) {
        throw new AppError(422, 'invalid_legit_link', 'Cần link facebook.com trỏ tới một bài viết, ảnh hoặc nhóm cụ thể');
      }
      throw e;
    }
    return this.db.transaction().execute(async (trx) => {
      // Tuần tự hóa theo người dùng để giới hạn số lượng không bị vượt khi gửi đồng thời.
      await sql`SELECT pg_advisory_xact_lock(hashtext(${'legit:' + userId}))`.execute(trx);
      const { n: count } = await trx
        .selectFrom('legit_links')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('user_id', '=', userId)
        .executeTakeFirstOrThrow();
      if (Number(count) >= MAX_LEGIT_LINKS) {
        throw new AppError(409, 'legit_limit_reached', `Tối đa ${MAX_LEGIT_LINKS} link legit`);
      }
      const row = await trx
        .insertInto('legit_links')
        .values({ user_id: userId, link_key: n.key, url: n.url })
        .onConflict((oc) => oc.columns(['user_id', 'link_key']).doNothing())
        .returning(['id', 'url', 'created_at'])
        .executeTakeFirst();
      if (!row) throw new AppError(409, 'legit_duplicate', 'Link này đã có trong danh sách');
      return row;
    });
  }

  async remove(userId: string, id: string): Promise<void> {
    const r = await this.db.deleteFrom('legit_links').where('id', '=', id).where('user_id', '=', userId).executeTakeFirst();
    if (!r.numDeletedRows) throw new AppError(404, 'not_found', 'Không tìm thấy link');
  }
}
