import type { PageDefinition } from "../app/navigation.js";

export function PlaceholderPage({ page }: { page: PageDefinition }) {
  return (
    <article className="page">
      <header className="page__header">
        <h1>{page.label}</h1>
        <span className="badge badge--todo">Chưa triển khai</span>
      </header>
      <p className="lead">{page.description}</p>
      <dl className="facts">
        <div>
          <dt>Module phụ trách</dt>
          <dd>{page.moduleId} — {page.moduleName}</dd>
        </div>
        <div>
          <dt>Mức ưu tiên theo đặc tả</dt>
          <dd>
            {page.sourcePriority}
            {page.outsideMvp ? " (ngoài MVP)" : ""}
          </dd>
        </div>
      </dl>
      <p className="note">
        Đây là trang giữ chỗ của bản demo D0. Chưa có dữ liệu hay thao tác nào hoạt động ở đây.
      </p>
    </article>
  );
}
