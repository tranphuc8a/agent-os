import { Breadcrumb, type BreadcrumbProps } from "antd";
import type { ReactNode } from "react";

export type PageHeaderProps = {
  title: string;
  description?: ReactNode;
  /** Status tags shown next to the title. */
  tags?: ReactNode;
  /** Buttons / links; they wrap under the title on narrow screens instead of squeezing it. */
  actions?: ReactNode;
  breadcrumb?: BreadcrumbProps["items"];
};

/** The only place a page `<h1>` is created, so every page has the same rhythm and wrapping. */
export function PageHeader({ title, description, tags, actions, breadcrumb }: PageHeaderProps) {
  return (
    <header className="ui-page-header">
      {breadcrumb === undefined ? null : <Breadcrumb className="ui-page-header__crumbs" items={breadcrumb} />}
      <div className="ui-page-header__row">
        <div className="ui-page-header__main">
          <h1 className="ui-page-header__title">{title}</h1>
          {tags === undefined ? null : <div className="ui-page-header__tags">{tags}</div>}
        </div>
        {actions === undefined ? null : <div className="ui-page-header__actions">{actions}</div>}
      </div>
      {description === undefined ? null : <p className="ui-page-header__desc">{description}</p>}
    </header>
  );
}
