import { t } from '@/messages/vi';

export interface NotifItem { id: string; type: string; data: Record<string, any>; read: boolean; at: string }

/** Nội dung tiếng Việt + đường dẫn đích cho từng loại thông báo. Loại lạ thì dùng câu chung (không bao giờ hiển thị dữ liệu thô). */
export function describeNotification(n: NotifItem): { text: string; href: string | null } {
  const text = t.notif.texts[n.type] ?? t.notif.generic;
  const uuid = /^[0-9a-f-]{36}$/i;
  const deal = typeof n.data.dealId === 'string' && uuid.test(n.data.dealId) ? `/deals/${n.data.dealId}` : null;
  const group = typeof n.data.groupId === 'string' && uuid.test(n.data.groupId) ? `/holdings/${n.data.groupId}` : null;
  const href = n.type.startsWith('holding') || ['auction_won', 'auction_sold', 'purchase_ok', 'item_purchased'].includes(n.type) ? group ?? '/holdings' : deal;
  return { text, href };
}
