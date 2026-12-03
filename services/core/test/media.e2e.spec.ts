import { INestApplication } from '@nestjs/common';
import { crc32 } from 'zlib';
import { Kysely, sql } from 'kysely';
import sharp from 'sharp';
import { Database } from '../src/db/schema';
import { MediaProcessor } from '../src/modules/media/media.processor';
import { MediaService } from '../src/modules/media/media.service';
import { StorageService } from '../src/modules/media/storage.service';
import { createApp, Http, makeUser, registerUser } from './helpers';

const jpeg = (w = 200, h = 150) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 30, b: 30 } } }).jpeg().toBuffer();
const png = (w = 64, h = 64) => sharp({ create: { width: w, height: h, channels: 3, background: '#3366cc' } }).png().toBuffer();

/** PNG hợp lệ về cú pháp nhưng khai kích thước khổng lồ (decompression bomb): chỉ vài chục byte. */
function bombPng(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])), chunk('IEND', Buffer.alloc(0))]);
}

describe('Media lõi (2.8)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  let storage: StorageService;
  let processor: MediaProcessor;
  let media: MediaService;
  beforeAll(async () => {
    ({ app, db, http } = await createApp());
    storage = app.get(StorageService);
    processor = app.get(MediaProcessor);
    media = app.get(MediaService);
  });
  afterAll(() => app.close());

  type U = { id: string; auth: string };
  const create = (u: U, body: object) => http().post('/media').set('Authorization', u.auth).send(body);
  const putTo = (url: string, body: Buffer, type: string) => fetch(url, { method: 'PUT', headers: { 'Content-Type': type }, body: new Uint8Array(body) });
  const complete = (u: U, id: string) => http().post(`/media/${id}/complete`).set('Authorization', u.auth);
  const getMedia = (u: U, id: string) => http().get(`/media/${id}`).set('Authorization', u.auth);

  /** Toàn bộ luồng: presign -> PUT -> complete -> worker. */
  async function upload(u: U, buf: Buffer, over: { purpose?: string; type?: string; declaredSize?: number } = {}) {
    const type = over.type ?? 'image/jpeg';
    const c = await create(u, { purpose: over.purpose ?? 'listing', contentType: type, size: over.declaredSize ?? buf.length });
    expect(c.status).toBe(201);
    expect((await putTo(c.body.uploadUrl, buf, type)).ok).toBe(true);
    const done = await complete(u, c.body.id);
    if (done.status === 202) await processor.processAll();
    return { id: c.body.id as string, create: c, done, final: (await getMedia(u, c.body.id)).body };
  }
  const publicObject = (key: string) => storage.get(storage.publicBucket, key, 20 * 1024 * 1024);
  const keyOf = (url: string) => url.replace(/^.*\/ygo-public\//, '');

  describe('cấp URL upload', () => {
    it('URL PUT trỏ vào quarantine/{userId}/..., có chữ ký, hết hạn 5 phút, ràng buộc type + length', async () => {
      const u = await makeUser(http);
      const r = await create(u, { purpose: 'avatar', contentType: 'image/png', size: 1234 });
      expect(r.status).toBe(201);
      const url = new URL(r.body.uploadUrl);
      expect(url.pathname).toBe(`/ygo-quarantine/quarantine/${u.id}/${r.body.id}`);
      expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
      expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
      expect(url.searchParams.get('X-Amz-SignedHeaders')).toMatch(/content-length/);
      expect(url.searchParams.get('X-Amz-SignedHeaders')).toMatch(/content-type/);
      expect([...url.searchParams.keys()].some((k) => /checksum/i.test(k))).toBe(false);
      expect(r.body.headers).toEqual({ 'Content-Type': 'image/png' });
    });

    it.each([
      ['SVG', { contentType: 'image/svg+xml' }],
      ['GIF', { contentType: 'image/gif' }],
      ['HTML', { contentType: 'text/html' }],
      ['PDF', { contentType: 'application/pdf' }],
      ['mục đích lạ', { purpose: 'admin' }],
      ['kích thước 0', { size: 0 }],
      ['quá 10 MB', { size: 10 * 1024 * 1024 + 1 }],
      ['kích thước không nguyên', { size: 10.5 }],
      ['kích thước dạng chuỗi', { size: '100' }],
      ['trường lạ', { owner: 'x' }],
    ])('422 khi %s', async (_n, over) => {
      const u = await makeUser(http);
      const r = await create(u, { purpose: 'listing', contentType: 'image/jpeg', size: 100, ...over });
      expect([_n, r.status]).toEqual([_n, 422]);
    });

    it('cần đăng nhập; tối đa 20 upload đang chờ', async () => {
      expect((await http().post('/media').send({})).status).toBe(401);
      const u = await makeUser(http);
      for (let i = 0; i < 20; i++) expect((await create(u, { purpose: 'listing', contentType: 'image/jpeg', size: 10 })).status).toBe(201);
      const r = await create(u, { purpose: 'listing', contentType: 'image/jpeg', size: 10 });
      expect([r.status, r.body.error.code]).toEqual([429, 'too_many_pending']);
    });
  });

  describe('xử lý ảnh hợp lệ', () => {
    it('JPEG -> WebP + thumbnail ở bucket public; bản gốc ở quarantine bị xóa', async () => {
      const u = await makeUser(http);
      const r = await upload(u, await jpeg(800, 600));
      expect(r.final).toMatchObject({ status: 'ready', width: 800, height: 600, rejectReason: null });
      const main = await publicObject(keyOf(r.final.url));
      const thumb = await publicObject(keyOf(r.final.thumbUrl));
      expect(main.subarray(0, 4).toString()).toBe('RIFF');
      expect(main.subarray(8, 12).toString()).toBe('WEBP');
      expect((await sharp(thumb).metadata()).width).toBe(320);
      expect(await storage.head(storage.quarantine, `quarantine/${u.id}/${r.id}`)).toBeNull();
      const row = await db.selectFrom('media_jobs').selectAll().where('media_id', '=', r.id).executeTakeFirstOrThrow();
      expect(row).toMatchObject({ state: 'done', attempts: 1 });
    });

    it('PNG và WebP cũng được chấp nhận', async () => {
      const u = await makeUser(http);
      expect((await upload(u, await png(), { type: 'image/png' })).final.status).toBe('ready');
      const webp = await sharp({ create: { width: 50, height: 50, channels: 3, background: '#fff' } }).webp().toBuffer();
      expect((await upload(u, webp, { type: 'image/webp' })).final.status).toBe('ready');
    });

    it('kích thước theo mục đích: avatar 512x512 (cắt), cover 1600x600, listing co về ≤2048 và không phóng to', async () => {
      const u = await makeUser(http);
      const a = await upload(u, await jpeg(1000, 600), { purpose: 'avatar' });
      expect([a.final.width, a.final.height]).toEqual([512, 512]);
      const c = await upload(u, await jpeg(3000, 1200), { purpose: 'cover' });
      expect([c.final.width, c.final.height]).toEqual([1600, 600]);
      const big = await upload(u, await jpeg(4000, 3000), { purpose: 'listing' });
      expect([big.final.width, big.final.height]).toEqual([2048, 1536]);
      const small = await upload(u, await jpeg(100, 80), { purpose: 'listing' });
      expect([small.final.width, small.final.height]).toEqual([100, 80]);
    });

    it('xóa EXIF/GPS khỏi ảnh công khai nhưng vẫn áp dụng hướng xoay', async () => {
      const u = await makeUser(http);
      const withGps = await sharp({ create: { width: 200, height: 100, channels: 3, background: '#0a0' } })
        .withExif({ IFD0: { Make: 'CameraCo', Copyright: 'bi-mat' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '10/1 46/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '106/1 42/1 0/1' } })
        .withMetadata({ orientation: 6 }).jpeg().toBuffer();
      expect((await sharp(withGps).metadata()).exif).toBeDefined(); // điều kiện tiên quyết: ảnh gốc CÓ exif
      const r = await upload(u, withGps);
      const out = await publicObject(keyOf(r.final.url));
      const meta = await sharp(out).metadata();
      expect(meta.exif).toBeUndefined();
      expect(out.includes(Buffer.from('CameraCo'))).toBe(false);
      expect(out.includes(Buffer.from('GPS'))).toBe(false);
      expect([r.final.width, r.final.height]).toEqual([100, 200]); // orientation 6 => xoay 90°
    });
  });

  describe('tệp độc hại / không hợp lệ bị từ chối', () => {
    const expectRejected = async (u: U, buf: Buffer, reason: string, over = {}) => {
      const r = await upload(u, buf, over);
      expect([r.final.status, r.final.rejectReason]).toEqual(['rejected', reason]);
      expect(r.final.url).toBeNull();
      expect(await storage.head(storage.quarantine, `quarantine/${u.id}/${r.id}`)).toBeNull(); // đã xóa khỏi quarantine
      return r;
    };

    it('polyglot: JPEG hợp lệ kèm mã độc nối đuôi -> ảnh công khai không còn dữ liệu thừa', async () => {
      const u = await makeUser(http);
      const payload = Buffer.from("<?php system($_GET['c']); ?><script>alert(1)</script>PK\x03\x04");
      const r = await upload(u, Buffer.concat([await jpeg(), payload]));
      expect(r.final.status).toBe('ready');
      const out = await publicObject(keyOf(r.final.url));
      expect(out.includes(Buffer.from('system($_GET'))).toBe(false);
      expect(out.includes(Buffer.from('<script>'))).toBe(false);
      expect(out.includes(Buffer.from('PK\x03\x04'))).toBe(false);
    });

    it('SVG/HTML/ZIP/văn bản giả dạng ảnh -> invalid_image', async () => {
      const u = await makeUser(http);
      for (const body of [
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        '<!doctype html><script>alert(1)</script>',
        'GIF89a<script>alert(1)</script>',
        'PK\x03\x04 trong zip',
        '',
      ].filter(Boolean)) {
        await expectRejected(u, Buffer.from(body, 'latin1'), 'invalid_image');
      }
    });

    it('khai PNG nhưng thực là JPEG -> type_mismatch', async () => {
      await expectRejected(await makeUser(http), await jpeg(), 'type_mismatch', { type: 'image/png' });
    });

    it('JPEG bị cắt cụt/hỏng -> invalid_image', async () => {
      const buf = await jpeg(400, 400);
      const bad = Buffer.concat([buf.subarray(0, 300), Buffer.alloc(200, 0xab)]);
      await expectRejected(await makeUser(http), bad, 'invalid_image');
    });

    it('decompression bomb (PNG vài chục byte khai 30000x30000) bị chặn nhanh, không cạn RAM', async () => {
      const t0 = Date.now();
      await expectRejected(await makeUser(http), bombPng(30000, 30000), 'invalid_image', { type: 'image/png' });
      expect(Date.now() - t0).toBeLessThan(5000);
    });

    it('khai kích thước nhỏ nhưng tải lên lớn hơn -> bị từ chối ngay ở bước complete', async () => {
      const u = await makeUser(http);
      const buf = await jpeg(300, 300);
      const c = await create(u, { purpose: 'listing', contentType: 'image/jpeg', size: 1000 });
      await putTo(c.body.uploadUrl, buf, 'image/jpeg'); // S3Mock không ép Content-Length nên PUT vẫn qua: server phải tự kiểm tra
      const done = await complete(u, c.body.id);
      expect([done.status, done.body.error.code]).toEqual([422, 'size_mismatch']);
      expect((await getMedia(u, c.body.id)).body).toMatchObject({ status: 'rejected', rejectReason: 'size_mismatch' });
      expect(await storage.head(storage.quarantine, `quarantine/${u.id}/${c.body.id}`)).toBeNull();
    });

    it('TOCTOU: đổi tệp thành lớn hơn sau khi complete, trước khi worker chạy -> size_mismatch', async () => {
      const u = await makeUser(http);
      const buf = await jpeg();
      const c = await create(u, { purpose: 'listing', contentType: 'image/jpeg', size: buf.length });
      await putTo(c.body.uploadUrl, buf, 'image/jpeg');
      expect((await complete(u, c.body.id)).status).toBe(202);
      await storage.put(storage.quarantine, `quarantine/${u.id}/${c.body.id}`, Buffer.concat([buf, Buffer.alloc(50_000, 1)]), 'image/jpeg');
      await processor.processAll();
      expect((await getMedia(u, c.body.id)).body).toMatchObject({ status: 'rejected', rejectReason: 'size_mismatch' });
    });
  });

  describe('trạng thái & phân quyền', () => {
    it('complete khi chưa upload -> 409 not_uploaded; hoàn tất rồi gọi lại -> 409', async () => {
      const u = await makeUser(http);
      const c = await create(u, { purpose: 'listing', contentType: 'image/jpeg', size: 100 });
      const r = await complete(u, c.body.id);
      expect([r.status, r.body.error.code]).toEqual([409, 'not_uploaded']);
      const buf = await jpeg();
      const c2 = await create(u, { purpose: 'listing', contentType: 'image/jpeg', size: buf.length });
      await putTo(c2.body.uploadUrl, buf, 'image/jpeg');
      expect((await complete(u, c2.body.id)).status).toBe(202);
      expect((await complete(u, c2.body.id)).body.error.code).toBe('already_completed');
    });

    it('complete đồng thời: đúng một request thành công, đúng một job', async () => {
      const u = await makeUser(http);
      const buf = await jpeg();
      const c = await create(u, { purpose: 'listing', contentType: 'image/jpeg', size: buf.length });
      await putTo(c.body.uploadUrl, buf, 'image/jpeg');
      const rs = await Promise.all(Array.from({ length: 6 }, () => complete(u, c.body.id)));
      expect(rs.filter((r) => r.status === 202)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409)).toHaveLength(5);
      expect(await db.selectFrom('media_jobs').select('id').where('media_id', '=', c.body.id).execute()).toHaveLength(1);
    });

    it('IDOR: người khác không xem/hoàn tất được media (404, không lộ sự tồn tại); khách bị 401', async () => {
      const a = await makeUser(http);
      const b = await makeUser(http);
      const r = await upload(a, await jpeg());
      expect((await getMedia(b, r.id)).status).toBe(404);
      expect((await complete(b, r.id)).status).toBe(404);
      expect((await http().get(`/media/${r.id}`)).status).toBe(401);
      expect((await getMedia(a, 'khong-phai-uuid')).status).toBe(400);
    });

    it('upload quá hạn: không hoàn tất được (410); worker dọn quarantine và đánh dấu expired', async () => {
      const u = await makeUser(http);
      const buf = await jpeg();
      const c = await create(u, { purpose: 'listing', contentType: 'image/jpeg', size: buf.length });
      await putTo(c.body.uploadUrl, buf, 'image/jpeg');
      await db.updateTable('media').set({ expires_at: new Date(Date.now() - 1000) }).where('id', '=', c.body.id).execute();
      expect((await complete(u, c.body.id)).status).toBe(410);
      // sweepExpired xử lý theo lô (cũ nhất trước); DB dev có thể còn tồn từ các lần chạy trước nên dọn tới hết.
      let swept = 0;
      for (let n = -1; n !== 0 && swept < 5000; ) swept += (n = await media.sweepExpired());
      expect(swept).toBeGreaterThanOrEqual(1);
      expect((await getMedia(u, c.body.id)).body).toMatchObject({ status: 'rejected', rejectReason: 'expired' });
      expect(await storage.head(storage.quarantine, `quarantine/${u.id}/${c.body.id}`)).toBeNull();
    });
  });

  describe('worker: hàng đợi & độ bền', () => {
    async function queued(u: U) {
      const buf = await jpeg();
      const c = await create(u, { purpose: 'listing', contentType: 'image/jpeg', size: buf.length });
      await putTo(c.body.uploadUrl, buf, 'image/jpeg');
      await complete(u, c.body.id);
      return c.body.id as string;
    }
    const job = (id: string) => db.selectFrom('media_jobs').selectAll().where('media_id', '=', id).executeTakeFirstOrThrow();

    it('lỗi tạm thời (S3) được thử lại sau độ trễ rồi thành công', async () => {
      const u = await makeUser(http);
      const id = await queued(u);
      const spy = jest.spyOn(storage, 'get').mockRejectedValueOnce(new Error('network down'));
      await processor.processAll();
      expect(await job(id)).toMatchObject({ state: 'queued', attempts: 1, last_error: 'network down' });
      expect((await getMedia(u, id)).body.status).toBe('uploaded');
      expect(await processor.processNext()).toBe(false); // chưa tới run_after
      await db.updateTable('media_jobs').set({ run_after: new Date() }).where('media_id', '=', id).execute();
      await processor.processAll();
      expect((await getMedia(u, id)).body.status).toBe('ready');
      spy.mockRestore();
    });

    it('lỗi dai dẳng: sau 3 lần thì từ chối processing_failed, job failed', async () => {
      const u = await makeUser(http);
      const id = await queued(u);
      const spy = jest.spyOn(storage, 'get').mockRejectedValue(new Error('s3 sập'));
      for (let i = 0; i < 3; i++) {
        await db.updateTable('media_jobs').set({ run_after: new Date() }).where('media_id', '=', id).execute();
        await processor.processAll();
      }
      spy.mockRestore();
      expect(await job(id)).toMatchObject({ state: 'failed', attempts: 3 });
      expect((await getMedia(u, id)).body).toMatchObject({ status: 'rejected', rejectReason: 'processing_failed' });
    });

    it('job kẹt ở running (worker chết) được nhận lại sau 5 phút', async () => {
      const u = await makeUser(http);
      const id = await queued(u);
      await db.updateTable('media_jobs').set({ state: 'running', locked_at: new Date(Date.now() - 10 * 60_000) }).where('media_id', '=', id).execute();
      await processor.processAll();
      expect((await getMedia(u, id)).body.status).toBe('ready');
    });

    it('nhiều worker chạy song song: mỗi job xử lý đúng một lần', async () => {
      const u = await makeUser(http);
      const ids = await Promise.all(Array.from({ length: 6 }, () => queued(u)));
      await Promise.all([processor.processAll(), processor.processAll(), processor.processAll()]);
      for (const id of ids) {
        expect((await getMedia(u, id)).body.status).toBe('ready');
        expect((await job(id)).attempts).toBe(1);
      }
    });
  });

  describe('gắn ảnh vào hồ sơ', () => {
    const patch = (u: U, body: object) => http().patch('/profile/me').set('Authorization', u.auth).send(body);

    it('gắn avatar/cover đã xử lý xong; hồ sơ công khai trả URL; gỡ bằng null', async () => {
      const u = await registerUser(http).then((r) => ({ id: r.body.user.id as string, auth: `Bearer ${r.body.accessToken}`, username: r.username }));
      const av = await upload(u, await jpeg(600, 600), { purpose: 'avatar' });
      const cv = await upload(u, await jpeg(1600, 600), { purpose: 'cover' });
      const r = await patch(u, { avatarMediaId: av.id, coverMediaId: cv.id });
      expect(r.status).toBe(200);
      expect(r.body.avatarUrl).toBe(av.final.url);
      const pub = await http().get(`/users/${u.username}`);
      expect(pub.body).toMatchObject({ avatarUrl: av.final.url, coverUrl: cv.final.url });
      expect((await patch(u, { avatarMediaId: null })).body.avatarUrl).toBeNull();
    });

    it('từ chối: ảnh của người khác, chưa xử lý xong, bị từ chối, sai mục đích, không tồn tại', async () => {
      const a = await makeUser(http);
      const b = await makeUser(http);
      const others = await upload(a, await jpeg(), { purpose: 'avatar' });
      expect((await patch(b, { avatarMediaId: others.id })).status).toBe(422);
      const pendingMedia = (await create(b, { purpose: 'avatar', contentType: 'image/jpeg', size: 10 })).body.id;
      expect((await patch(b, { avatarMediaId: pendingMedia })).status).toBe(422);
      const rejected = await upload(b, Buffer.from('<svg/>'), { purpose: 'avatar' });
      expect((await patch(b, { avatarMediaId: rejected.id })).status).toBe(422);
      const listing = await upload(b, await jpeg(), { purpose: 'listing' });
      expect((await patch(b, { avatarMediaId: listing.id })).status).toBe(422);
      expect((await patch(b, { avatarMediaId: '00000000-0000-4000-8000-000000000000' })).status).toBe(422);
      expect((await patch(b, { coverMediaId: (await upload(b, await jpeg(), { purpose: 'avatar' })).id })).status).toBe(422);
    });
  });
});
