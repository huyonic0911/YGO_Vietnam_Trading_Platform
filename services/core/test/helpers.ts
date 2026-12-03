import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes, randomInt } from 'crypto';
import { Kysely } from 'kysely';
import request from 'supertest';

process.env.TRUST_CF_HEADER = 'true'; // test giả lập IP qua CF-Connecting-IP
// eslint-disable-next-line import/first
import { AppModule } from '../src/app.module';
import { DB } from '../src/db/db.module';
import { configureHttp } from '../src/http-setup';
import { Database } from '../src/db/schema';

export const randomIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

export type Http = (ip?: string) => {
  get: (u: string) => request.Test;
  post: (u: string) => request.Test;
  put: (u: string) => request.Test;
  delete: (u: string) => request.Test;
  patch: (u: string) => request.Test;
};

export async function createApp(
  override?: (b: ReturnType<typeof Test.createTestingModule>) => void,
  extraImports: any[] = [],
) {
  const builder = Test.createTestingModule({ imports: [AppModule, ...extraImports] });
  override?.(builder);
  const mod = await builder.compile();
  const app: INestApplication = mod.createNestApplication();
  configureHttp(app);
  await app.init();
  const db = app.get<Kysely<Database>>(DB);
  // Mỗi request mặc định một IP riêng để các test không dùng chung bộ đếm rate limit.
  const http: Http = (ip = randomIp()) => ({
    get: (u) => request(app.getHttpServer()).get(u).set('CF-Connecting-IP', ip),
    post: (u) => request(app.getHttpServer()).post(u).set('CF-Connecting-IP', ip),
    put: (u) => request(app.getHttpServer()).put(u).set('CF-Connecting-IP', ip),
    delete: (u) => request(app.getHttpServer()).delete(u).set('CF-Connecting-IP', ip),
    patch: (u) => request(app.getHttpServer()).patch(u).set('CF-Connecting-IP', ip),
  });
  return { app, db, http };
}

export const uniq = (p = 'u') => `${p}_${randomBytes(5).toString('hex')}`;

export async function registerUser(http: Http, over: Record<string, unknown> = {}, ip?: string) {
  const username = uniq();
  const password = 'correct-horse-battery';
  const res = await http(ip).post('/auth/register').send({ username, password, ...over });
  return { username, password, res, body: res.body };
}

// ---- Dùng chung cho test cần moderator/admin đã bật 2FA ----
import { base32Decode, hotp, stepAt } from '../src/modules/auth/totp';

export const totpNow = (secretB32: string, stepOffset = 0) => hotp(base32Decode(secretB32), stepAt(Date.now()) + stepOffset);

export async function makeStaff(http: Http, role: 'moderator' | 'admin', db: Kysely<Database>) {
  const { body, username, password } = await registerUser(http);
  const id = body.user.id as string;
  await db.updateTable('users').set({ role }).where('id', '=', id).execute();
  const setup = await http().post('/auth/mfa/setup').set('Authorization', `Bearer ${body.accessToken}`);
  const enable = await http()
    .post('/auth/mfa/enable')
    .set('Authorization', `Bearer ${body.accessToken}`)
    .send({ code: totpNow(setup.body.secret) });
  return { id, username, password, auth: `Bearer ${enable.body.accessToken}` as string };
}

export async function makeUser(http: Http) {
  const { body, username, password } = await registerUser(http);
  return { id: body.user.id as string, username, password, auth: `Bearer ${body.accessToken}` };
}

// ---- Dữ liệu catalog mẫu (catalog của DB test rỗng) ----
import { randomUUID } from 'crypto';
import { sql } from 'kysely';

export async function seedCard(
  db: Kysely<Database>,
  o: { name?: string; type?: string; attribute?: string | null; level?: number | null; rarity?: string; setCode?: string } = {},
) {
  const cardId = randomUUID();
  const name = o.name ?? `Card ${uniq('c')}`;
  await sql`INSERT INTO cards (id, card_type, attribute, level, name_en) VALUES (${cardId}::uuid, ${o.type ?? 'monster'}, ${o.attribute === undefined ? 'DARK' : o.attribute}, ${o.level === undefined ? 8 : o.level}, ${name})`.execute(db);
  await sql`INSERT INTO card_texts (card_id, lang, name) VALUES (${cardId}::uuid, 'en', ${name})`.execute(db);
  const setId = randomUUID();
  await sql`INSERT INTO sets (id, name_en, names) VALUES (${setId}::uuid, ${'Set ' + name}, '{}'::jsonb)`.execute(db);
  const entryId = randomUUID();
  await sql`INSERT INTO printings (entry_id, locale, edition, set_id, card_id, set_code, rarity) VALUES (${entryId}::uuid, 'en', '1st', ${setId}::uuid, ${cardId}::uuid, ${o.setCode ?? 'TST-EN001'}, ${o.rarity ?? 'Ultra Rare'})`.execute(db);
  return { cardId, name, printing: { entryId, locale: 'en', edition: '1st' } };
}

/** Tạo một media listing đã ready (bỏ qua S3) cho người dùng, trả về id. */
export async function seedReadyMedia(db: Kysely<Database>, ownerId: string, purpose: 'listing' | 'avatar' = 'listing') {
  const id = randomUUID();
  await db.insertInto('media').values({
    id, owner_id: ownerId, purpose, status: 'ready', declared_type: 'image/jpeg', declared_size: '100', quarantine_key: `q/${id}`,
    public_key: `${purpose}/${id}.webp`, thumb_key: `${purpose}/${id}_thumb.webp`, width: 10, height: 10, size: '50', expires_at: new Date(Date.now() + 3600e3),
  }).execute();
  return id;
}

// ---- Dữ liệu deal tổng hợp (bỏ qua luồng nghiệp vụ để kiểm tra riêng thống kê/giá) ----
export type DealStatus = 'open' | 'completed' | 'unconfirmed' | 'bom_reported' | 'bom_confirmed' | 'disputed' | 'cancelled' | 'void';

export async function seedListingSold(db: Kysely<Database>, sellerId: string, o: { cardId: string; condition?: string; price: number; printing?: { entryId: string; locale: string; edition: string } }) {
  const id = randomUUID();
  await sql`INSERT INTO listing_items (id, seller_id, card_id, printing_entry_id, printing_locale, printing_edition, condition, price, status, channel, published_at, sold_at)
    VALUES (${id}::uuid, ${sellerId}::uuid, ${o.cardId}::uuid, ${o.printing?.entryId ?? null}, ${o.printing?.locale ?? null}, ${o.printing?.edition ?? null}, ${o.condition ?? 'NM'}, ${o.price}, 'sold', 'fixed', now(), now())`.execute(db);
  return id;
}

export async function seedDeal(db: Kysely<Database>, o: {
  buyer: string; seller: string; amount?: number; status?: DealStatus; completedAt?: Date; bomAgainst?: string; updatedAt?: Date;
  items?: { listingId: string; price: number }[];
}) {
  const status = o.status ?? 'completed';
  const amount = o.amount ?? (o.items ? o.items.reduce((s, i) => s + i.price, 0) : 50_000);
  const gid = randomUUID();
  await db.insertInto('holding_groups').values({ id: gid, buyer_id: o.buyer, seller_id: o.seller, status: status === 'completed' ? 'completed' : 'negotiating', shipping_fee: null, expires_at: new Date(Date.now() + 86_400_000), reminded_at: null, negotiating_at: new Date(), closed_at: null }).execute();
  for (const it of o.items ?? []) {
    await db.insertInto('holding_items').values({ group_id: gid, listing_id: it.listingId, price: String(it.price), source: 'fixed', source_ref: null, released_at: null }).execute();
  }
  const done = o.completedAt ?? new Date();
  const row = await db.insertInto('deals').values({
    group_id: gid, buyer_id: o.buyer, seller_id: o.seller, amount: String(amount), shipping_fee: null, status,
    buyer_confirmed_at: status === 'completed' ? done : null, seller_confirmed_at: status === 'completed' ? done : null, first_confirmed_at: status === 'completed' ? done : null,
    reminded_day2_at: null, reminded_day5_at: null, completed_at: status === 'completed' ? done : null,
    reported_by: null, reported_at: null, report_reason: null, contest_until: null, response_text: null, bom_against: o.bomAgainst ?? null,
    resolution_note: null, resolved_by: null, voided_at: status === 'void' ? new Date() : null, updated_at: o.updatedAt ?? new Date(),
  }).returning('id').executeTakeFirstOrThrow();
  return row.id;
}

/** Tạo nhanh `n` người dùng bằng SQL (không mật khẩu). */
export async function quickUsers(db: Kysely<Database>, n: number): Promise<string[]> {
  const ids = Array.from({ length: n }, () => randomUUID());
  await sql`INSERT INTO users (id, username, display_name) SELECT u, 'q_' || substr(replace(u::text, '-', ''), 1, 12), 'Q' FROM unnest(${ids}::uuid[]) AS u`.execute(db);
  return ids;
}
