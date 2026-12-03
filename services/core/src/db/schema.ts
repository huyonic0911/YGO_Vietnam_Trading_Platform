// Kiểu DB cho Kysely. Giữ đồng bộ với db/migrations/*.sql (ADR 0001).
import { ColumnType, Generated } from 'kysely';

type Ts = ColumnType<Date, Date | string | undefined, Date | string>;

export interface SchemaMigrationsTable {
  name: string;
  applied_at: Date;
}

export interface UsersTable {
  id: Generated<string>;
  username: string;
  email: string | null;
  password_hash: string | null;
  display_name: string;
  role: Generated<'user' | 'moderator' | 'admin'>;
  status: Generated<'active' | 'locked' | 'banned'>;
  token_version: Generated<number>;
  created_at: Ts;
  updated_at: Ts;
}

export interface RefreshTokensTable {
  id: Generated<string>;
  user_id: string;
  family_id: string;
  token_hash: string;
  expires_at: Date;
  used_at: Date | null;
  revoked_at: Date | null;
  ip: string | null;
  user_agent: string | null;
  mfa: Generated<boolean>;
  created_at: Ts;
}

export interface TrustProfilesTable {
  user_id: string;
  facebook_key: string | null;
  facebook_url: string | null;
  facebook_declared_at: Date | null;
  owner_verified_at: Date | null;
  owner_verified_key: string | null;
  created_at: Ts;
  updated_at: Ts;
}

export interface FacebookBlocklistTable {
  facebook_key: string;
  reason: string | null;
  created_by: string | null;
  created_at: Ts;
}

export interface AuditLogsTable {
  id: Generated<string>; // bigserial -> string (pg trả bigint dạng chuỗi)
  actor_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  metadata: Generated<unknown>;
  ip: string | null;
  created_at: Ts;
}

export interface UserTotpTable {
  user_id: string;
  secret_enc: string;
  enabled_at: Date | null;
  last_step: Generated<string>; // bigint -> string
  created_at: Ts;
}

export interface ProfilesTable {
  user_id: string;
  bio: Generated<string>;
  ship_only: Generated<boolean>;
  carriers: Generated<string[]>;
  avatar_media_id: string | null;
  cover_media_id: string | null;
  created_at: Ts;
  updated_at: Ts;
}

export interface ProfileLocationsTable {
  id: Generated<string>;
  user_id: string;
  position: number;
  province: string;
  ward: Generated<string>;
  street: Generated<string>;
  is_default: Generated<boolean>;
}

export interface LegitLinksTable {
  id: Generated<string>;
  user_id: string;
  link_key: string;
  url: string;
  created_at: Ts;
}

export interface VerificationRequestsTable {
  id: Generated<string>;
  user_id: string;
  code: string;
  code_expires_at: Date;
  status: Generated<'issued' | 'pending' | 'approved' | 'rejected' | 'expired'>;
  proof_url: string | null;
  facebook_key: string | null;
  submitted_at: Date | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  review_note: string | null;
  created_at: Ts;
}

export interface ImpersonationReportsTable {
  id: Generated<string>;
  reporter_id: string;
  target_user_id: string;
  target_facebook_key: string | null;
  description: string;
  evidence_url: string | null;
  status: Generated<'open' | 'upheld' | 'rejected'>;
  handled_by: string | null;
  handled_at: Date | null;
  resolution_note: string | null;
  created_at: Ts;
}

export interface UserStrikesTable {
  id: Generated<string>;
  user_id: string;
  reason: string;
  source_type: string;
  source_id: string | null;
  created_by: string | null;
  created_at: Ts;
}

export interface AuthIdentitiesTable {
  id: Generated<string>;
  user_id: string;
  provider: 'google' | 'facebook';
  provider_user_id: string;
  email: string | null;
  email_verified: Generated<boolean>;
  display_name: string | null;
  created_at: Ts;
  last_login_at: Date | null;
}

export interface MediaTable {
  id: Generated<string>;
  owner_id: string;
  purpose: 'avatar' | 'cover' | 'listing' | 'chat';
  status: Generated<'pending' | 'uploaded' | 'processing' | 'ready' | 'rejected'>;
  declared_type: 'image/jpeg' | 'image/png' | 'image/webp';
  declared_size: string; // bigint -> string
  quarantine_key: string;
  public_key: string | null;
  thumb_key: string | null;
  width: number | null;
  height: number | null;
  size: string | null;
  reject_reason: string | null;
  expires_at: Date;
  created_at: Ts;
  uploaded_at: Date | null;
  ready_at: Date | null;
}

export interface MediaJobsTable {
  id: Generated<string>;
  media_id: string;
  state: Generated<'queued' | 'running' | 'done' | 'failed'>;
  attempts: Generated<number>;
  run_after: Ts;
  locked_at: Date | null;
  last_error: string | null;
  created_at: Ts;
}

export interface ListingItemsTable {
  id: Generated<string>;
  seller_id: string;
  card_id: string | null;
  title: Generated<string>;
  printing_entry_id: string | null;
  printing_locale: string | null;
  printing_edition: string | null;
  condition: 'MT' | 'NM' | 'EX' | 'GD' | 'LP' | 'PL' | 'PO';
  origin: Generated<'US' | 'UK' | 'JP' | 'JK' | 'AE' | 'KR'>;
  price: string; // bigint -> string
  note: Generated<string>;
  status: Generated<'draft' | 'active' | 'reserved' | 'sold'>;
  channel: 'fixed' | 'auction' | null;
  created_at: Ts;
  updated_at: Ts;
  published_at: Date | null;
  sold_at: Date | null;
}

export interface ListingMediaTable {
  item_id: string;
  position: number;
  media_id: string;
}

export interface ConversationsTable {
  id: Generated<string>;
  user_a: string;
  user_b: string;
  created_by: string;
  last_seq: Generated<string>; // bigint -> string
  last_message_at: Date | null;
  created_at: Ts;
}

export interface MessagesTable {
  id: Generated<string>;
  conversation_id: string;
  seq: string;
  sender_id: string;
  body: Generated<string>;
  media_ids: Generated<string[]>;
  created_at: Ts;
}

export interface MessageDedupTable {
  conversation_id: string;
  sender_id: string;
  client_msg_id: string;
  message_id: string;
  seq: string;
  created_at: Ts;
}

export interface ConversationReadsTable { conversation_id: string; user_id: string; last_read_seq: Generated<string> }
export interface UserBlocksTable { blocker_id: string; blocked_id: string; created_at: Ts }
export interface ChatReportsTable {
  id: Generated<string>;
  reporter_id: string;
  target_user_id: string;
  conversation_id: string | null;
  message_id: string | null;
  reason: string;
  status: Generated<'open' | 'resolved' | 'dismissed'>;
  created_at: Ts;
}

export interface AuctionsTable {
  id: Generated<string>;
  seller_id: string;
  title: string;
  status: Generated<'scheduled' | 'live' | 'closed' | 'cancelled'>;
  starts_at: Date;
  ends_at: Date;
  soft_close_window_sec: number;
  soft_close_ext_sec: number;
  max_ext: number;
  only_l2: Generated<boolean>;
  shipping_fee: Generated<string>;
  created_at: Ts;
  opened_at: Date | null;
  closed_at: Date | null;
  cancelled_at: Date | null;
}

export interface AuctionLotsTable {
  id: Generated<string>;
  auction_id: string;
  listing_id: string;
  position: number;
  start_price: string;
  step: string;
  status: Generated<'scheduled' | 'live' | 'closing' | 'closed' | 'cancelled'>;
  ends_at: Date;
  ext_count: Generated<number>;
  needs_review: Generated<boolean>;
  review_reason: string | null;
}

export interface BidsTable {
  id: Generated<string>;
  bid_id: string;
  lot_id: string;
  user_id: string;
  amount: string;
  seq: number;
  created_at: Date;
  ip: string | null;
  flags: Generated<string[]>;
  voided_at: Date | null;
  voided_by: string | null;
  void_reason: string | null;
}

export interface AuctionResultsTable {
  lot_id: string;
  outcome: 'sold' | 'no_bids';
  winner_id: string | null;
  price: string | null;
  bid_id: string | null;
  closed_at: Ts;
}

export interface SellerPaymentInfoTable { auction_id: string; bank: string; holder_enc: string; account_enc: string; created_at: Ts }
export interface AuctionCommentsTable { id: Generated<string>; lot_id: string; user_id: string; text: string; parse: unknown; bid_id: string | null; created_at: Ts }
export interface BidConfirmationsTable { id: Generated<string>; comment_id: string; user_id: string; lot_id: string; amount: string; expires_at: Date; used_at: Date | null }

export interface HoldingGroupsTable {
  id: Generated<string>; buyer_id: string; seller_id: string;
  status: Generated<'holding' | 'negotiating' | 'completed' | 'expired' | 'cancelled'>;
  shipping_fee: string | null; created_at: Ts; expires_at: Date; reminded_at: Date | null; negotiating_at: Date | null; closed_at: Date | null;
}
export interface HoldingItemsTable {
  id: Generated<string>; group_id: string; listing_id: string; price: string; source: 'auction' | 'fixed'; source_ref: string | null; created_at: Ts; released_at: Date | null;
}
export interface DealsTable {
  id: Generated<string>; group_id: string; buyer_id: string; seller_id: string; amount: string; shipping_fee: string | null;
  status: Generated<'open' | 'completed' | 'unconfirmed' | 'bom_reported' | 'bom_confirmed' | 'disputed' | 'cancelled' | 'void'>;
  buyer_confirmed_at: Date | null; seller_confirmed_at: Date | null; first_confirmed_at: Date | null; reminded_day2_at: Date | null; reminded_day5_at: Date | null;
  completed_at: Date | null; reported_by: string | null; reported_at: Date | null; report_reason: string | null; contest_until: Date | null; response_text: string | null;
  bom_against: string | null; resolution_note: string | null; resolved_by: string | null; voided_at: Date | null; created_at: Ts; updated_at: Ts;
}
export interface DealEventsTable { id: Generated<string>; deal_id: string; actor_id: string | null; type: string; meta: Generated<unknown>; created_at: Ts }
export interface UserStatsTable {
  user_id: string; role: 'buyer' | 'seller'; completed: Generated<number>; bom: Generated<number>; unconfirmed: Generated<number>; partners: Generated<number>;
  completed_90d: Generated<number>; bom_90d: Generated<number>; updated_at: Ts;
}
export interface RatingsTable { id: Generated<string>; deal_id: string; rater_id: string; ratee_id: string; ratee_role: 'buyer' | 'seller'; score: number; comment: Generated<string>; created_at: Ts }
export interface NotificationsTable { id: Generated<string>; user_id: string; type: string; data: Generated<unknown>; dedupe_key: string | null; read_at: Date | null; created_at: Ts }
export interface ReportsTable {
  id: Generated<string>; reporter_id: string; target_type: 'user' | 'listing' | 'auction' | 'deal' | 'message'; target_id: string; target_user_id: string | null; reason: string;
  status: Generated<'open' | 'actioned' | 'dismissed'>; action: string | null; handled_by: string | null; handled_at: Date | null; resolution_note: string | null; created_at: Ts;
}
export interface PriceTradesTable {
  id: Generated<string>; deal_id: string; listing_id: string; price_key: string; card_id: string; condition: string; price: string; traded_at: Date; excluded: Generated<boolean>; excluded_reason: string | null;
}
export interface PriceCandlesDailyTable { price_key: string; day: string; open: string; high: string; low: string; close: string; volume: number }

export interface Database {
  schema_migrations: SchemaMigrationsTable;
  users: UsersTable;
  refresh_tokens: RefreshTokensTable;
  trust_profiles: TrustProfilesTable;
  facebook_blocklist: FacebookBlocklistTable;
  audit_logs: AuditLogsTable;
  user_totp: UserTotpTable;
  profiles: ProfilesTable;
  profile_locations: ProfileLocationsTable;
  legit_links: LegitLinksTable;
  verification_requests: VerificationRequestsTable;
  impersonation_reports: ImpersonationReportsTable;
  user_strikes: UserStrikesTable;
  auth_identities: AuthIdentitiesTable;
  media: MediaTable;
  media_jobs: MediaJobsTable;
  listing_items: ListingItemsTable;
  listing_media: ListingMediaTable;
  conversations: ConversationsTable;
  messages: MessagesTable;
  message_dedup: MessageDedupTable;
  conversation_reads: ConversationReadsTable;
  user_blocks: UserBlocksTable;
  chat_reports: ChatReportsTable;
  auctions: AuctionsTable;
  auction_lots: AuctionLotsTable;
  bids: BidsTable;
  auction_results: AuctionResultsTable;
  seller_payment_info: SellerPaymentInfoTable;
  auction_comments: AuctionCommentsTable;
  bid_confirmations: BidConfirmationsTable;
  holding_groups: HoldingGroupsTable;
  holding_items: HoldingItemsTable;
  deals: DealsTable;
  deal_events: DealEventsTable;
  user_stats: UserStatsTable;
  ratings: RatingsTable;
  notifications: NotificationsTable;
  reports: ReportsTable;
  price_trades: PriceTradesTable;
  price_candles_daily: PriceCandlesDailyTable;
}
