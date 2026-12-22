import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { Level, LogLine, LogMatch, StreamState } from "../../../logs";
import { formatJson, looksLikeJson } from "../../../json";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import { Segmented } from "../../molecules/Segmented/Segmented";
import { editable } from "../../../keyboard/keys";
import "./LogView.css";

type Props = {
  /** What the logs are of, such as `pod/web-1` or `deploy/web`. */
  label: string;
  streams: StreamState[];
  /** The lines of the `total` at the level; the first starts at `row` of `rows`. */
  lines: LogLine[];
  row: number;
  rows: number;
  total: number;
  /** The columns of the widest of the `total` lines. */
  width: number;
  loading?: boolean;
  error?: string;
  /** Lines that contain it, ignoring case, are marked; `matches` of them do, and `match` is the one shown. */
  search: string;
  onSearch: (search: string) => void;
  matches: number;
  match?: LogMatch | null;
  /** Asks for the next or the previous match. */
  onMatch: (step: 1 | -1) => void;
  /** The lines received since the view opened, which tells how many arrived while it does not follow. */
  received: number;
  /** Shows the last lines as they arrive; scrolling up stops it. */
  following: boolean;
  onFollow: (following: boolean) => void;
  /** Only the lines at this level or above. */
  level: Level;
  onLevel: (level: Level) => void;
  /** Long lines wrap instead of scrolling sideways. */
  wrap: boolean;
  onWrap: (wrap: boolean) => void;
  timestamps: boolean;
  onTimestamps: (timestamps: boolean) => void;
  previous: boolean;
  onPrevious: (previous: boolean) => void;
  /** Offered when there are several. */
  containers: string[];
  container?: string;
  onContainer: (container: string) => void;
  onDownload: () => void;
  /** The lines the view shows next, from the one that holds `row`: the visible ones plus overscan. `cols` is the
   * columns a wrapped line fills, 0 when lines do not wrap. `tail` is the last lines to show while following. */
  onRange: (row: number, limit: number, cols: number, tail: number) => void;
  /** The pods followed, and how to change them, for the logs of several pods. */
  picker?: ReactNode;
};

/** The height of a row. Rust counts the rows of each line from its width, so the spacers stand in for the lines out
 * of the window even when lines wrap. */
export const LINE_HEIGHT = 20;
const OVERSCAN = 40;
const STEP = 20;
// The log colours of the themes; a sixth stream reuses the first colour with its own letter.
const COLOURS = 5;
const LEVELS: { value: Level; label: string }[] = [
  { value: "other", label: "All" },
  { value: "warn", label: "Warn+" },
  { value: "error", label: "Error" },
];

export const tagOf = (stream: number) => String.fromCharCode(65 + stream);

const ended = ({ terminated }: StreamState) => terminated && `Ended ${terminated.finishedAt.slice(11, 19)}, exit ${terminated.exitCode}`;

function Tag({ stream }: { stream: number }) {
  return (
    <span className={`logv-tag c${stream % COLOURS}`} aria-hidden="true">
      {tagOf(stream)}
    </span>
  );
}

/** `text` with each match of `search`, ignoring case, marked; the first one stands out on the `current` match. */
function marked(text: string, search: string, current: boolean): ReactNode {
  if (!search) return text;
  const lower = text.toLowerCase();
  const needle = search.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, from)) {
    parts.push(
      text.slice(from, at),
      <mark key={at} className={current && parts.length === 0 ? "cur" : undefined}>
        {text.slice(at, at + needle.length)}
      </mark>,
    );
    from = at + needle.length;
  }
  parts.push(text.slice(from));
  return parts;
}

/** One JSON line with a field per line, beside the log. It keeps its line, also once that left the log. */
function JsonLine({ line, pod, onMove, onClose }: { line: LogLine; pod?: string; onMove: (step: 1 | -1) => void; onClose: () => void }) {
  const json = useRef<HTMLPreElement>(null);
  useEffect(() => json.current?.focus(), []);
  const formatted = formatJson(line.text);
  return (
    <section className="logv-json" aria-label="JSON line">
      <div className="logv-json-bar">
        <span>{[line.time.slice(11, 23), pod].filter(Boolean).join(", ")}</span>
        {formatted === undefined && <span>Not valid JSON, shown as it is</span>}
        <div className="logv-tools">
          <Button size="sm" variant="ghost" onClick={() => onMove(-1)}>
            Previous JSON line
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onMove(1)}>
            Next JSON line
          </Button>
          <Button size="sm" aria-keyshortcuts="Escape" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
      <pre ref={json} tabIndex={0} aria-label="Formatted line">
        {formatted ?? line.text}
      </pre>
    </section>
  );
}

/** A virtual log of one or more pods: Rust keeps the lines and filters them, and sends the window the view shows. */
export function LogView(props: Props) {
  const { label, streams, lines, row, rows, total, width, loading, error, search, onSearch, matches, match, onMatch, received } = props;
  const { following, onFollow, wrap, onWrap } = props;
  const { level, onLevel, timestamps, onTimestamps } = props;
  const { previous, onPrevious, containers, container, onContainer, onDownload, picker } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLSpanElement>(null);
  // Set when the view moves to a match, until the match's line renders and it scrolls sideways to it too.
  const reveal = useRef(false);
  const live = useRef({ onRange: props.onRange, onFollow, following });
  live.current = { onRange: props.onRange, onFollow, following };
  const several = streams.length > 1;
  const [opened, setOpened] = useState<LogLine>();
  // The column of the buttons stays once a JSON line showed, so the text does not jump as lines pass.
  const [json, setJson] = useState(false);
  if (!json && lines.some((line) => looksLikeJson(line.text))) setJson(true);

  const open = (line: LogLine) => {
    setOpened(line);
    onFollow(false);
  };
  const close = () => {
    setOpened(undefined);
    scroller.current!.focus();
  };
  const buttonOf = (line: LogLine) => scroller.current!.querySelector(`[data-seq="${line.seq}"]`);
  /** Opens the line of the search match, or else the last JSON line in view. */
  const openInView = () => {
    const pane = scroller.current!.getBoundingClientRect();
    const inView = lines.filter((line) => {
      const box = buttonOf(line)?.getBoundingClientRect();
      return box && box.top >= pane.top && box.top < pane.bottom;
    });
    const line = inView.find((line) => shown.some(({ line: { seq }, current }) => current && seq === line.seq)) ?? inView[inView.length - 1];
    if (line) open(line);
  };
  const moveTo = (step: 1 | -1) => {
    const others = lines.filter((line) => looksLikeJson(line.text));
    const at = others.findIndex((line) => line.seq === opened!.seq);
    const next = at < 0 ? undefined : others[at + step];
    if (next) open(next);
  };
  // The panel takes its room from the log, so the line may end up behind it.
  useLayoutEffect(() => {
    if (opened) buttonOf(opened)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [opened]);

  useEffect(() => {
    const element = scroller.current!;
    // The ruler spans the text column, and its child is 10ch wide.
    const cols = () => {
      const column = ruler.current!;
      return wrap ? Math.max(1, Math.floor((column.clientWidth * 10) / column.firstElementChild!.getBoundingClientRect().width)) : 0;
    };
    const report = () => {
      const first = Math.floor(element.scrollTop / LINE_HEIGHT);
      const start = Math.max(0, Math.floor(first / STEP) * STEP - OVERSCAN);
      const visible = Math.ceil(element.clientHeight / LINE_HEIGHT);
      live.current.onRange(start, first - start + visible + STEP + OVERSCAN, cols(), visible + STEP);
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
  }, [wrap, json]);

  useLayoutEffect(() => {
    const element = scroller.current!;
    if (following) element.scrollTop = element.scrollHeight;
  }, [following, lines, total]);

  useLayoutEffect(() => {
    if (!match) return;
    const element = scroller.current!;
    element.scrollTop = match.row * LINE_HEIGHT - (element.clientHeight - LINE_HEIGHT) / 2;
    reveal.current = true;
  }, [match]);

  useLayoutEffect(() => {
    const current = reveal.current && scroller.current!.querySelector("mark.cur");
    if (!current) return;
    reveal.current = false;
    current.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  // The new lines count from where following stopped.
  const [paused, setPaused] = useState<{ received: number; time?: string }>();
  if (following && paused) setPaused(undefined);
  else if (!following && !paused) setPaused({ received, time: lines[lines.length - 1]?.time });
  const arrived = received - (paused?.received ?? received);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === "Escape" && opened) close();
    else if (event.key === "Escape" && search) onSearch("");
    else if (editable(event.target)) {
      if (event.key === "Enter" && search) onMatch(event.shiftKey ? -1 : 1);
      else return;
    } else if (event.key === "End") onFollow(true);
    else if (event.key === "w") onWrap(!wrap);
    else if (event.key === "o") openInView();
    else if (event.key === "n" && search) onMatch(1);
    else if (event.key === "N" && search) onMatch(-1);
    else return;
    event.preventDefault();
  };

  const failed = streams.filter((stream) => stream.error);
  const dropped = streams.filter((stream) => stream.dropped).length;
  const needle = search.toLowerCase();
  let start = row;
  const shown = lines.map((line) => {
    const at = start;
    start += line.rows;
    return { line, current: match?.row === at, hit: needle !== "" && line.text.toLowerCase().includes(needle) };
  });
  const after = Math.max(0, rows - start);

  return (
    <section className="logv" aria-label={`Logs of ${label}`} style={{ "--logline": `${LINE_HEIGHT}px` } as CSSProperties} onKeyDown={onKeyDown}>
      <div className="logv-bar" data-region="list-toolbar">
        <span className="logv-title">{label}</span>
        <span className="logv-faint">
          {[several && `${streams.length} pods`, container && `${previous ? "previous container" : "container"} ${container}`].filter(Boolean).join(", ")}
        </span>
        {picker}
        {several && (
          <ul className="logv-streams" aria-label="Pods">
            {streams.map((stream, i) => {
              // The pod's own suffix tells the pods of a workload apart; the full name stays for screen readers.
              const cut = stream.pod.lastIndexOf("-") + 1;
              return (
                <li key={stream.pod} title={[stream.pod, stream.error, stream.dropped && "Older lines dropped", previous && ended(stream)].filter(Boolean).join("\n")}>
                  <Tag stream={i} />
                  <span className={stream.error ? "logv-pod failed" : "logv-pod"}>
                    <span className="sr">{stream.pod.slice(0, cut)}</span>
                    {stream.pod.slice(cut)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {dropped > 0 && (
          <span className="logv-faint">{several ? `Older lines dropped from ${dropped} of ${streams.length} pods` : "Older lines dropped"}</span>
        )}
        {previous && !several && streams[0] && <span className="logv-faint">{ended(streams[0])}</span>}
        <div className="logv-tools">
          <Input type="search" className="logv-search" aria-label="Search the logs" placeholder="Search" value={search} onChange={(e) => onSearch(e.target.value)} />
          {search && (
            <span className="logv-count" aria-live="polite">
              {match && matches > 0 ? `${match.nth + 1} of ${matches}` : "No match"}
            </span>
          )}
          <Segmented label="Level" options={LEVELS} value={level} onChange={onLevel} />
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
          <Button size="sm" variant="ghost" aria-pressed={wrap} onClick={() => onWrap(!wrap)}>
            Wrap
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
        className={["logv-lines", several && "several", timestamps && "stamped", wrap && "wrap", json && "json"].filter(Boolean).join(" ")}
        role="log"
        aria-live="off"
        aria-label={`Lines of ${label}`}
        aria-busy={loading || undefined}
        tabIndex={0}
        data-region="logs"
      >
        <div className="logv-spacer" aria-hidden="true" style={{ height: row * LINE_HEIGHT }}>
          <span ref={ruler} style={wrap ? undefined : { width: `${width}ch` }}>
            <i />
          </span>
        </div>
        {lines.length === 0 ? (
          <p className="logv-empty">
            {loading
              ? "Loading"
              : level !== "other"
                ? "No line at this level."
                : failed.length > 0
                  ? `Waiting for the logs: ${failed[0].error}`
                  : streams.some((stream) => stream.ended)
                    ? "The log is empty."
                    : "No lines yet."}
          </p>
        ) : (
          <>
            {shown.map(({ line, current, hit }) => (
              <div
                // Keyed by the line, not its place: once the buffer is full every line moves up a place each batch.
                key={line.seq}
                className={["logv-line", line.level, hit && "hit", line.seq === opened?.seq && "opened"].filter(Boolean).join(" ")}
                style={{ minHeight: line.rows * LINE_HEIGHT }}
              >
                {json &&
                  (looksLikeJson(line.text) ? (
                    // Out of the tab order, which would hold one stop per line: `o` opens a line from the keyboard.
                    <button type="button" className="logv-open" tabIndex={-1} data-seq={line.seq} aria-label="Open the line as JSON" aria-expanded={line.seq === opened?.seq} onClick={() => open(line)}>
                      {"{}"}
                    </button>
                  ) : (
                    <span />
                  ))}
                {several && <Tag stream={line.stream} />}
                {timestamps && (
                  <time className="logv-time" dateTime={line.time} title={line.time}>
                    {line.time.slice(11, 23)}
                  </time>
                )}
                <span className="logv-text">{marked(line.text, search, current)}</span>
              </div>
            ))}
            <div aria-hidden="true" style={{ height: after * LINE_HEIGHT }} />
          </>
        )}
      </div>
      {opened && <JsonLine line={opened} pod={several ? streams[opened.stream]?.pod : undefined} onMove={moveTo} onClose={close} />}
      {!following && total > 0 && (
        <div className="logv-paused">
          <span>
            {search ? "Paused while you search. " : "Paused. "}
            <strong>
              {arrived} new {arrived === 1 ? "line" : "lines"}
            </strong>
            {paused?.time && ` since ${paused.time.slice(11, 19)}`}.
          </span>
          <Button size="sm" aria-keyshortcuts="End" onClick={() => onFollow(true)}>
            Jump to latest
          </Button>
        </div>
      )}
    </section>
  );
}
