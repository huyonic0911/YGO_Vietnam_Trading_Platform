'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

const VISIBLE_MS = 2000; // hiển thị rõ 2 giây
const FADE_MS = 2000; // rồi mờ dần và tự biến mất trong 2 giây

interface ToastItem { id: number; message: string }
const ToastContext = createContext<{ show(message: string): void } | null>(null);

/** Một thông báo: trượt từ phải sang trái vào góc trên bên phải, giữ 2 giây, mờ dần 2 giây rồi tự gỡ. */
function ToastCard({ message, onDone }: { message: string; onDone(): void }) {
  const [phase, setPhase] = useState<'enter' | 'show' | 'fade'>('enter');
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const frame = requestAnimationFrame(() => setPhase('show')); // sang trạng thái "show" ở khung hình kế tiếp để chạy hiệu ứng trượt vào
    const toFade = window.setTimeout(() => setPhase('fade'), VISIBLE_MS);
    const gone = window.setTimeout(() => done.current(), VISIBLE_MS + FADE_MS);
    return () => { cancelAnimationFrame(frame); window.clearTimeout(toFade); window.clearTimeout(gone); };
  }, []);
  return <div className={`toast toast-${phase}`} role="status">
    <svg className="toast-ico" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="m8 12.5 3 3 5-6" /></svg>
    <span>{message}</span>
  </div>;
}

/** Cung cấp `useToast().show(message)` cho toàn bộ ứng dụng. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const show = useCallback((message: string) => setItems((xs) => [...xs, { id: next.current++, message }]), []);
  const remove = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const value = useMemo(() => ({ show }), [show]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-stack" aria-live="polite">
        {items.map((t) => <ToastCard key={t.id} message={t.message} onDone={() => remove(t.id)} />)}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast phải nằm trong <ToastProvider>');
  return ctx;
}
