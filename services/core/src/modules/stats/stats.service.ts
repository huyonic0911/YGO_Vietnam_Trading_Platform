import { Inject, Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';

/** Tham số chống làm giả chỉ số (cấu hình được; mặc định theo kiến trúc mục 2.6). */
export const STATS = { minDealValue: 10_000, maxPerPair: 3, minOutcomes: 5, windowDays: 90 };
export type Role = 'buyer' | 'seller';

export interface RoleStats {
  completed: number; bom: number; unconfirmed: number; partners: number; completed90d: number; bom90d: number;
  /** Dưới `minOutcomes` giao dịch đã có kết quả: không hiện tỉ lệ (tránh "1 giao dịch = 100%"). */
  insufficient: boolean; bomRate: number | null; rating: { avg: number | null; count: number };
}

/**
 * `user_stats` là bảng tổng hợp; NGUỒN SỰ THẬT là `deals`. Mọi thay đổi của deal gọi refresh() để dựng lại số liệu của hai bên,
 * và reconcile() chạy hằng đêm để bắt mọi sai lệch.
 *
 * Luật tính (chống hai nick tự xác nhận cho nhau):
 *  - deal dưới giá trị tối thiểu không tính;
 *  - mỗi cặp tài khoản (không phân biệt chiều mua/bán) chỉ tính tối đa 3 deal hoàn tất đầu tiên;
 *  - deal bị void không tính; "bom" chỉ tính khi đã được xác định (bom_confirmed) và chỉ cho bên có lỗi.
 */
@Injectable()
export class StatsService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  async refresh(userId: string): Promise<void> {
    const w = STATS.windowDays;
    for (const role of ['buyer', 'seller'] as Role[]) {
      const me = role === 'buyer' ? sql.ref('c.buyer_id') : sql.ref('c.seller_id');
      const other = role === 'buyer' ? sql.ref('c.seller_id') : sql.ref('c.buyer_id');
      const r = await sql<{ completed: string; partners: string; completed90: string }>`
        WITH ranked AS (
          SELECT d.*, row_number() OVER (PARTITION BY LEAST(d.buyer_id, d.seller_id), GREATEST(d.buyer_id, d.seller_id) ORDER BY d.completed_at, d.id) AS rn
          FROM deals d WHERE d.status = 'completed'
            AND d.amount >= ${STATS.minDealValue}
            AND (d.buyer_id = ${userId}::uuid OR d.seller_id = ${userId}::uuid)
        )
        SELECT count(*) FILTER (WHERE ${me} = ${userId}::uuid AND rn <= ${STATS.maxPerPair}) AS completed,
               count(DISTINCT ${other}) FILTER (WHERE ${me} = ${userId}::uuid AND rn <= ${STATS.maxPerPair}) AS partners,
               count(*) FILTER (WHERE ${me} = ${userId}::uuid AND rn <= ${STATS.maxPerPair} AND completed_at > now() - make_interval(days => ${w})) AS completed90
        FROM ranked c`.execute(this.db);
      const side = role === 'buyer' ? 'buyer_id' : 'seller_id';
      const b = await sql<{ bom: string; bom90: string; unconfirmed: string }>`
        SELECT count(*) FILTER (WHERE status = 'bom_confirmed' AND bom_against = ${userId}::uuid) AS bom,
               count(*) FILTER (WHERE status = 'bom_confirmed' AND bom_against = ${userId}::uuid AND updated_at > now() - make_interval(days => ${w})) AS bom90,
               count(*) FILTER (WHERE status = 'unconfirmed') AS unconfirmed
        FROM deals WHERE ${sql.ref(side)} = ${userId}::uuid`.execute(this.db);
      const s = r.rows[0], x = b.rows[0];
      await this.db.insertInto('user_stats')
        .values({ user_id: userId, role, completed: Number(s.completed), bom: Number(x.bom), unconfirmed: Number(x.unconfirmed), partners: Number(s.partners), completed_90d: Number(s.completed90), bom_90d: Number(x.bom90), updated_at: new Date() })
        .onConflict((oc) => oc.columns(['user_id', 'role']).doUpdateSet({ completed: Number(s.completed), bom: Number(x.bom), unconfirmed: Number(x.unconfirmed), partners: Number(s.partners), completed_90d: Number(s.completed90), bom_90d: Number(x.bom90), updated_at: new Date() })).execute();
    }
  }

  /** Đối soát: dựng lại số liệu của mọi người dùng có deal; trả về số hàng đã bị sửa (sai lệch được phát hiện). */
  async reconcile(): Promise<{ users: number; corrected: number }> {
    const ids = await sql<{ id: string }>`SELECT buyer_id AS id FROM deals UNION SELECT seller_id FROM deals UNION SELECT user_id FROM user_stats`.execute(this.db);
    let corrected = 0;
    for (const { id } of ids.rows) {
      const before = await this.db.selectFrom('user_stats').select(['role', 'completed', 'bom', 'unconfirmed', 'partners', 'completed_90d', 'bom_90d']).where('user_id', '=', id).orderBy('role').execute();
      await this.refresh(id);
      const after = await this.db.selectFrom('user_stats').select(['role', 'completed', 'bom', 'unconfirmed', 'partners', 'completed_90d', 'bom_90d']).where('user_id', '=', id).orderBy('role').execute();
      if (JSON.stringify(before) !== JSON.stringify(after)) corrected++;
    }
    return { users: ids.rows.length, corrected };
  }

  async get(userId: string): Promise<Record<Role, RoleStats>> {
    const rows = await this.db.selectFrom('user_stats').selectAll().where('user_id', '=', userId).execute();
    const ratings = await sql<{ role: Role; avg: string | null; n: string }>`
      SELECT r.ratee_role AS role, avg(r.score) AS avg, count(*) AS n FROM ratings r JOIN deals d ON d.id = r.deal_id
      WHERE r.ratee_id = ${userId}::uuid AND d.status <> 'void' GROUP BY r.ratee_role`.execute(this.db);
    const out = {} as Record<Role, RoleStats>;
    for (const role of ['buyer', 'seller'] as Role[]) {
      const s = rows.find((r) => r.role === role);
      const completed = s?.completed ?? 0, bom = s?.bom ?? 0;
      const insufficient = completed + bom < STATS.minOutcomes;
      const rt = ratings.rows.find((x) => x.role === role);
      out[role] = {
        completed, bom, unconfirmed: s?.unconfirmed ?? 0, partners: s?.partners ?? 0, completed90d: s?.completed_90d ?? 0, bom90d: s?.bom_90d ?? 0,
        insufficient, bomRate: insufficient ? null : Math.round((bom / (completed + bom)) * 10_000) / 10_000,
        rating: { avg: rt?.avg ? Math.round(Number(rt.avg) * 100) / 100 : null, count: Number(rt?.n ?? 0) },
      };
    }
    return out;
  }
}
