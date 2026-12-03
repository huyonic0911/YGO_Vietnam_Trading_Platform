import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AuctionCloser } from './modules/auctions/auction-closer.service';
import { DealsService } from './modules/deals/deals.service';
import { HoldingService } from './modules/deals/holding.service';
import { StatsService } from './modules/stats/stats.service';
import { BidWriter } from './modules/auctions/bid-writer.service';
import { ChatService } from './modules/chat/chat.service';
import { MediaProcessor } from './modules/media/media.processor';
import { MediaService } from './modules/media/media.service';
import { WorkerModule } from './worker.module';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Worker: các vòng lặp độc lập, mỗi vòng tự bắt lỗi và thử lại, nên một vòng hỏng không kéo các vòng khác chết:
 *  - bid-writer: Stream -> PG (liên tục, chặn tối đa 1 giây khi rỗng)
 *  - auctions: mở phiên tới giờ + chốt lot tới hạn (500 ms)
 *  - reconcile: lưới an toàn, không bao giờ để kẹt phiên (30 giây)
 *  - media: xử lý ảnh + dọn upload quá hạn
 *  - maintenance: tạo partition chat (mỗi giờ)
 * Tắt êm khi nhận SIGTERM/SIGINT: các vòng dừng sau lượt hiện tại; mọi bước đều idempotent nên dừng giữa chừng cũng an toàn.
 */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  const log = new Logger('Worker');
  const writer = app.get(BidWriter);
  const closer = app.get(AuctionCloser);
  const processor = app.get(MediaProcessor);
  const media = app.get(MediaService);
  const chat = app.get(ChatService);
  const holding = app.get(HoldingService);
  const deals = app.get(DealsService);
  const stats = app.get(StatsService);
  let running = true;
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { running = false; });

  const loop = (name: string, everyMs: number, fn: () => Promise<unknown>) => (async () => {
    while (running) {
      const t0 = Date.now();
      try { await fn(); } catch (e) { log.error(`[${name}] ${(e as Error).stack ?? e}`); await sleep(2000); }
      const rest = everyMs - (Date.now() - t0);
      if (rest > 0 && running) await sleep(rest);
    }
  })();

  let lastSweep = 0;
  await Promise.all([
    loop('bid-writer', 0, async () => { if ((await writer.processBatch({ blockMs: 1000 })) === 0) await sleep(50); }),
    loop('auctions', 500, () => closer.tick()),
    loop('reconcile', 30_000, () => closer.reconcile()),
    loop('media', 1000, async () => {
      if (Date.now() - lastSweep > 60_000) { lastSweep = Date.now(); const n = await media.sweepExpired(); if (n) log.log(`đã dọn ${n} upload quá hạn`); }
      if (!(await processor.processNext())) await sleep(500);
    }),
    loop('deals', 30_000, async () => { await holding.tick(); await deals.tick(); }),
    // Đối soát user_stats với deals mỗi ngày (nguồn sự thật là deals)
    loop('stats-reconcile', 24 * 3_600_000, async () => { const r = await stats.reconcile(); if (r.corrected) log.warn(`đối soát user_stats đã sửa ${r.corrected}/${r.users} người dùng`); }),
    loop('maintenance', 3_600_000, async () => { const n = await chat.ensurePartitions(3); if (n) log.log(`đã tạo ${n} partition chat`); }),
  ]);
  await app.close();
}
bootstrap();
