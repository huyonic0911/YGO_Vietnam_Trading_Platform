import { Inject, Injectable } from '@nestjs/common';
import { Kysely, Selectable } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database, UsersTable } from '../../db/schema';
import type { Executor } from '../audit/audit.service';

export type User = Selectable<UsersTable>;

export interface NewUser {
  username: string;
  email?: string | null;
  passwordHash: string | null;
  displayName: string;
}

/** Chủ sở hữu bảng `users`. Module khác chỉ truy cập qua service này. */
@Injectable()
export class UsersService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  async create(input: NewUser, trx?: Executor): Promise<User> {
    try {
      return await (trx ?? this.db)
        .insertInto('users')
        .values({
          username: input.username.toLowerCase(),
          email: input.email ? input.email.toLowerCase() : null,
          password_hash: input.passwordHash,
          display_name: input.displayName,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    } catch (e: any) {
      if (e?.code === '23505') {
        const field = String(e.constraint).includes('email') ? 'email' : 'username';
        throw new AppError(409, `${field}_taken`, field === 'email' ? 'Email đã được dùng' : 'Tên đăng nhập đã được dùng');
      }
      throw e;
    }
  }

  findByUsername(username: string): Promise<User | undefined> {
    return this.db.selectFrom('users').selectAll().where('username', '=', username.toLowerCase()).executeTakeFirst();
  }

  findById(id: string): Promise<User | undefined> {
    return this.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
  }

  /** Vô hiệu hóa mọi access token đang lưu hành của user. */
  async bumpTokenVersion(id: string): Promise<void> {
    await this.db
      .updateTable('users')
      .set((eb) => ({ token_version: eb('token_version', '+', 1), updated_at: new Date() }))
      .where('id', '=', id)
      .execute();
  }

  async search(opts: { q?: string; limit: number }) {
    let qb = this.db
      .selectFrom('users')
      .select(['id', 'username', 'display_name', 'email', 'role', 'status', 'created_at'])
      .orderBy('created_at', 'desc')
      .limit(opts.limit);
    if (opts.q) qb = qb.where('username', 'like', `${opts.q.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`);
    return qb.execute();
  }

  async setStatus(id: string, status: User['status'], trx?: Executor): Promise<void> {
    await (trx ?? this.db)
      .updateTable('users')
      .set((eb) => ({ status, token_version: eb('token_version', '+', 1), updated_at: new Date() }))
      .where('id', '=', id)
      .execute();
  }

  async setRole(id: string, role: User['role'], trx?: Executor): Promise<void> {
    await (trx ?? this.db)
      .updateTable('users')
      .set((eb) => ({ role, token_version: eb('token_version', '+', 1), updated_at: new Date() }))
      .where('id', '=', id)
      .execute();
  }

  async updateDisplayName(id: string, displayName: string, trx?: Executor): Promise<void> {
    await (trx ?? this.db)
      .updateTable('users')
      .set({ display_name: displayName, updated_at: new Date() })
      .where('id', '=', id)
      .execute();
  }
}
