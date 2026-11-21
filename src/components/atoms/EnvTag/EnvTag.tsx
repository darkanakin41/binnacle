import type { Environment } from "../../../clusters";
import "./EnvTag.css";

export const TAGS: Record<Environment, string> = { production: "PROD", staging: "STG", integration: "INT", development: "DEV", none: "" };

/** Only production has a colour, which no other environment uses; the others differ by their text. None shows nothing. */
export function EnvTag({ environment }: { environment: Environment }) {
  if (environment === "none") return null;
  return <span className={`env ${environment}`}>{TAGS[environment]}</span>;
}
