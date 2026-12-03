import { Inject, Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { MediaService } from '../media/media.service';
import { StatsService } from '../stats/stats.service';
import { StrikesService } from '../strikes/strikes.service';
import { LegitLinksService } from '../trust/legit-links.service';
import { TrustService } from '../trust/trust.service';
import { UsersService } from '../users/users.service';

export const CARRIERS = ['ghn', 'ghtk', 'spx', 'viettel_post', 'vnpost', 'jt', 'ninja_van', 'grab', 'ahamove', 'self', 'other'] as const;

export interface ProfilePatch {
  displayName?: string;
  bio?: string;
  shipOnly?: boolean;
  avatarMediaId?: string | null;
  coverMediaId?: string | null;
  carriers?: string[];
  locations?: { province: string; ward: string; street: string; isDefault?: boolean }[];
}

/** Chủ sở hữu `profiles` và `profile_locations`. */
@Injectable()
export class ProfilesService {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    private readonly users: UsersService,
    private readonly trust: TrustService,
    private readonly legit: LegitLinksService,
    private readonly strikes: StrikesService,
    private readonly media: MediaService,
    private readonly stats: StatsService,
  ) {}

  /** Hồ sơ của chính mình (đủ chi tiết). */
  async getOwn(userId: string) {
    const user = (await this.users.findById(userId))!;
    return { ...(await this.load(userId)), username: user.username, displayName: user.display_name, email: user.email };
  }

  /** Hồ sơ công khai theo username; chỉ tài khoản đang hoạt động. Không lộ email/vai trò/trạng thái. */
  async getPublicByUsername(username: string) {
    const user = await this.users.findByUsername(username);
    return user && user.status === 'active' ? this.publicView(user) : this.notFound();
  }

  async update(userId: string, patch: ProfilePatch) {
    // Ảnh phải của chính mình, đã qua kiểm duyệt (ready) và đúng loại; kiểm tra trước khi mở transaction.
    if (patch.avatarMediaId) await this.media.assertReady(userId, patch.avatarMediaId, 'avatar');
    if (patch.coverMediaId) await this.media.assertReady(userId, patch.coverMediaId, 'cover');
    await this.db.transaction().execute(async (trx) => {
        if (patch.displayName !== undefined) await this.users.updateDisplayName(userId, patch.displayName, trx);

        const set: Record<string, unknown> = {};
        if (patch.bio !== undefined) set.bio = patch.bio;
        if (patch.shipOnly !== undefined) set.ship_only = patch.shipOnly;
        if (patch.avatarMediaId !== undefined) set.avatar_media_id = patch.avatarMediaId;
        if (patch.coverMediaId !== undefined) set.cover_media_id = patch.coverMediaId;
        if (patch.carriers !== undefined) set.carriers = [...new Set(patch.carriers)];
        // Luôn bảo đảm có dòng hồ sơ; chỉ cập nhật các trường được gửi lên.
        await trx
          .insertInto('profiles')
          .values({ user_id: userId, ...(set as object) })
          .onConflict((oc) => oc.column('user_id').doUpdateSet({ ...(set as object), updated_at: new Date() }))
          .execute();

        if (patch.locations) {
          await trx.deleteFrom('profile_locations').where('user_id', '=', userId).execute();
          if (patch.locations.length) {
            // Đúng một địa chỉ mặc định: địa chỉ đầu tiên được đánh dấu, nếu không có thì địa chỉ đầu tiên.
            const def = Math.max(0, patch.locations.findIndex((l) => l.isDefault));
            await trx
              .insertInto('profile_locations')
              .values(patch.locations.map((l, i) => ({ user_id: userId, position: i, province: l.province, ward: l.ward, street: l.street, is_default: i === def })))
              .execute();
          }
        }
      });
    return this.getOwn(userId);
  }

  private async load(userId: string) {
    const p = await this.db.selectFrom('profiles').selectAll().where('user_id', '=', userId).executeTakeFirst();
    const urls = await this.media.publicUrls([p?.avatar_media_id ?? null, p?.cover_media_id ?? null]);
    const locs = await this.db
      .selectFrom('profile_locations')
      .select(['province', 'ward', 'street', 'is_default'])
      .where('user_id', '=', userId)
      .orderBy('position')
      .execute();
    const locations = locs.map((l) => ({ province: l.province, ward: l.ward, street: l.street, isDefault: l.is_default }));
    return {
      bio: p?.bio ?? '',
      shipOnly: p?.ship_only ?? false,
      carriers: p?.carriers ?? [],
      locations,
      avatarUrl: urls.get(p?.avatar_media_id ?? '') ?? null,
      coverUrl: urls.get(p?.cover_media_id ?? '') ?? null,
    };
  }

  private async publicView(user: { id: string; username: string; display_name: string; created_at: Date }) {
    const [profile, trust, legitLinks, strikeCount, reputation] = await Promise.all([
      this.load(user.id),
      this.trust.getTrust(user.id),
      this.legit.list(user.id),
      this.strikes.count(user.id),
      this.stats.get(user.id),
    ]);
    return {
      username: user.username,
      displayName: user.display_name,
      memberSince: user.created_at,
      ...profile,
      locations: profile.locations.map(({ province, ward, isDefault }) => ({ province, ward, isDefault })), // không lộ số nhà/đường
      reputation, // số giao dịch thành công, tỉ lệ bom, chưa xác nhận, đối tác khác nhau, điểm đánh giá theo vai trò
      trust: {
        level: trust.level,
        // Link do người dùng tự khai, chưa kiểm chứng: frontend phải hiển thị nhãn này và rel="noopener noreferrer nofollow ugc".
        facebook: trust.facebook && { url: trust.facebook.url, selfDeclared: true as const },
        ownerVerified: trust.ownerVerified,        // huy hiệu "Đã xác minh chủ sở hữu Facebook"
        legitLinks: legitLinks.map((l) => ({ url: l.url, selfDeclared: true as const })), // huy hiệu "Có bài legit" khi có phần tử
        strikeCount,
      },
    };
  }

  private notFound(): never {
    throw new AppError(404, 'not_found', 'Không tìm thấy');
  }
}
