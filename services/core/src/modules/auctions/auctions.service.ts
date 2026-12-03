import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Kysely, sql } from 'kysely';
import { AppError } from '../../common/app-error';
import { loadEnv } from '../../config/env';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { SecretBox } from '../auth/secret-box';
import { ListingsService } from '../listings/listings.service';
import { MediaService } from '../media/media.service';
import { RateLimitService } from '../ratelimit/rate-limit.service';
import { EventsService } from '../realtime/events.service';
import { TrustService } from '../trust/trust.service';
import { AuctionEngine, BidResult, LotConfig } from './auction-engine.service';
import { parseBidComment, MAX_COMMENT_LENGTH } from './bid-parser';
import { BidWriter } from './bid-writer.service';
import { BID_NAMESPACE, uuidv5 } from './uuid';

export const LIMITS = {
  minDurationSec: 300, maxDurationSec: 14 * 86400, maxStartAheadSec: 30 * 86400,
  maxLots: 20, minPrice: 1_000, maxPrice: 1_000_000_000, minStep: 1_000, maxStep: 100_000_000,
};
export const COMMENT_LIMIT = { count: 5, windowSec: 10 };
export const CONFIRM_TTL_SEC = 120;
export const BID_INTERVAL = { limit: 1, windowSec: 1 }; // 1 bid/giây/người/lot

export interface CreateAuctionInput {
  title: string; startsAt?: Date; endsAt: Date;
  softClose?: { windowSec: number; extSec: number; maxExt: number };
  onlyL2?: boolean; shippingFee?: number;
  lots: { listingId: string; startPrice: number; step: number }[];
  payment?: { bank: string; holder: string; account: string };
}

/** Tên người đấu giá hiển thị đầy đủ (theo yêu cầu sản phẩm), không che. */
const mask = (username: string) => username;
const lotCfg = (l: { id: string; seller_id: string; start_price: string; step: string; ends_at: Date; ext_count: number }, a: { soft_close_window_sec: number; soft_close_ext_sec: number; max_ext: number }): LotConfig => ({
  id: l.id, sellerId: l.seller_id, startPrice: Number(l.start_price), step: Number(l.step), endsAtMs: l.ends_at.getTime(),
  windowMs: a.soft_close_window_sec * 1000, extMs: a.soft_close_ext_sec * 1000, maxExt: a.max_ext, extCount: l.ext_count,
});

@Injectable()
export class AuctionsService {
  private readonly log = new Logger('Auctions');
  private readonly box = new SecretBox(Buffer.from(loadEnv().PAYMENT_ENC_KEY, 'base64'));

  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    private readonly engine: AuctionEngine,
    private readonly writer: BidWriter,
    private readonly listings: ListingsService,
    private readonly media: MediaService,
    private readonly trust: TrustService,
    private readonly limiter: RateLimitService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
  ) {}

  // ---------- tạo / mở / hủy ----------

  async create(sellerId: string, i: CreateAuctionInput) {
    const now = Date.now();
    const startsAt = i.startsAt ?? new Date(now);
    const dur = (i.endsAt.getTime() - startsAt.getTime()) / 1000;
    if (startsAt.getTime() < now - 5_000) throw new AppError(422, 'invalid_schedule', 'Thời điểm bắt đầu không được ở quá khứ');
    if (startsAt.getTime() > now + LIMITS.maxStartAheadSec * 1000) throw new AppError(422, 'invalid_schedule', 'Chỉ hẹn trước tối đa 30 ngày');
    if (dur < LIMITS.minDurationSec || dur > LIMITS.maxDurationSec) throw new AppError(422, 'invalid_schedule', 'Phiên phải kéo dài từ 5 phút đến 14 ngày');
    const ids = i.lots.map((l) => l.listingId);
    if (new Set(ids).size !== ids.length) throw new AppError(422, 'duplicate_lot', 'Một thẻ chỉ xuất hiện một lần trong phiên');
    const counts = await this.listings.mediaCounts(ids);
    if (ids.some((id) => !counts.get(id))) throw new AppError(422, 'photo_required', 'Mỗi thẻ cần ít nhất một ảnh');
    const sc = i.softClose ?? { windowSec: 120, extSec: 120, maxExt: 10 };

    const auctionId = await this.db.transaction().execute(async (trx) => {
      const a = await trx.insertInto('auctions').values({
        seller_id: sellerId, title: i.title, starts_at: startsAt, ends_at: i.endsAt,
        soft_close_window_sec: sc.windowSec, soft_close_ext_sec: sc.extSec, max_ext: sc.maxExt,
        only_l2: i.onlyL2 ?? false, shipping_fee: String(i.shippingFee ?? 0), opened_at: null, closed_at: null, cancelled_at: null,
      }).returning('id').executeTakeFirstOrThrow();
      // Đưa các thẻ vào kênh đấu giá: sai một thẻ (đã bán/đang ở kênh khác/không phải của mình) thì hủy toàn bộ.
      const claimed = await this.listings.claimForAuction(sellerId, ids, trx);
      if (claimed !== ids.length) throw new AppError(409, 'listing_unavailable', 'Có thẻ không còn ở trạng thái nháp hoặc không thuộc về bạn');
      await trx.insertInto('auction_lots').values(i.lots.map((l, idx) => ({
        auction_id: a.id, listing_id: l.listingId, position: idx + 1, start_price: String(l.startPrice), step: String(l.step), ends_at: i.endsAt, review_reason: null,
      }))).execute();
      if (i.payment) {
        await trx.insertInto('seller_payment_info').values({ auction_id: a.id, bank: i.payment.bank, holder_enc: this.box.seal(Buffer.from(i.payment.holder)), account_enc: this.box.seal(Buffer.from(i.payment.account)) }).execute();
      }
      return a.id;
    }).catch((e: any) => {
      if (e?.code === '23505') throw new AppError(409, 'listing_unavailable', 'Có thẻ đã nằm trong một phiên khác');
      throw e;
    });
    if (startsAt.getTime() <= now + 1_000) await this.openAuction(auctionId);
    return this.view(auctionId);
  }

  /** scheduled -> live (idempotent) rồi nạp từng lot vào Redis-A. Gọi lại an toàn: chỉ bổ sung phần còn thiếu. */
  async openAuction(auctionId: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const r = await trx.updateTable('auctions').set({ status: 'live', opened_at: new Date() }).where('id', '=', auctionId).where('status', '=', 'scheduled').returning('id').executeTakeFirst();
      if (r) await trx.updateTable('auction_lots').set({ status: 'live' }).where('auction_id', '=', auctionId).where('status', '=', 'scheduled').execute();
    });
    const a = await this.db.selectFrom('auctions').selectAll().where('id', '=', auctionId).executeTakeFirst();
    if (!a || a.status !== 'live') return;
    const lots = await this.db.selectFrom('auction_lots').selectAll().where('auction_id', '=', auctionId).where('status', 'in', ['live', 'closing']).execute();
    for (const l of lots) await this.ensureInRedis(l.id);
  }

  async openDue(): Promise<number> {
    const due = await this.db.selectFrom('auctions').select('id').where('status', '=', 'scheduled').where('starts_at', '<=', new Date()).limit(20).execute();
    for (const d of due) await this.openAuction(d.id);
    return due.length;
  }

  /** Hủy phiên chưa mở: trả các thẻ về nháp. Phiên đã live thì không hủy được (đã có người đặt giá). */
  async cancel(sellerId: string, auctionId: string) {
    const a = await this.mustOwn(sellerId, auctionId);
    if (a.status !== 'scheduled') throw new AppError(409, 'invalid_state', 'Chỉ hủy được phiên chưa bắt đầu');
    const lots = await this.db.transaction().execute(async (trx) => {
      const r = await trx.updateTable('auctions').set({ status: 'cancelled', cancelled_at: new Date() }).where('id', '=', auctionId).where('status', '=', 'scheduled').returning('id').executeTakeFirst();
      if (!r) throw new AppError(409, 'invalid_state', 'Phiên đã thay đổi trạng thái');
      await trx.updateTable('auction_lots').set({ status: 'cancelled' }).where('auction_id', '=', auctionId).execute();
      return trx.selectFrom('auction_lots').select('listing_id').where('auction_id', '=', auctionId).execute();
    });
    for (const l of lots) await this.listings.releaseFromAuction(l.listing_id);
    return this.view(auctionId);
  }

  // ---------- Redis <-> PG ----------

  /** Nạp lot vào Redis nếu chưa có, dựng từ PG (giá/người dẫn đầu/số bid hiện có). Idempotent. */
  async ensureInRedis(lotId: string): Promise<void> {
    if (await this.engine.state(lotId)) return;
    const l = await this.db.selectFrom('auction_lots as l').innerJoin('auctions as a', 'a.id', 'l.auction_id')
      .select(['l.id', 'l.status', 'l.start_price', 'l.step', 'l.ends_at', 'l.ext_count', 'a.seller_id', 'a.soft_close_window_sec', 'a.soft_close_ext_sec', 'a.max_ext'])
      .where('l.id', '=', lotId).executeTakeFirst();
    if (!l || !['live', 'closing'].includes(l.status)) return;
    const agg = await sql<{ cnt: string; price: string | null; leader: string | null }>`
      SELECT (SELECT count(*) FROM bids WHERE lot_id = ${lotId}::uuid) AS cnt,
             (SELECT amount FROM bids WHERE lot_id = ${lotId}::uuid AND voided_at IS NULL ORDER BY amount DESC, seq ASC LIMIT 1) AS price,
             (SELECT user_id FROM bids WHERE lot_id = ${lotId}::uuid AND voided_at IS NULL ORDER BY amount DESC, seq ASC LIMIT 1) AS leader`.execute(this.db);
    const r = agg.rows[0];
    await this.engine.openLot({ ...lotCfg({ ...l, seller_id: l.seller_id }, l), status: l.status as 'live' | 'closing', price: Number(r.price ?? 0), leaderId: r.leader ?? '', bidCount: Number(r.cnt) });
    this.log.warn(`đã dựng lại lot ${lotId} từ PG (bid_count=${r.cnt})`);
  }

  // ---------- đặt giá ----------

  async placeBid(userId: string, ip: string | undefined, lotId: string, amount: number, clientBidId?: string) {
    const meta = await this.lotMeta(lotId);
    if (!meta) throw new AppError(404, 'not_found', 'Không tìm thấy lot');
    if (meta.seller_id === userId) throw new AppError(403, 'seller_cannot_bid', 'Người bán không được đặt giá phiên của mình');
    if (meta.auction_status !== 'live' || meta.lot_status !== 'live') throw new AppError(409, 'auction_not_live', 'Phiên không còn nhận giá');
    if (meta.only_l2 && (await this.trust.levelOf(userId)) < 2) throw new AppError(403, 'trust_level_required', 'Phiên này chỉ nhận giá từ người đã khai Facebook (L2)');
    const rl = await this.limiter.hit(`bid:${userId}:${lotId}`, BID_INTERVAL.limit, BID_INTERVAL.windowSec);
    if (!rl.allowed) throw new AppError(429, 'rate_limited', 'Bạn đặt giá quá nhanh', rl.retryAfterSec);

    // bid_id xác định theo (người dùng, mã client): gửi lại là idempotent và không ai đoán/chiếm được bid_id của người khác
    const bidId = clientBidId ? uuidv5(`${userId}:${clientBidId}`, BID_NAMESPACE) : randomUUID();
    let r = await this.engine.placeBid({ lotId, userId, amount, bidId, ip });
    if (!r.ok && r.err === 'no_lot') { await this.ensureInRedis(lotId); r = await this.engine.placeBid({ lotId, userId, amount, bidId, ip }); }
    if (!r.ok) throw this.mapError(r);

    if (!r.dup) await this.publishBid(meta.auction_id, lotId, r, userId);
    return { price: r.price, seq: r.seq, endsAt: new Date(r.endsAt).toISOString(), extended: r.extended, bidId: r.bidId, duplicate: !!r.dup };
  }

  private mapError(r: Extract<BidResult, { ok: false }>): AppError {
    switch (r.err) {
      case 'bid_too_low': return Object.assign(new AppError(409, 'bid_too_low', `Giá tối thiểu hiện tại là ${r.minBid}đ`), { minBid: r.minBid });
      case 'already_leading': return new AppError(409, 'already_leading', 'Bạn đang dẫn đầu');
      case 'ended': return new AppError(409, 'auction_ended', 'Lot đã hết giờ');
      case 'not_live': return new AppError(409, 'auction_not_live', 'Phiên không còn nhận giá');
      case 'invalid_amount': return new AppError(422, 'invalid_amount', 'Số tiền không hợp lệ');
      case 'seller_cannot_bid': return new AppError(403, 'seller_cannot_bid', 'Người bán không được đặt giá phiên của mình');
      case 'busy': return new AppError(503, 'busy', 'Hệ thống đang cập nhật lot, hãy thử lại ngay', 1);
      default: return new AppError(404, 'not_found', 'Không tìm thấy lot');
    }
  }

  private async lotMeta(lotId: string) {
    return this.db.selectFrom('auction_lots as l').innerJoin('auctions as a', 'a.id', 'l.auction_id')
      .select(['l.id as lot_id', 'l.status as lot_status', 'a.id as auction_id', 'a.status as auction_status', 'a.seller_id', 'a.only_l2'])
      .where('l.id', '=', lotId).executeTakeFirst();
  }

  private async publishBid(auctionId: string, lotId: string, r: Extract<BidResult, { ok: true }>, bidderId: string) {
    const u = await this.db.selectFrom('users').select('username').where('id', '=', bidderId).executeTakeFirst();
    await this.events.publishChannel(`auction:${auctionId}`, { t: 'lot', lot: lotId, price: r.price, seq: r.seq, endsAt: r.endsAt, extended: r.extended, leader: u ? mask(u.username) : null, status: 'live' });
  }

  // ---------- comment -> đặt giá ----------

  /**
   * Comment trong phiên. Parser đọc ra giá (nếu có):
   *  - tin cậy CAO  -> đặt giá ngay (cùng mọi kiểm tra như API bid);
   *  - TRUNG BÌNH  -> comment vẫn đăng, giá chỉ có hiệu lực sau khi người dùng bấm xác nhận;
   *  - THẤP/mơ hồ  -> chỉ đăng comment, không tạo bid.
   */
  async comment(userId: string, ip: string | undefined, lotId: string, raw: string) {
    const text = (raw ?? '').trim();
    if (!text || text.length > MAX_COMMENT_LENGTH) throw new AppError(422, 'invalid_comment', `Comment từ 1 đến ${MAX_COMMENT_LENGTH} ký tự`);
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/.test(text)) throw new AppError(422, 'invalid_comment', 'Comment chứa ký tự không hợp lệ');
    const meta = await this.lotMeta(lotId);
    if (!meta) throw new AppError(404, 'not_found', 'Không tìm thấy lot');
    if (meta.auction_status !== 'live' || meta.lot_status !== 'live') throw new AppError(409, 'auction_not_live', 'Phiên không còn nhận comment');
    const rl = await this.limiter.hit(`comment:${userId}`, COMMENT_LIMIT.count, COMMENT_LIMIT.windowSec);
    if (!rl.allowed) throw new AppError(429, 'rate_limited', 'Bạn comment quá nhanh', rl.retryAfterSec);

    await this.ensureInRedis(lotId);
    const st = await this.engine.state(lotId);
    if (!st) throw new AppError(409, 'auction_not_live', 'Phiên không còn nhận comment');
    const pos = await this.db.selectFrom('auction_lots').select('position').where('id', '=', lotId).executeTakeFirstOrThrow();
    const parsed = parseBidComment(text, { startPrice: st.startPrice, step: st.step, currentPrice: st.price, hasLeader: !!st.leaderId });
    const c = await this.db.insertInto('auction_comments').values({ lot_id: lotId, user_id: userId, text, parse: JSON.stringify(parsed), bid_id: null }).returning(['id', 'created_at']).executeTakeFirstOrThrow();
    const u = await this.db.selectFrom('users').select('username').where('id', '=', userId).executeTakeFirstOrThrow();
    const out: Record<string, unknown> = { comment: { id: c.id, text, at: c.created_at, user: mask(u.username) } };

    if (parsed.kind === 'none') return out;
    if (parsed.lotRef !== undefined && parsed.lotRef !== pos.position) return { ...out, hint: 'other_lot' }; // nhắc tới lot khác: không tự đặt giá ở lot này
    if (parsed.kind === 'ambiguous') return { ...out, hint: 'ambiguous', candidates: parsed.candidates };
    if (parsed.confidence === 'high') {
      try {
        const bid = await this.placeBid(userId, ip, lotId, parsed.amount!, c.id);
        await this.db.updateTable('auction_comments').set({ bid_id: bid.bidId }).where('id', '=', c.id).execute();
        return { ...out, bid };
      } catch (e) {
        if (e instanceof AppError) return { ...out, bidError: { code: e.code, message: e.message } };
        throw e;
      }
    }
    if (parsed.confidence === 'medium') {
      const conf = await this.db.insertInto('bid_confirmations').values({ comment_id: c.id, user_id: userId, lot_id: lotId, amount: String(parsed.amount), expires_at: new Date(Date.now() + CONFIRM_TTL_SEC * 1000), used_at: null }).returning(['id', 'expires_at']).executeTakeFirstOrThrow();
      return { ...out, needsConfirm: { id: conf.id, amount: parsed.amount, expiresAt: conf.expires_at, reason: parsed.reason } };
    }
    return { ...out, hint: parsed.reason }; // tin cậy thấp (vd. dưới giá tối thiểu): chỉ đăng comment
  }

  /** Xác nhận giá do parser đề xuất. Mỗi xác nhận dùng được đúng một lần; hết hạn sau 2 phút; chỉ chủ comment dùng được. */
  async confirmBid(userId: string, ip: string | undefined, confirmationId: string) {
    const claimed = await this.db.updateTable('bid_confirmations').set({ used_at: new Date() })
      .where('id', '=', confirmationId).where('user_id', '=', userId).where('used_at', 'is', null).where('expires_at', '>', new Date())
      .returning(['lot_id', 'amount', 'comment_id']).executeTakeFirst();
    if (!claimed) throw new AppError(410, 'confirmation_invalid', 'Xác nhận không hợp lệ, đã dùng hoặc đã hết hạn');
    const bid = await this.placeBid(userId, ip, claimed.lot_id, Number(claimed.amount), confirmationId);
    await this.db.updateTable('auction_comments').set({ bid_id: bid.bidId }).where('id', '=', claimed.comment_id).execute();
    return bid;
  }

  async comments(lotId: string, limit: number) {
    const r = await sql<any>`SELECT c.id, c.text, c.created_at, u.username FROM auction_comments c JOIN users u ON u.id = c.user_id WHERE c.lot_id = ${lotId}::uuid ORDER BY c.created_at DESC, c.id DESC LIMIT ${limit}`.execute(this.db);
    return r.rows.map((x: any) => ({ id: x.id, text: x.text, at: x.created_at, user: mask(x.username) }));
  }

  // ---------- đọc ----------

  async view(auctionId: string) {
    const a = await this.db.selectFrom('auctions').selectAll().where('id', '=', auctionId).executeTakeFirst();
    if (!a) throw new AppError(404, 'not_found', 'Không tìm thấy phiên');
    const lots = await sql<any>`
      SELECT l.id, l.position, l.start_price, l.step, l.status, l.ends_at, l.ext_count, li.id AS listing_id, li.condition, COALESCE(NULLIF(li.title, ''), c.name_en) AS name_en, c.id AS card_id,
             r.outcome, r.price AS final_price, w.username AS winner,
             (SELECT lm.media_id FROM listing_media lm WHERE lm.item_id = li.id AND lm.position = 0) AS photo_id,
             (SELECT count(*) FROM bids b WHERE b.lot_id = l.id) AS bid_count
      FROM auction_lots l JOIN listing_items li ON li.id = l.listing_id LEFT JOIN cards c ON c.id = li.card_id
      LEFT JOIN auction_results r ON r.lot_id = l.id LEFT JOIN users w ON w.id = r.winner_id
      WHERE l.auction_id = ${auctionId}::uuid ORDER BY l.position`.execute(this.db);
    const thumbs = await this.media.thumbUrls(lots.rows.map((x: any) => x.photo_id).filter(Boolean));
    const seller = await this.db.selectFrom('users').select(['username', 'display_name']).where('id', '=', a.seller_id).executeTakeFirst();
    const out = [];
    for (const l of lots.rows) {
      const live = ['live', 'closing'].includes(l.status) ? await this.engine.state(l.id) : null;
      out.push({
        id: l.id, position: l.position, card: { id: l.card_id, name: l.name_en }, condition: l.condition, startPrice: Number(l.start_price), step: Number(l.step), status: live?.status ?? l.status,
        price: live ? live.price : l.final_price !== null ? Number(l.final_price) : 0, bidCount: live ? live.bidCount : Number(l.bid_count),
        endsAt: (live ? new Date(live.endsAt) : new Date(l.ends_at)).toISOString(),
        leader: live?.leaderId ? mask((await this.db.selectFrom('users').select('username').where('id', '=', live.leaderId).executeTakeFirst())?.username ?? '??') : null,
        winner: l.winner ? mask(l.winner) : null, outcome: l.outcome ?? null, thumbUrl: l.photo_id ? thumbs.get(l.photo_id) ?? null : null,
      });
    }
    return {
      id: a.id, title: a.title, status: a.status, startsAt: a.starts_at, endsAt: a.ends_at, onlyL2: a.only_l2, shippingFee: Number(a.shipping_fee),
      softClose: { windowSec: a.soft_close_window_sec, extSec: a.soft_close_ext_sec, maxExt: a.max_ext }, seller: seller ? { username: seller.username, displayName: seller.display_name } : null, lots: out,
    };
  }

  /** Snapshot để client resync khi phát hiện hụt seq hoặc kết nối lại. */
  async state(auctionId: string) {
    const lots = await this.db.selectFrom('auction_lots').select(['id', 'status', 'ends_at']).where('auction_id', '=', auctionId).orderBy('position').execute();
    if (!lots.length) throw new AppError(404, 'not_found', 'Không tìm thấy phiên');
    const out = [];
    for (const l of lots) {
      const st = await this.engine.state(l.id);
      const leader = st?.leaderId ? (await this.db.selectFrom('users').select('username').where('id', '=', st.leaderId).executeTakeFirst())?.username : null;
      out.push({ lot: l.id, status: st?.status ?? l.status, price: st?.price ?? 0, seq: st?.bidCount ?? 0, endsAt: st ? st.endsAt : l.ends_at.getTime(), leader: leader ? mask(leader) : null });
    }
    return { auction: auctionId, serverTime: await this.engine.serverTimeMs(), lots: out };
  }

  async bids(lotId: string, limit: number) {
    const rows = await sql<any>`
      SELECT b.seq, b.amount, b.created_at, u.username, COALESCE(st.completed, 0) AS completed, COALESCE(st.bom, 0) AS bom
      FROM bids b JOIN users u ON u.id = b.user_id LEFT JOIN user_stats st ON st.user_id = b.user_id AND st.role = 'buyer'
      WHERE b.lot_id = ${lotId}::uuid AND b.voided_at IS NULL ORDER BY b.seq DESC LIMIT ${limit}`.execute(this.db);
    // Uy tín người mua hiển thị cạnh mỗi lượt đặt giá để người bán cân nhắc; dưới 5 giao dịch có kết quả thì "chưa đủ dữ liệu".
    return rows.rows.map((r: any) => {
      const completed = Number(r.completed), bom = Number(r.bom);
      const insufficient = completed + bom < 5;
      return { seq: r.seq, amount: Number(r.amount), at: r.created_at, bidder: mask(r.username), reputation: { completed, bom, insufficient, bomRate: insufficient ? null : Math.round((bom / (completed + bom)) * 10_000) / 10_000 } };
    });
  }

  /** Duyệt công khai: phiên đang diễn ra và sắp diễn ra, phiên sắp kết thúc xếp trước. */
  async listPublic() {
    const r = await sql<any>`
      SELECT a.id, a.title, a.status, a.starts_at, a.ends_at, u.username AS seller,
             (SELECT count(*) FROM auction_lots l WHERE l.auction_id = a.id) AS lot_count,
             (SELECT min(l.start_price) FROM auction_lots l WHERE l.auction_id = a.id) AS from_price,
             (SELECT COALESCE(NULLIF(li.title, ''), c.name_en) FROM auction_lots l JOIN listing_items li ON li.id = l.listing_id LEFT JOIN cards c ON c.id = li.card_id
                WHERE l.auction_id = a.id ORDER BY l.position LIMIT 1) AS first_name,
             (SELECT lm.media_id FROM auction_lots l JOIN listing_media lm ON lm.item_id = l.listing_id AND lm.position = 0
                WHERE l.auction_id = a.id ORDER BY l.position LIMIT 1) AS photo_id
      FROM auctions a JOIN users u ON u.id = a.seller_id AND u.status = 'active'
      WHERE a.status IN ('live', 'scheduled')
      ORDER BY (a.status = 'live') DESC, a.ends_at ASC LIMIT 50`.execute(this.db);
    const thumbs = await this.media.thumbUrls(r.rows.map((x: any) => x.photo_id).filter(Boolean));
    return r.rows.map((x: any) => ({
      id: x.id, title: x.title, status: x.status, startsAt: new Date(x.starts_at).toISOString(), endsAt: new Date(x.ends_at).toISOString(), seller: x.seller,
      lotCount: Number(x.lot_count), fromPrice: x.from_price === null ? null : Number(x.from_price), firstName: x.first_name, thumbUrl: x.photo_id ? thumbs.get(x.photo_id) ?? null : null,
    }));
  }

  async listMine(sellerId: string) {
    const r = await this.db.selectFrom('auctions').select(['id', 'title', 'status', 'starts_at', 'ends_at']).where('seller_id', '=', sellerId).orderBy('created_at', 'desc').limit(50).execute();
    return r;
  }

  // ---------- thông tin nhận tiền ----------

  /** Chỉ người bán hoặc người đã THẮNG một lot của phiên (đã chốt) xem được; mỗi lần xem đều ghi audit. Người khác nhận 404. */
  async paymentInfo(userId: string, auctionId: string, ip?: string) {
    const a = await this.db.selectFrom('auctions').select(['id', 'seller_id']).where('id', '=', auctionId).executeTakeFirst();
    if (!a) throw new AppError(404, 'not_found', 'Không tìm thấy');
    const isSeller = a.seller_id === userId;
    let isWinner = false;
    if (!isSeller) {
      const w = await sql`SELECT 1 FROM auction_results r JOIN auction_lots l ON l.id = r.lot_id WHERE l.auction_id = ${auctionId}::uuid AND r.winner_id = ${userId}::uuid AND l.status = 'closed' LIMIT 1`.execute(this.db);
      isWinner = w.rows.length > 0;
    }
    if (!isSeller && !isWinner) throw new AppError(404, 'not_found', 'Không tìm thấy');
    const p = await this.db.selectFrom('seller_payment_info').selectAll().where('auction_id', '=', auctionId).executeTakeFirst();
    if (!p) throw new AppError(404, 'not_found', 'Người bán chưa cung cấp thông tin nhận tiền');
    await this.audit.record({ actorId: userId, action: 'payment.viewed', targetType: 'auction', targetId: auctionId, ip, metadata: { as: isSeller ? 'seller' : 'winner' } });
    return { bank: p.bank, holder: this.box.open(p.holder_enc).toString(), account: this.box.open(p.account_enc).toString() };
  }

  private async mustOwn(sellerId: string, id: string) {
    const a = await this.db.selectFrom('auctions').selectAll().where('id', '=', id).where('seller_id', '=', sellerId).executeTakeFirst();
    if (!a) throw new AppError(404, 'not_found', 'Không tìm thấy phiên');
    return a;
  }

  // ---------- void bid (moderator) ----------

  /**
   * Hủy hiệu lực một bid (có lý do + audit) rồi tính lại người dẫn đầu từ PG. Chạy dưới khóa lot để không có bid chen giữa
   * (bid trong lúc khóa nhận "busy" và được client thử lại). Dòng bid vẫn tồn tại nên bid_count Redis = số dòng PG.
   */
  async voidBid(actorId: string, bidRowId: string, reason: string, ip: string) {
    const b = await this.db.selectFrom('bids').select(['id', 'lot_id', 'voided_at']).where('id', '=', bidRowId).executeTakeFirst();
    if (!b) throw new AppError(404, 'not_found', 'Không tìm thấy bid');
    if (b.voided_at) throw new AppError(409, 'already_voided', 'Bid đã bị hủy hiệu lực');
    const lot = await this.db.selectFrom('auction_lots').select(['id', 'status']).where('id', '=', b.lot_id).executeTakeFirstOrThrow();
    if (!['live', 'closing'].includes(lot.status)) throw new AppError(409, 'lot_closed', 'Lot đã chốt; xử lý qua quy trình tranh chấp');
    await this.ensureInRedis(lot.id);
    if (!(await this.engine.lock(lot.id))) throw new AppError(409, 'busy', 'Lot đang được cập nhật, thử lại');
    try {
      await this.drainAndWait(lot.id); // mọi bid đã nhận phải nằm trong PG trước khi tính lại
      await this.db.transaction().execute(async (trx) => {
        const r = await trx.updateTable('bids').set({ voided_at: new Date(), voided_by: actorId, void_reason: reason }).where('id', '=', bidRowId).where('voided_at', 'is', null).returning('id').executeTakeFirst();
        if (!r) throw new AppError(409, 'already_voided', 'Bid đã bị hủy hiệu lực');
        await this.audit.record({ actorId, action: 'bid.voided', targetType: 'bid', targetId: bidRowId, ip, metadata: { lotId: lot.id, reason } }, trx);
      });
      const top = await this.db.selectFrom('bids').select(['amount', 'user_id']).where('lot_id', '=', lot.id).where('voided_at', 'is', null).orderBy('amount', 'desc').orderBy('seq', 'asc').limit(1).executeTakeFirst();
      await this.engine.setLeader(lot.id, top ? Number(top.amount) : 0, top?.user_id ?? '');
      const meta = await this.lotMeta(lot.id);
      const st = await this.engine.state(lot.id);
      if (meta && st) await this.events.publishChannel(`auction:${meta.auction_id}`, { t: 'lot', lot: lot.id, price: st.price, seq: st.bidCount, endsAt: st.endsAt, extended: false, leader: null, status: st.status, recalculated: true });
      return { lotId: lot.id, price: top ? Number(top.amount) : 0, leaderId: top?.user_id ?? null };
    } finally {
      await this.engine.unlock(lot.id);
    }
  }

  /** Chờ tới khi số bid trong PG bằng bid_count trong Redis (Stream đã drain). */
  async drainAndWait(lotId: string, maxMs = 15_000): Promise<boolean> {
    const t0 = Date.now();
    for (;;) {
      await this.writer.drain(2_000);
      const st = await this.engine.state(lotId);
      const { n } = await this.db.selectFrom('bids').select((eb) => eb.fn.countAll<string>().as('n')).where('lot_id', '=', lotId).executeTakeFirstOrThrow();
      if (!st || Number(n) >= st.bidCount) return true;
      if (Date.now() - t0 > maxMs) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  async flaggedBids(auctionId: string) {
    const r = await sql<any>`SELECT b.id, b.lot_id, b.seq, b.amount, b.flags, b.ip::text AS ip, u.username FROM bids b JOIN auction_lots l ON l.id = b.lot_id JOIN users u ON u.id = b.user_id
      WHERE l.auction_id = ${auctionId}::uuid AND cardinality(b.flags) > 0 ORDER BY b.id`.execute(this.db);
    return r.rows.map((x: any) => ({ id: x.id, lotId: x.lot_id, seq: x.seq, amount: Number(x.amount), flags: x.flags, ip: x.ip, username: x.username }));
  }
}
