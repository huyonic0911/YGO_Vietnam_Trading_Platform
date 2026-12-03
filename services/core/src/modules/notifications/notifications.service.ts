import { Inject, Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import type { Executor } from '../audit/audit.service';
import { EventsService } from '../realtime/events.service';

export interface Notification { id: string; userId: string; type: string; data: Record<string, unknown>; createdAt: Date }

/**
 * Thông báo trong ứng dụng. Bản ghi được ghi vào PG (có thể nằm CÙNG transaction với thay đổi nghiệp vụ, kiểu outbox) rồi mới đẩy
 * qua WebSocket; đẩy hỏng/mất kết nối không sao vì client luôn lấy lại được bằng API. `dedupeKey` làm việc gửi lại an toàn
 * khi worker thử lại sau sự cố.
 */
@Injectable()
export class NotificationsService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>, private readonly events: EventsService) {}

  /** Chèn bản ghi (idempotent theo dedupeKey). Trả null nếu đã tồn tại. Chưa đẩy realtime: gọi push() sau khi transaction commit. */
  async insert(trx: Executor | undefined, userId: string, type: string, data: Record<string, unknown> = {}, dedupeKey?: string): Promise<Notification | null> {
    const row = await (trx ?? this.db).insertInto('notifications')
      .values({ user_id: userId, type, data: JSON.stringify(data), dedupe_key: dedupeKey ?? null, read_at: null })
      .onConflict((oc) => oc.columns(['user_id', 'dedupe_key']).where('dedupe_key', 'is not', null).doNothing())
      .returning(['id', 'created_at']).executeTakeFirst();
    return row ? { id: row.id, userId, type, data, createdAt: row.created_at as unknown as Date } : null;
  }

  async push(items: (Notification | null)[]): Promise<void> {
    for (const n of items) {
      if (n) await this.events.publishToUsers([n.userId], { t: 'notify', id: n.id, type: n.type, data: n.data, at: n.createdAt });
    }
  }

  /** Ghi rồi đẩy ngay (dùng khi không nằm trong transaction nào). */
  async notify(userId: string, type: string, data: Record<string, unknown> = {}, dedupeKey?: string): Promise<void> {
    await this.push([await this.insert(undefined, userId, type, data, dedupeKey)]);
  }

  async list(userId: string, opts: { limit: number; before?: { t: string; id: string }; unreadOnly?: boolean }) {
    let q = this.db.selectFrom('notifications').select(['id', 'type', 'data', 'read_at', 'created_at']).where('user_id', '=', userId)
      .orderBy('created_at', 'desc').orderBy('id', 'desc').limit(opts.limit + 1);
    if (opts.unreadOnly) q = q.where('read_at', 'is', null);
    if (opts.before) q = q.where(sql<boolean>`(created_at, id) < (${opts.before.t}::timestamptz, ${opts.before.id}::uuid)`);
    const rows = await q.execute();
    const page = rows.slice(0, opts.limit);
    const last = page.at(-1);
    return {
      items: page.map((r) => ({ id: r.id, type: r.type, data: r.data, read: r.read_at !== null, at: r.created_at })),
      nextCursor: rows.length > opts.limit && last ? { t: new Date(last.created_at as unknown as string).toISOString(), id: last.id } : null,
    };
  }

  async unreadCount(userId: string): Promise<number> {
    const r = await this.db.selectFrom('notifications').select((eb) => eb.fn.countAll<string>().as('n')).where('user_id', '=', userId).where('read_at', 'is', null).executeTakeFirstOrThrow();
    return Number(r.n);
  }

  /** Chỉ đánh dấu thông báo CỦA CHÍNH MÌNH; id của người khác bị bỏ qua (không lộ sự tồn tại). */
  async markRead(userId: string, ids?: string[]): Promise<number> {
    let q = this.db.updateTable('notifications').set({ read_at: new Date() }).where('user_id', '=', userId).where('read_at', 'is', null);
    if (ids) q = q.where('id', 'in', ids);
    const r = await q.executeTakeFirst();
    return Number(r.numUpdatedRows);
  }
}
