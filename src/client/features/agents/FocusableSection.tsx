import { Card } from "antd";
import type { ReactNode } from "react";

type Props = { id: string; title: ReactNode; extra?: ReactNode; children: ReactNode };

/** SectionCard whose heading can receive programmatic focus (`useFocusRequest(id)`), e.g. after opening a panel. */
export function FocusableSection({ id, title, extra, children }: Props) {
  return (
    <section aria-labelledby={id}>
      <Card
        className="ui-section-card"
        title={
          <h2 id={id} tabIndex={-1} className="ui-section-card__title">
            {title}
          </h2>
        }
        extra={extra}
      >
        {children}
      </Card>
    </section>
  );
}
