import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createServer } from 'http';
import { ChatGateway } from './modules/chat/chat.gateway';
import { WsAppModule } from './ws.module';

const DRAIN_MS = Number(process.env.WS_DRAIN_MS ?? 10_000);

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WsAppModule);
  const log = new Logger('WsGateway');
  const gateway = app.get(ChatGateway);
  const server = createServer((req, res) => {
    if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ status: 'ok', connections: gateway.connectionCount })); }
    res.writeHead(404); res.end();
  });
  gateway.attach(server);
  const port = Number(process.env.WS_PORT ?? 3002);
  server.listen(port, '0.0.0.0', () => log.log(`đang lắng nghe :${port}`));

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    log.log(`tắt êm: drain ${DRAIN_MS}ms`);
    await gateway.drain(DRAIN_MS);
    server.close();
    await gateway.close();
    await app.close();
    process.exit(0);
  };
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, stop);
}
bootstrap();
