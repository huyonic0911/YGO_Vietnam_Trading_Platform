import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import Redis from 'ioredis';
import { Kysely, sql } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { REDIS_B } from '../../redis/redis.module';
import { MediaService } from '../media/media.service';
import { RateLimitService } from '../ratelimit/rate-limit.service';
import { TrustService } from '../trust/trust.service';
import { UsersService } from '../users/users.service';
import { EventsService } from '../realtime/events.service';

export const MAX_BODY = 2000;
export const MAX_MEDIA = 4;
/** Hạn mức mở hội thoại MỚI mỗi 24 giờ: tài khoản mới (L1) bị siết hơn L2 để hạn chế spam. */
export const NEW_CONVERSATION_LIMIT = { L1: 10, L2: 50 };
export const SEND_LIMIT = { count: 20, windowSec: 10 };

export interface SendInput { conversationId: string; clientMsgId: string; body?: string; mediaIds?: string[] }
export interface SentMessage { id: string; conversationId: string; seq: number; senderId: string; createdAt: string; duplicate: boolean }

const notFound = () => new AppError(404, 'not_found', 'Không tìm thấy hội thoại');
const pair = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a]);

/**
 * Chủ sở hữu các bảng chat. Tin chỉ được ack sau khi đã ghi vào PG; việc đẩy realtime là cố gắng tối đa (best effort),
 * client luôn có thể bù tin bằng seq nên không mất tin đã ack.
 */
@Injectable()
export class ChatService {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(REDIS_B) private readonly redis: Redis,
    private readonly users: UsersService,
    private readonly trust: TrustService,
    private readonly media: MediaService,
    private readonly limiter: RateLimitService,
    private readonly events: EventsService,
  ) {}

  /** Vé WebSocket dùng một lần, sống 30 giây: tránh đưa access token vào URL của kết nối WS. */
  async createWsTicket(userId: string): Promise<{ ticket: string; expiresInSec: number }> {
    const ticket = randomBytes(32).toString('base64url');
    await this.redis.set(`ws_ticket:${ticket}`, JSON.stringify({ userId }), 'EX', 30);
    return { ticket, expiresInSec: 30 };
  }

  /** Dùng bởi gateway: đổi vé lấy userId (chỉ một lần). */
  async consumeWsTicket(ticket: string): Promise<string | null> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) return null;
    const raw = await this.redis.getdel(`ws_ticket:${ticket}`);
    return raw ? (JSON.parse(raw) as { userId: string }).userId : null;
  }

  async isBlockedEitherWay(a: string, b: string): Promise<boolean> {
    const r = await this.db.selectFrom('user_blocks').select('blocker_id')
      .where((eb) => eb.or([eb.and([eb('blocker_id', '=', a), eb('blocked_id', '=', b)]), eb.and([eb('blocker_id', '=', b), eb('blocked_id', '=', a)])])).executeTakeFirst();
    return !!r;
  }

  /** Mở (hoặc lấy lại) hội thoại 1-1. Hội thoại đã có thì không tính vào hạn mức hội thoại mới. */
  async openConversation(me: string, otherUsername: string) {
    const other = await this.users.findByUsername(otherUsername);
    if (!other || other.status !== 'active') throw new AppError(404, 'user_not_found', 'Không tìm thấy người dùng');
    if (other.id === me) throw new AppError(422, 'cannot_chat_self', 'Không thể nhắn tin cho chính mình');
    if (await this.isBlockedEitherWay(me, other.id)) throw new AppError(403, 'blocked', 'Không thể nhắn tin với người dùng này');
    const [a, b] = pair(me, other.id);
    const existing = await this.db.selectFrom('conversations').select('id').where('user_a', '=', a).where('user_b', '=', b).executeTakeFirst();
    if (existing) return { id: existing.id, created: false };

    const level = await this.trust.levelOf(me);
    const limit = level >= 2 ? NEW_CONVERSATION_LIMIT.L2 : NEW_CONVERSATION_LIMIT.L1;
    const { n } = await this.db.selectFrom('conversations').select((eb) => eb.fn.countAll<string>().as('n'))
      .where('created_by', '=', me).where('created_at', '>', sql<Date>`now() - interval '24 hours'`).executeTakeFirstOrThrow();
    if (Number(n) >= limit) throw new AppError(429, 'new_conversation_limit', 'Bạn đã đạt giới hạn hội thoại mới trong 24 giờ');

    const row = await this.db.insertInto('conversations').values({ user_a: a, user_b: b, created_by: me })
      .onConflict((oc) => oc.columns(['user_a', 'user_b']).doNothing()).returning('id').executeTakeFirst();
    if (row) return { id: row.id, created: true };
    const again = await this.db.selectFrom('conversations').select('id').where('user_a', '=', a).where('user_b', '=', b).executeTakeFirstOrThrow(); // thua cuộc đua tạo
    return { id: again.id, created: false };
  }

  /** Luồng của nền tảng (vd. "Chốt kèo") cần một hội thoại giữa hai bên: tạo nếu chưa có, KHÔNG tính vào hạn mức spam của người dùng. */
  async ensureConversation(a: string, b: string): Promise<string> {
    const [x, y] = pair(a, b);
    const row = await this.db.insertInto('conversations').values({ user_a: x, user_b: y, created_by: a })
      .onConflict((oc) => oc.columns(['user_a', 'user_b']).doNothing()).returning('id').executeTakeFirst();
    if (row) return row.id;
    return (await this.db.selectFrom('conversations').select('id').where('user_a', '=', x).where('user_b', '=', y).executeTakeFirstOrThrow()).id;
  }

  /** Trả về người còn lại nếu `me` là thành viên; ngược lại 404 (không lộ sự tồn tại của hội thoại). */
  async peerOf(me: string, conversationId: string): Promise<string> {
    const c = await this.db.selectFrom('conversations').select(['user_a', 'user_b']).where('id', '=', conversationId).executeTakeFirst();
    if (!c || (c.user_a !== me && c.user_b !== me)) throw notFound();
    return c.user_a === me ? c.user_b : c.user_a;
  }

  async send(me: string, input: SendInput): Promise<SentMessage> {
    const body = (input.body ?? '').trim();
    const mediaIds = input.mediaIds ?? [];
    if (!body && !mediaIds.length) throw new AppError(422, 'empty_message', 'Tin nhắn trống');
    if (body.length > MAX_BODY) throw new AppError(422, 'message_too_long', `Tối đa ${MAX_BODY} ký tự`);
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body)) throw new AppError(422, 'invalid_characters', 'Tin nhắn chứa ký tự không hợp lệ');
    if (mediaIds.length > MAX_MEDIA || new Set(mediaIds).size !== mediaIds.length) throw new AppError(422, 'invalid_media', `Tối đa ${MAX_MEDIA} ảnh, không trùng`);

    const peer = await this.peerOf(me, input.conversationId);
    if (await this.isBlockedEitherWay(me, peer)) throw new AppError(403, 'blocked', 'Không thể nhắn tin với người dùng này');
    const peerUser = await this.users.findById(peer);
    if (!peerUser || peerUser.status !== 'active') throw new AppError(403, 'peer_unavailable', 'Người nhận không khả dụng');
    for (const id of mediaIds) await this.media.assertReady(me, id, 'chat');

    const rl = await this.limiter.hit(`chat_send:${me}`, SEND_LIMIT.count, SEND_LIMIT.windowSec);
    if (!rl.allowed) throw new AppError(429, 'rate_limited', 'Bạn gửi quá nhanh, hãy chậm lại', rl.retryAfterSec);

    const result = await this.db.transaction().execute(async (trx) => {
      // Khóa dòng hội thoại: serialize mọi lần gửi trong cùng hội thoại, nên seq tuần tự, không trùng, không hở.
      await trx.selectFrom('conversations').select('id').where('id', '=', input.conversationId).forUpdate().executeTakeFirstOrThrow();
      const dup = await trx.selectFrom('message_dedup').select(['message_id', 'seq']).where('conversation_id', '=', input.conversationId)
        .where('sender_id', '=', me).where('client_msg_id', '=', input.clientMsgId).executeTakeFirst();
      if (dup) return { id: dup.message_id, seq: Number(dup.seq), createdAt: null as Date | null, duplicate: true };

      const c = await trx.updateTable('conversations').set((eb) => ({ last_seq: eb('last_seq', '+', 1 as any), last_message_at: new Date() }))
        .where('id', '=', input.conversationId).returning('last_seq').executeTakeFirstOrThrow();
      const seq = String(c.last_seq);
      const m = await trx.insertInto('messages').values({ conversation_id: input.conversationId, seq, sender_id: me, body, media_ids: mediaIds })
        .returning(['id', 'created_at']).executeTakeFirstOrThrow();
      await trx.insertInto('message_dedup').values({ conversation_id: input.conversationId, sender_id: me, client_msg_id: input.clientMsgId, message_id: m.id, seq }).execute();
      await trx.insertInto('conversation_reads').values({ conversation_id: input.conversationId, user_id: me, last_read_seq: seq })
        .onConflict((oc) => oc.columns(['conversation_id', 'user_id']).doUpdateSet({ last_read_seq: seq })).execute(); // tin của mình không tính chưa đọc
      return { id: m.id, seq: Number(seq), createdAt: m.created_at, duplicate: false };
    });

    const sent: SentMessage = { id: result.id, conversationId: input.conversationId, seq: result.seq, senderId: me, createdAt: (result.createdAt ?? new Date()).toISOString(), duplicate: result.duplicate };
    if (!result.duplicate) {
      const urls = await this.media.thumbUrls(mediaIds);
      await this.events.publishToUsers([me, peer], {
        t: 'msg', conv: input.conversationId, id: sent.id, seq: sent.seq, from: me, cid: input.clientMsgId, body,
        media: mediaIds.map((id) => ({ id, thumbUrl: urls.get(id) ?? null })), at: sent.createdAt,
      });
    }
    return sent;
  }

  /** Lịch sử và bù tin theo seq. Chỉ thành viên mới đọc được. */
  async history(me: string, conversationId: string, o: { after?: number; before?: number; limit: number }) {
    await this.peerOf(me, conversationId);
    let q = this.db.selectFrom('messages').select(['id', 'seq', 'sender_id', 'body', 'media_ids', 'created_at']).where('conversation_id', '=', conversationId).limit(o.limit);
    q = o.after !== undefined ? q.where('seq', '>', String(o.after)).orderBy('seq', 'asc') : (o.before !== undefined ? q.where('seq', '<', String(o.before)) : q).orderBy('seq', 'desc');
    const rows = await q.execute();
    if (o.after === undefined) rows.reverse(); // luôn trả theo thứ tự tăng dần
    const thumbs = await this.media.thumbUrls(rows.flatMap((r) => r.media_ids));
    return rows.map((r) => ({
      id: r.id, seq: Number(r.seq), from: r.sender_id, body: r.body, at: r.created_at,
      media: r.media_ids.map((id) => ({ id, thumbUrl: thumbs.get(id) ?? null })),
    }));
  }

  async listConversations(me: string, limit: number) {
    const r = await sql<any>`
      SELECT c.id, c.last_seq, c.last_message_at, u.username, u.display_name,
             GREATEST(c.last_seq - COALESCE(cr.last_read_seq, 0), 0) AS unread,
             (SELECT left(m.body, 80) FROM messages m WHERE m.conversation_id = c.id AND m.seq = c.last_seq ORDER BY m.created_at DESC LIMIT 1) AS preview
      FROM conversations c
      JOIN users u ON u.id = CASE WHEN c.user_a = ${me}::uuid THEN c.user_b ELSE c.user_a END
      LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = ${me}::uuid
      WHERE (c.user_a = ${me}::uuid OR c.user_b = ${me}::uuid) AND c.last_seq > 0
      ORDER BY c.last_message_at DESC NULLS LAST, c.id LIMIT ${limit}`.execute(this.db);
    return r.rows.map((x: any) => ({ id: x.id, peer: { username: x.username, displayName: x.display_name }, unread: Number(x.unread), lastSeq: Number(x.last_seq), preview: x.preview ?? '', lastMessageAt: x.last_message_at }));
  }

  async markRead(me: string, conversationId: string, seq: number): Promise<number> {
    const peer = await this.peerOf(me, conversationId);
    const c = await this.db.selectFrom('conversations').select('last_seq').where('id', '=', conversationId).executeTakeFirstOrThrow();
    const upto = Math.min(seq, Number(c.last_seq)); // không đánh dấu vượt quá tin hiện có
    const r = await sql<{ last_read_seq: string }>`
      INSERT INTO conversation_reads (conversation_id, user_id, last_read_seq) VALUES (${conversationId}::uuid, ${me}::uuid, ${upto})
      ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_seq = GREATEST(conversation_reads.last_read_seq, EXCLUDED.last_read_seq)
      RETURNING last_read_seq`.execute(this.db);
    const finalSeq = Number(r.rows[0].last_read_seq);
    await this.events.publishToUsers([peer], { t: 'read', conv: conversationId, by: me, seq: finalSeq });
    return finalSeq;
  }

  async block(me: string, username: string) {
    const u = await this.users.findByUsername(username);
    if (!u) throw new AppError(404, 'user_not_found', 'Không tìm thấy người dùng');
    if (u.id === me) throw new AppError(422, 'cannot_block_self', 'Không thể tự chặn mình');
    await this.db.insertInto('user_blocks').values({ blocker_id: me, blocked_id: u.id }).onConflict((oc) => oc.doNothing()).execute();
    await this.events.publishToUsers([u.id], { t: 'blocked', by: me });
  }

  async unblock(me: string, username: string) {
    const u = await this.users.findByUsername(username);
    if (!u) throw new AppError(404, 'user_not_found', 'Không tìm thấy người dùng');
    await this.db.deleteFrom('user_blocks').where('blocker_id', '=', me).where('blocked_id', '=', u.id).execute();
  }

  async listBlocks(me: string) {
    const r = await sql<{ username: string }>`SELECT u.username FROM user_blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ${me}::uuid ORDER BY b.created_at DESC`.execute(this.db);
    return r.rows.map((x) => x.username);
  }

  async report(me: string, input: { conversationId: string; reason: string; messageId?: string }) {
    const peer = await this.peerOf(me, input.conversationId);
    await this.db.insertInto('chat_reports').values({ reporter_id: me, target_user_id: peer, conversation_id: input.conversationId, message_id: input.messageId ?? null, reason: input.reason }).execute();
  }

  async presence(ids: string[]): Promise<Record<string, boolean>> {
    if (!ids.length) return {};
    const vals = await this.redis.mget(ids.map((i) => `presence:${i}`));
    return Object.fromEntries(ids.map((id, i) => [id, vals[i] !== null]));
  }

  /** Tạo partition cho vài tháng tới (gọi định kỳ ở worker). */
  async ensurePartitions(months = 3): Promise<number> {
    const r = await sql<{ n: number }>`SELECT chat_ensure_partitions(${months}) AS n`.execute(this.db);
    return r.rows[0].n;
  }
}
