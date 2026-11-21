import type { ReactNode } from "react";

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="sect" aria-label={title}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}
