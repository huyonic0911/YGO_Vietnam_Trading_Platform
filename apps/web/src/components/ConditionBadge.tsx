import { conditionOf } from '@/lib/condition';

/** Nhãn tình trạng dạng viên thuốc có màu theo thang MT/NM/EX/GD/LP/PL/PO. */
export function ConditionBadge({ code }: { code: string }) {
  const c = conditionOf(code);
  if (!c) return <span className="cond-badge">{code}</span>;
  return <span className="cond-badge" title={c.name} style={{ background: c.color, color: c.text }}>{c.code}</span>;
}
