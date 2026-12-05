import { Card } from "antd";
import { useId, type ReactNode } from "react";

export type SectionCardProps = {
  title: string;
  /** Right side of the card head (buttons, tags); wraps under the title on narrow screens. */
  extra?: ReactNode;
  children: ReactNode;
};

/** A titled page section: a labelled landmark region with a real `<h2>`, so screen-reader users can jump to it. */
export function SectionCard({ title, extra, children }: SectionCardProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <Card
        className="ui-section-card"
        title={
          <h2 id={headingId} className="ui-section-card__title">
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
