import { Fragment } from "react";
import "./ManagedBy.css";

export type Owner = { kind: string; name: string };
export type Provenance = {
  /** Such as "Managed by" or "Deployed by". */
  term: string;
  /** Nearest owner first. */
  chain: Owner[];
  confidence: "high" | "med" | "low";
  /** What the guess was read from, such as "ownerReference". */
  source: string;
  /** Shows the chain as text, for owners the app cannot open, such as a Helm release. */
  plain?: boolean;
};

const CONFIDENCE = { high: "High", med: "Medium", low: "Low" };

export function ManagedBy({ rows, onOpen }: { rows: Provenance[]; onOpen: (owner: Owner) => void }) {
  return (
    <dl className="prov">
      {rows.map((row) => (
        <div key={row.term} className="prov-row">
          <dt>{row.term}</dt>
          <dd>
            {row.chain.length === 0 ? (
              <span className="faint">None found</span>
            ) : (
              <span className="pchain">
                {row.chain.map((owner, i) => (
                  <Fragment key={`${owner.kind}/${owner.name}`}>
                    {i > 0 && (
                      <>
                        <span className="arr" aria-hidden="true">
                          &larr;
                        </span>
                        <span className="sr">controlled by</span>
                      </>
                    )}
                    {row.plain ? (
                      <span className="link plain">
                        <OwnerName {...owner} />
                      </span>
                    ) : (
                      <button type="button" className="link" onClick={() => onOpen(owner)}>
                        <OwnerName {...owner} />
                      </button>
                    )}
                  </Fragment>
                ))}
              </span>
            )}
            <span className={`conf ${row.confidence}`}>
              {CONFIDENCE[row.confidence]} &middot; {row.source}
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A field manager has no kind, and an owner a label names has no name. */
function OwnerName({ kind, name }: Owner) {
  return (
    <>
      {kind && <span className="k">{kind}</span>}
      {kind && name && " "}
      {name}
    </>
  );
}
