import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import ErrorPage from '@/app/error';
import HelpPage from '@/app/help/page';
import NotFound from '@/app/not-found';
import robots from '@/app/robots';

describe('trang lỗi, trợ giúp, robots (7.8)', () => {
  it('404 có đường về trang chủ', () => {
    render(<NotFound />);
    expect(screen.getByRole('heading', { name: 'Không tìm thấy trang' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Về trang chủ' })).toHaveAttribute('href', '/');
  });
  it('trang lỗi: không lộ chi tiết kỹ thuật, nút thử lại gọi reset', async () => {
    const reset = vi.fn();
    render(<ErrorPage error={Object.assign(new Error('SELECT * FROM secret'), { digest: 'abc' })} reset={reset} />);
    expect(screen.getByRole('alert')).not.toHaveTextContent(/SELECT|abc/);
    await userEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(reset).toHaveBeenCalledOnce();
  });
  it('trợ giúp: các câu hỏi về bom, uy tín, đấu giá', () => {
    render(<HelpPage />);
    expect(screen.getAllByRole('group').length).toBeGreaterThanOrEqual(6);
    expect(screen.getByText(/Bom hàng/)).toBeInTheDocument();
    expect(screen.getByText(/10\.000đ/)).toBeInTheDocument();
  });
  it('robots: chặn khu vực cá nhân/quản trị/API', () => {
    const rule = (robots().rules as { disallow: string[] }[])[0];
    for (const p of ['/api/', '/admin', '/me', '/settings', '/chat', '/holdings', '/deals']) expect(rule.disallow).toContain(p);
  });
});
