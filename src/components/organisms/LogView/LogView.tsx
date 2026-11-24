import { useEffect, useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { LogLine, StreamState } from "../../../logs";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import "./LogView.css";

type Props = {
  /** What the logs are of, such as `pod/web-1` or `deploy/web`. */
  label: string;
  streams: StreamState[];
  /** The lines from `offset` of the `total` that contain the search. */
  lines: LogLine[];
  offset: number;
  total: number;
  /** The columns of the widest of the `total` lines. */
  width: number;
  loading?: boolean;
  error?: string;
  search: string;
  onSearch: (search: string) => void;
  /** Shows the last lines as they arrive; scrolling up stops it. */
  following: boolean;
  onFollow: (following: boolean) => void;
  timestamps: boolean;
  onTimestamps: (timestamps: boolean) => void;
  previous: boolean;
  onPrevious: (previous: boolean) => void;
  /** Offered when there are several. */
  containers: string[];
  container?: string;
  onContainer: (container: string) => void;
  onDownload: () => void;
  /** The lines the view shows next: the visible ones plus overscan. */
  onRange: (offset: number, limit: number) => void;
  /** The pods followed, and how to change them, for the logs of several pods. */
  picker?: ReactNode;
};

/** The height of a line; lines do not wrap, so the spacers stand in for the lines out of the window. */
export const LINE_HEIGHT = 20;
const OVERSCAN = 40;
const STEP = 20;
// The log colours of the themes; a sixth stream reuses the first colour with its own letter.
const COLOURS = 5;

export const tagOf = (stream: number) => String.fromCharCode(65 + stream);

function Tag({ stream }: { stream: number }) {
  return (
    <span className={`logv-tag c${stream % COLOURS}`} aria-hidden="true">
      {tagOf(stream)}
    </span>
  );
}

/** `text` with each match of `search`, ignoring case, marked. */
function marked(text: string, search: string): ReactNode {
  if (!search) return text;
  const lower = text.toLowerCase();
  const needle = search.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, from)) {
    parts.push(text.slice(from, at), <mark key={at}>{text.slice(at, at + needle.length)}</mark>);
    from = at + needle.length;
  }
  parts.push(text.slice(from));
  return parts;
}

/** A virtual log of one or more pods: Rust keeps the lines and filters them, and sends the window the view shows. */
export function LogView(props: Props) {
  const { label, streams, lines, offset, total, width, loading, error, search, onSearch, following, onFollow, timestamps, onTimestamps } = props;
  const { previous, onPrevious, containers, container, onContainer, onDownload, picker } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const live = useRef({ onRange: props.onRange, onFollow, following });
  live.current = { onRange: props.onRange, onFollow, following };
  const several = streams.length > 1;

  useEffect(() => {
    const element = scroller.current!;
    const report = () => {
      const first = Math.floor(element.scrollTop / LINE_HEIGHT);
      const start = Math.max(0, Math.floor(first / STEP) * STEP - OVERSCAN);
      live.current.onRange(start, first - start + Math.ceil(element.clientHeight / LINE_HEIGHT) + STEP + OVERSCAN);
    };
    // Scrolling up from the end stops following; the scroll that keeps the end in view does not.
    const scrolled = () => {
      const fromEnd = element.scrollHeight - element.clientHeight - element.scrollTop;
      if (live.current.following && fromEnd > LINE_HEIGHT) live.current.onFollow(false);
      report();
    };
    report();
    element.addEventListener("scroll", scrolled, { passive: true });
    const resize = new ResizeObserver(report);
    resize.observe(element);
    return () => {
      element.removeEventListener("scroll", scrolled);
      resize.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    const element = scroller.current!;
    if (following) element.scrollTop = element.scrollHeight;
  }, [following, lines, total]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "End") {
      event.preventDefault();
      onFollow(true);
    }
  };

  const failed = streams.filter((stream) => stream.error);
  const after = Math.max(0, total - offset - lines.length);

  return (
    <section className="logv" aria-label={`Logs of ${label}`} style={{ "--logline": `${LINE_HEIGHT}px` } as CSSProperties}>
      <div className="logv-bar" data-region="list-toolbar">
        <span className="logv-title">{label}</span>
        {picker}
        {several && (
          <ul className="logv-streams" aria-label="Pods">
            {streams.map((stream, i) => (
              <li key={stream.pod} title={stream.error}>
                <Tag stream={i} />
                <span className={stream.error ? "logv-pod failed" : "logv-pod"}>{stream.pod}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="logv-tools">
          <Input type="search" className="logv-search" aria-label="Search the logs" placeholder="Search" value={search} onChange={(e) => onSearch(e.target.value)} />
          {search && (
            <span className="logv-count" aria-live="polite">
              {total} {total === 1 ? "line" : "lines"}
            </span>
          )}
          {containers.length > 1 && (
            <select className="logv-select" aria-label="Container" value={container} onChange={(e) => onContainer(e.target.value)}>
              {containers.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          )}
          <Button size="sm" variant="ghost" aria-pressed={previous} onClick={() => onPrevious(!previous)}>
            Previous container
          </Button>
          <Button size="sm" variant="ghost" aria-pressed={timestamps} onClick={() => onTimestamps(!timestamps)}>
            Timestamps
          </Button>
          <Button size="sm" variant="ghost" onClick={onDownload}>
            Download
          </Button>
          <Button size="sm" aria-pressed={following} onClick={() => onFollow(!following)}>
            {following ? "Following" : "Follow"}
          </Button>
        </div>
      </div>
      {error && (
        <p className="logv-error" role="alert">
          {error}
        </p>
      )}
      {/* aria-live off: a busy pod would read out every line. */}
      <div
        ref={scroller}
        className={["logv-lines", several && "several", timestamps && "stamped"].filter(Boolean).join(" ")}
        role="log"
        aria-live="off"
        aria-label={`Lines of ${label}`}
        aria-busy={loading || undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        data-region="list"
      >
        {lines.length === 0 ? (
          <p className="logv-empty">
            {loading
              ? "Loading"
              : search
                ? "No line contains the search."
                : failed.length > 0
                  ? `Waiting for the logs: ${failed[0].error}`
                  : streams.some((stream) => stream.ended)
                    ? "The log is empty."
                    : "No lines yet."}
          </p>
        ) : (
          <>
            <div className="logv-spacer" aria-hidden="true" style={{ height: offset * LINE_HEIGHT }}>
              <span style={{ width: `${width}ch` }} />
            </div>
            {lines.map((line, i) => (
              <div key={offset + i} className="logv-line">
                {several && <Tag stream={line.stream} />}
                {timestamps && (
                  <time className="logv-time" dateTime={line.time} title={line.time}>
                    {line.time.slice(11, 23)}
                  </time>
                )}
                <span className="logv-text">{marked(line.text, search)}</span>
              </div>
            ))}
            <div aria-hidden="true" style={{ height: after * LINE_HEIGHT }} />
          </>
        )}
      </div>
      {!following && total > 0 && (
        <div className="logv-paused">
          <span>Paused. {total} lines kept.</span>
          <Button size="sm" onClick={() => onFollow(true)}>
            Jump to latest
          </Button>
        </div>
      )}
    </section>
  );
}
