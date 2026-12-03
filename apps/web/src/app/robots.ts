import type { MetadataRoute } from 'next';

/** Chỉ cho lập chỉ mục trang công khai; khu vực cá nhân/quản trị/API bị chặn. */
export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: '*', allow: '/', disallow: ['/api/', '/admin', '/me', '/settings', '/chat', '/holdings', '/deals', '/notifications', '/sell'] }] };
}
