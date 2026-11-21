import type { ReactElement } from "react";

export type Status = "ok" | "pend" | "fail" | "term" | "unk" | "limit";

// Status is never colour alone: each one has its own shape, drawn in currentColor on a 16x16 viewBox.
// At limit is a capacity notice in the Pending colour, never counted as unhealthy.
export const STATUS: Record<Status, { label: string; color: string; shape: ReactElement }> = {
  ok: {
    label: "Running",
    color: "var(--ok)",
    shape: <circle cx="8" cy="8" r="5.5" fill="currentColor" />,
  },
  pend: {
    label: "Pending",
    color: "var(--pend)",
    shape: (
      <>
        <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="M8 4.8v3.4l2.2 1.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </>
    ),
  },
  fail: {
    label: "Failed",
    color: "var(--fail)",
    shape: (
      <path
        fillRule="evenodd"
        fill="currentColor"
        d="M8 1.6 15 14.2H1z M7.2 6h1.6v4.2H7.2z M7.2 11.2h1.6v1.6H7.2z"
      />
    ),
  },
  term: {
    label: "Terminating",
    color: "var(--term)",
    shape: (
      <>
        <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeDasharray="2.6 2" />
        <path d="M8 5.2v5M5.8 8.2 8 10.4l2.2-2.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </>
    ),
  },
  unk: {
    label: "Unknown",
    color: "var(--unk)",
    shape: (
      <>
        <path d="M8 1.8 14.2 8 8 14.2 1.8 8z" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <circle cx="8" cy="8" r="1.6" fill="currentColor" />
      </>
    ),
  },
  limit: {
    label: "At limit",
    color: "var(--pend)",
    shape: (
      <>
        <path d="M2.5 2.6h11" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        <rect x="5.4" y="4.2" width="5.2" height="9.6" rx="1" fill="currentColor" />
      </>
    ),
  },
};

/** A badge: the unhealthy objects in the colour of the worst, or else the objects at their limit. */
export type Problems = { status: Status; count: number };

// The worst status first; At limit is a notice, so it never outranks a problem.
const WORST: Status[] = ["fail", "term", "pend", "unk", "limit", "ok"];

/** Badges added up: the unhealthy objects count, and the ones at their limit only when nothing is unhealthy. */
export function addProblems(found: Problems[]): Problems | undefined {
  const status = WORST.find((status) => found.some((problem) => problem.status === status));
  if (!status) return undefined;
  const counted = found.filter((problem) => (problem.status === "limit") === (status === "limit"));
  return { status, count: counted.reduce((total, problem) => total + problem.count, 0) };
}
