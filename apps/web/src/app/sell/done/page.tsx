import Link from 'next/link';
import { t } from '@/messages/vi';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Trang sau khi đăng bán thành công: xem bài đăng hoặc tiếp tục đăng bán. */
export default async function SellDonePage({ searchParams }: { searchParams: Promise<{ ids?: string }> }) {
  const { ids } = await searchParams;
  const list = (ids ?? '').split(',').filter((x) => UUID.test(x));
  const viewHref = list.length === 1 ? `/listings/${list[0]}` : '/profile#listings';
  return (
    <div className="card sell-done">
      <span className="sell-done-ico" aria-hidden="true">✓</span>
      <h1>{t.sell.published}</h1>
      {list.length > 1 && <p className="hint">{list.length} sản phẩm đã được đăng lên chợ.</p>}
      <div className="sell-done-actions">
        <Link className="btn btn-secondary" href={viewHref}>{list.length > 1 ? 'Xem tin đăng của tôi' : 'Xem bài đăng'}</Link>
        <Link className="btn" href="/sell">Tiếp tục đăng bán</Link>
      </div>
    </div>
  );
}
