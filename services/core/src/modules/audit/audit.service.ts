import { Inject, Injectable } from '@nestjs/common';
import { Kysely, Transaction } from 'kysely';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';

export type Executor = Kysely<Database> | Transaction<Database>;

export interface AuditEntry {
  actorId: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
  ip?: string;
}

/** Ghi nhật ký thao tác nhạy cảm. Truyền `trx` để ghi cùng transaction với thay đổi (cùng thành công hoặc cùng hủy). */
@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  async record(e: AuditEntry, trx?: Executor): Promise<void> {
    await (trx ?? this.db)
      .insertInto('audit_logs')
      .values({
        actor_id: e.actorId,
        action: e.action,
        target_type: e.targetType ?? null,
        target_id: e.targetId ?? null,
        metadata: JSON.stringify(e.metadata ?? {}),
        ip: e.ip ?? null,
      })
      .execute();
  }

  /** Phân trang keyset theo id giảm dần. */
  async list(opts: { limit: number; before?: number; actorId?: string; action?: string }) {
    let q = this.db.selectFrom('audit_logs').selectAll().orderBy('id', 'desc').limit(opts.limit);
    if (opts.before) q = q.where('id', '<', String(opts.before) as any);
    if (opts.actorId) q = q.where('actor_id', '=', opts.actorId);
    if (opts.action) q = q.where('action', '=', opts.action);
    return q.execute();
  }
}
