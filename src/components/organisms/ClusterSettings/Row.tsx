import type { ReactNode } from "react";

/** A labelled field row of a settings card. */
export function Row({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="frow">
      <div className="fl">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
        {hint && <span className="hint">{hint}</span>}
      </div>
      <div className="fc">{children}</div>
    </div>
  );
}
