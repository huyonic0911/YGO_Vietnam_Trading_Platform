'use client';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import { formatVnd } from '@/lib/format';
import { fillEmptyDays, type Candle } from '@/lib/price-chart';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';

interface Resp { lowData: boolean; trades: number; candles: Candle[] }
interface Props { cardId: string; entry?: string; locale?: string; edition?: string; condition?: string; days?: number }

/** Biểu đồ nến ngày (Lightweight Charts). Dữ liệu từ giao dịch đã hoàn tất; gắn nhãn "dữ liệu ít" khi dưới 5 giao dịch. */
export function PriceChart({ cardId, entry, locale, edition, condition = 'NM', days = 90 }: Props) {
  const { authedJson } = useAuth();
  const [data, setData] = useState<Resp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const qs = new URLSearchParams({ condition, days: String(days), ...(entry ? { entry } : {}), ...(locale ? { locale } : {}), ...(edition ? { edition } : {}) });
    authedJson<Resp>('GET', `prices/${cardId}?${qs}`).then(setData, (e) => setError(errorText(e instanceof ApiError ? e.code : undefined)));
  }, [authedJson, cardId, entry, locale, edition, condition, days]);

  useEffect(() => {
    if (!data || !data.candles.length || !box.current) return;
    let dispose: (() => void) | undefined;
    let cancelled = false;
    import('lightweight-charts').then(({ createChart }) => {
      if (cancelled || !box.current) return;
      const chart = createChart(box.current, { height: 320, layout: { background: { color: 'transparent' }, textColor: '#888' }, rightPriceScale: { borderVisible: false }, timeScale: { borderVisible: false } });
      const series = chart.addCandlestickSeries({ priceFormat: { type: 'custom', formatter: (p: number) => formatVnd(Math.round(p)) } });
      const last = new Date().toISOString().slice(0, 10);
      const filled = fillEmptyDays(data.candles, data.candles[0].day, last);
      series.setData(filled.map((c) => ({ time: c.day, open: c.open, high: c.high, low: c.low, close: c.close, ...(c.empty ? { color: 'rgba(128,128,128,.35)', borderColor: 'rgba(128,128,128,.35)', wickColor: 'rgba(128,128,128,.35)' } : {}) })) as never);
      chart.timeScale().fitContent();
      dispose = () => chart.remove();
    });
    return () => { cancelled = true; dispose?.(); };
  }, [data]);

  if (error) return <p role="alert" className="error">{error}</p>;
  if (!data) return null;
  return (
    <section aria-label={t.price.title} className="stack">
      <h2>{t.price.title}</h2>
      <p className="hint">{t.price.note} · {data.trades} {t.price.trades}</p>
      {data.lowData && <p role="note" className="badge badge-warn">{t.price.lowData}</p>}
      {data.candles.length === 0 ? <p className="hint">{t.price.none}</p> : <div ref={box} data-testid="price-chart" />}
    </section>
  );
}
