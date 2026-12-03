import { t } from '@/messages/vi';
import { NavIcon, type NavIconName } from './NavIcon';

export interface RoleRep {
  completed: number; bom: number; unconfirmed: number; partners: number; completed90d: number; bom90d: number;
  insufficient: boolean; bomRate: number | null; wrongItem?: number; packaging?: number; rating: { avg: number | null; count: number };
}
export interface Reputation { buyer: RoleRep; seller: RoleRep }

const pct = (r: number) => `${(r * 100).toFixed(r * 100 % 1 === 0 ? 0 : 1)}%`;

/** Chỉ số uy tín theo vai trò. Dưới 5 giao dịch có kết quả: "Chưa đủ dữ liệu" thay cho tỉ lệ (vẫn hiện số lượng). */
export function ReputationBadges({ reputation }: { reputation: Reputation }) {
  const Role = ({ label, icon, r, seller }: { label: string; icon: NavIconName; r: RoleRep; seller?: boolean }) => (
    <div className="rep-card" aria-label={label}>
      <header className="rep-head"><span className="rep-ico"><NavIcon name={icon} size={18} /></span><strong>{label}</strong></header>
      <ul className="rep-rows">
        <li className="rep-row" data-tone="green"><span className="rep-lab">Giao dịch thành công</span><span className="rep-val">{r.completed}</span></li>
        {seller
          ? <>
              <li className="rep-row" data-tone="red"><span className="rep-lab">Gửi sai hàng</span><span className="rep-val">{r.wrongItem ?? 0}</span></li>
              <li className="rep-row" data-tone="orange"><span className="rep-lab">Lỗi đóng gói</span><span className="rep-val">{r.packaging ?? 0}</span></li>
            </>
          : <li className="rep-row" data-tone="red"><span className="rep-lab">Bom hàng</span><span className="rep-val">{r.bom}</span></li>}
      </ul>
    </div>
  );
  return (
    <section aria-label={t.rep.title} className="stack">
      <h2>{t.rep.title}</h2>
      <div className="rep-grid"><Role label={t.rep.asSeller} icon="auction" r={reputation.seller} seller /><Role label={t.rep.asBuyer} icon="market" r={reputation.buyer} /></div>
    </section>
  );
}
