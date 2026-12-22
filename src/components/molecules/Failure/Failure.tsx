import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Status } from "../../../theme/status";
import { Button } from "../../atoms/Button/Button";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import "./Failure.css";

type Props = {
  /** What failed, such as "Cannot list Pods". */
  title: string;
  /** The error as the cluster or the tool gave it. */
  error: string;
  /** Before the error, such as what was run to get it. */
  lead?: ReactNode;
  /** What is on screen meanwhile and how old it is, or when the next try is. */
  note?: ReactNode;
  /** A sign-in that expired waits on the user, rather than fails. */
  status?: Status;
  onRetry: () => void;
  retryLabel?: string;
  /** The first step to take when it is not the retry. */
  primary?: ReactNode;
  /** Other ways out, after the retry. */
  children?: ReactNode;
};

/** The one layout of a failure: what failed, how old the data is, and the next step. */
export function Failure({ title, error, lead, note, status = "fail", onRetry, retryLabel = "Retry", primary, children }: Props) {
  const [copied, setCopied] = useState<string>();
  const box = useRef<HTMLDivElement>(null);
  // A retry takes the failure away: what holds it keeps the focus, rather than the page.
  useLayoutEffect(() => {
    const element = box.current!;
    const holder = element.parentElement!.closest<HTMLElement>("[tabindex]");
    return () => {
      if (element.contains(document.activeElement)) holder?.focus();
    };
  }, []);
  const copy = () =>
    navigator.clipboard.writeText(error).then(
      () => setCopied("Error copied"),
      () => setCopied("Copy failed"),
    );
  return (
    <div ref={box} className="failure">
      <StatusIcon status={status} />
      <div className="failure-body">
        <div role="alert">
          <strong>{title}</strong>
          {lead}
          <code>{error}</code>
        </div>
        {note && <p className="faint">{note}</p>}
        <div className="failure-bar" data-keys>
          {primary}
          <Button size="sm" variant={primary ? undefined : "primary"} aria-keyshortcuts="r" onClick={onRetry}>
            {retryLabel}
          </Button>
          {children}
          <Button size="sm" onClick={copy}>
            Copy error
          </Button>
          <span className="faint" role="status">
            {copied}
          </span>
        </div>
      </div>
    </div>
  );
}

/** How old the data on screen is, for the note of a failure. */
export function agedSince(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  const old = minutes < 1 ? "less than a minute" : minutes < 60 ? `${minutes} min` : minutes < 1440 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 1440)} d`;
  return `${new Date(at).toLocaleTimeString("en-GB")}, ${old} old`;
}
