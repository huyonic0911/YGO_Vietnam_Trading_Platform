const KEY = 'ygo_pending_mfa';

/** mfaToken sống 5 phút và vô dụng nếu thiếu mã TOTP; sessionStorage tránh để nó trên URL/lịch sử/Referer. */
export function stashPendingMfa(token: string) {
  try { sessionStorage.setItem(KEY, token); } catch { /* chế độ riêng tư: bỏ qua, người dùng đăng nhập lại */ }
}

export function takePendingMfa(): string | null {
  try {
    const v = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return v;
  } catch { return null; }
}
