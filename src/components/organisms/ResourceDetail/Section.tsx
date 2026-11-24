import type { ReactNode } from "react";

/** `more` sits at the end of the heading, such as a link to the full list. */
export function Section({ title, more, children }: { title: string; more?: ReactNode; children: ReactNode }) {
  return (
    <section className="sect" aria-label={title}>
      <h3>
        {title}
        {more}
      </h3>
      {children}
    </section>
  );
}
