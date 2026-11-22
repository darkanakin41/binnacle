// What controls an object, evaluated in Rust: crates/binnacle-kube/src/provenance.rs.
import type { Provenance as Row } from "./components/molecules/ManagedBy/ManagedBy";

export type Confidence = "high" | "med" | "low";

/** `name` is empty when the rule names no object; `kind` is empty for a field manager. */
export type Owner = { kind: string; name: string; confidence: Confidence; source: string };

/**
 * A label or annotation that names what manages (`managed`) or deployed (`deployed`) an object. Without `value`, any
 * value matches and names the owner. Custom rules leave out `confidence`, which is then medium.
 */
export type Rule = { layer: "managed" | "deployed"; field: "label" | "annotation"; key: string; value?: string; shows: string; confidence?: Confidence };

/** `lastWrittenBy` is the last field manager, a guess the lists leave out. */
export type Provenance = { managedBy: Owner | null; deployedBy: Owner | null; lastWrittenBy: Owner | null };

const row = (term: string, { kind, name, confidence, source }: Owner, plain: boolean): Row => ({
  term,
  chain: [{ kind, name }],
  confidence,
  source,
  plain,
});

/**
 * The rows of the ManagedBy block: Managed by always, Deployed by when found, and the last writer only when neither
 * layer is known. Only a controller owner reference links to an object.
 */
export function provenanceRows({ managedBy, deployedBy, lastWrittenBy }: Provenance): Row[] {
  const rows = [managedBy ? row("Managed by", managedBy, managedBy.confidence !== "high") : { term: "Managed by", chain: [], confidence: "high" as const, source: "no ownerReference" }];
  if (deployedBy) rows.push(row("Deployed by", deployedBy, true));
  else if (!managedBy && lastWrittenBy) rows.push(row("Last written by", lastWrittenBy, true));
  return rows;
}
