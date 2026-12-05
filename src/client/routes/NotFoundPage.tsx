import { Link } from "react-router-dom";

export function NotFoundPage() {
  return (
    <article className="page">
      <h1>Không tìm thấy trang</h1>
      <p className="lead">Địa chỉ này không tương ứng với mục nào trong Agent OS.</p>
      <p>
        <Link to="/">Quay về Tổng quan</Link>
      </p>
    </article>
  );
}
