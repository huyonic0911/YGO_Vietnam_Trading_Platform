'use client';
import { useState, type ReactNode } from 'react';

interface Props {
  /** `sell`: form đăng bán (lá lớn); `list`: danh sách tin đăng (lá nhỏ). */
  variant: 'sell' | 'list';
  items: { key: string; node: ReactNode }[];
  label?: string;
}

/**
 * Các ảnh xếp xòe như lá bài, nhỏ dần 10% từ trái sang phải.
 * Cơ chế hover "phóng to rồi nhường chỗ": lá được rê chuột/focus vào phóng lên đúng bằng cỡ lá lớn nhất và nổi lên trên cùng,
 * các lá bên phải dịch sang phải để lộ phần bị che; rê ra thì mọi thứ về chỗ cũ (thứ tự cỡ luôn giảm dần đều, không bị xáo trộn).
 * Chỉ dùng transform nên mượt và không làm giật bố cục.
 */
export function CardFan({ variant, items, label }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  return (
    <div className={`card-fan card-fan--${variant}`} data-n={items.length} aria-label={label} onMouseLeave={() => setHover(null)} onBlur={() => setHover(null)}>
      {items.map((it, i) => (
        <div key={it.key} className="fan-card" data-pos={i} data-rel={hover === null ? undefined : i < hover ? 'before' : i === hover ? 'self' : 'after'}
          onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)}>{it.node}</div>
      ))}
    </div>
  );
}
