import { Global, Module, OnApplicationShutdown, Inject } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import { loadEnv } from '../config/env';
import { Database } from './schema';

export const DB = Symbol('DB');

@Global()
@Module({
  providers: [
    {
      provide: DB,
      useFactory: () =>
        new Kysely<Database>({
          dialect: new PostgresDialect({ pool: new Pool({ connectionString: loadEnv().DATABASE_URL, max: 10 }) }),
        }),
    },
  ],
  exports: [DB],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}
  async onApplicationShutdown() {
    await this.db.destroy();
  }
}
