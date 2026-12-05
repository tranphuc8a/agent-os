import { Card } from "antd";
import type { ReactNode } from "react";

/** A titled block inside a task card: a labelled `<section>` with an `<h3>` (the card owns the `<h2>`). */
export function SubSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="task-subsection">
      <h3 id={id} className="task-subsection__title">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Page-level card whose `<h2>` is a focus target (opening a task or the create form moves focus here). */
export function FocusCard({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const sectionId = `${id}-section`;
  return (
    <section id={sectionId} aria-labelledby={id}>
      <Card
        className="ui-section-card"
        title={
          <h2 id={id} tabIndex={-1} className="ui-section-card__title">
            {title}
          </h2>
        }
      >
        {children}
      </Card>
    </section>
  );
}
