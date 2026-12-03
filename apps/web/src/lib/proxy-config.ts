/**
 * Proxy chỉ chuyển tiếp các đường dẫn API được liệt kê. Đăng nhập/đăng ký/refresh/logout đi qua các route BFF riêng
 * (vì chúng đặt/xóa cookie); mọi thứ khác bị từ chối để web không trở thành cổng mở vào toàn bộ API.
 */
const RULES: { re: RegExp; methods: string[] }[] = [
  { re: /^profile\/me$/, methods: ['GET', 'PATCH'] },
  // Tìm kiếm công khai và quản lý tin đăng của chính mình.
  { re: /^(listings|search\/cards)$/, methods: ['GET'] },
  { re: /^listings$/, methods: ['POST'] },
  { re: /^listings\/[0-9a-f-]{36}$/i, methods: ['GET', 'PATCH', 'DELETE'] },
  { re: /^listings\/[0-9a-f-]{36}\/(publish|unpublish|mark-sold|reopen)$/i, methods: ['POST'] },
  { re: /^cards\/[0-9a-f-]{36}\/printings$/i, methods: ['GET'] },
  { re: /^me\/listings(\/[0-9a-f-]{36})?$/i, methods: ['GET'] },
  // Đấu giá: xem công khai, đặt giá/comment (đăng nhập), tạo và quản lý phiên của mình.
  { re: /^auctions$/, methods: ['GET', 'POST'] },
  { re: /^auctions\/[0-9a-f-]{36}(\/(state|payment))?$/i, methods: ['GET'] },
  { re: /^auctions\/[0-9a-f-]{36}\/cancel$/i, methods: ['POST'] },
  { re: /^auctions\/lots\/[0-9a-f-]{36}\/(bids|comments)$/i, methods: ['GET', 'POST'] },
  { re: /^auctions\/confirmations\/[0-9a-f-]{36}\/confirm$/i, methods: ['POST'] },
  { re: /^me\/auctions$/, methods: ['GET'] },
  // Giao dịch: mua thường, holding, deal, đánh giá, thông báo, báo cáo, giá, uy tín công khai.
  { re: /^listings\/[0-9a-f-]{36}\/buy$/i, methods: ['POST'] },
  { re: /^holdings$/, methods: ['GET'] },
  { re: /^holdings\/[0-9a-f-]{36}$/i, methods: ['GET'] },
  { re: /^holdings\/[0-9a-f-]{36}\/(negotiate|release)$/i, methods: ['POST'] },
  { re: /^deals$/, methods: ['GET'] },
  { re: /^deals\/[0-9a-f-]{36}$/i, methods: ['GET'] },
  { re: /^deals\/[0-9a-f-]{36}\/(confirm|report|respond|cancel)$/i, methods: ['POST'] },
  { re: /^deals\/[0-9a-f-]{36}\/ratings$/i, methods: ['GET', 'POST'] },
  { re: /^notifications$/, methods: ['GET'] },
  { re: /^notifications\/unread-count$/, methods: ['GET'] },
  { re: /^notifications\/read$/, methods: ['POST'] },
  { re: /^reports$/, methods: ['POST'] },
  { re: /^prices\/[0-9a-f-]{36}$/i, methods: ['GET'] },
  { re: /^users\/[a-zA-Z0-9_]{3,30}\/reputation$/, methods: ['GET'] },
  // Chat (REST); kết nối WebSocket đi thẳng tới ws-gateway bằng vé dùng một lần.
  { re: /^chat\/(ws-ticket|blocks|reports|presence|conversations)$/, methods: ['GET', 'POST'] },
  { re: /^chat\/conversations\/[0-9a-f-]{36}\/(messages|read)$/i, methods: ['GET', 'POST'] },
  { re: /^chat\/blocks\/[a-zA-Z0-9_]{3,30}$/, methods: ['DELETE'] },
  { re: /^media$/, methods: ['POST'] },
  { re: /^media\/[0-9a-f-]{36}(\/complete)?$/i, methods: ['GET', 'POST'] },
  { re: /^trust\/(me|facebook|legit-links|verification|verification\/submit|impersonation-reports)$/, methods: ['GET', 'PUT', 'POST', 'DELETE'] },
  { re: /^trust\/legit-links\/[0-9a-f-]{36}$/i, methods: ['DELETE'] },
  // mfa/enable trả về phiên mới kèm refresh token nên KHÔNG đi qua proxy chung: có route BFF riêng để đặt cookie.
  { re: /^auth\/(me|identities|logout-all|mfa\/setup)$/, methods: ['GET', 'POST'] },
  { re: /^auth\/identities\/(google|facebook)$/, methods: ['DELETE'] },
  { re: /^auth\/oauth\/(google|facebook)\/link$/, methods: ['POST'] },
  { re: /^admin\/[a-z0-9\-/]+$/i, methods: ['GET', 'POST'] },
];

export function isAllowed(path: string, method: string): boolean {
  if (path.includes('..') || path.includes('//') || path.includes('%')) return false;
  return RULES.some((r) => r.re.test(path) && r.methods.includes(method));
}
