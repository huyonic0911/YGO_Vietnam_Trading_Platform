/** Khung chờ hiện NGAY khi chuyển trang (trong lúc máy chủ/JS của trang mới đang tải), thay vì để nguyên trang cũ. */
export default function Loading() {
  return (
    <div className="skeleton-page" aria-busy="true" aria-live="polite">
      <div className="skeleton skeleton-title" />
      <div className="skeleton-row">
        <div className="skeleton skeleton-card" />
        <div className="skeleton skeleton-card" />
        <div className="skeleton skeleton-card" />
      </div>
    </div>
  );
}
