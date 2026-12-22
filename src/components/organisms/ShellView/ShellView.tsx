import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { Button } from "../../atoms/Button/Button";
import "./ShellView.css";

/** An open shell: the keys typed, the terminal size, and closing it. */
export type Session = { keys: (keys: string) => void; resize: (columns: number, rows: number) => void; close: () => void };

/**
 * Opens a shell sized `columns` x `rows`; its output goes to `output`, which calls `drawn` once the terminal drew it, and
 * `ended` tells why it ended, null after an exit.
 */
export type OpenShell = (
  container: string | undefined,
  columns: number,
  rows: number,
  output: (data: Uint8Array, drawn?: () => void) => void,
  ended: (message: string | null) => void,
) => Promise<Session>;

type State = { kind: "connecting" } | { kind: "connected" } | { kind: "ended"; message: string | null } | { kind: "failed"; message: string };

type Props = {
  /** What the shell runs in, such as `pod/web-1`. */
  label: string;
  /** Offered when there are several. */
  containers: string[];
  open: OpenShell;
};

const STATE_TEXT = { connecting: "Connecting", connected: "Connected", ended: "Ended", failed: "Failed" };

/** A terminal on a shell. A session lives as long as the view: unmounting closes it. */
export function ShellView({ label, containers, open }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [terminal, setTerminal] = useState<Terminal>();
  const [container, setContainer] = useState(containers[0]);
  const [state, setState] = useState<State>({ kind: "connecting" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const element = host.current!;
    const style = getComputedStyle(element);
    const token = (name: string) => style.getPropertyValue(name).trim();
    // shortcut: the colours are read once, so a theme change shows in shells opened after it; follow the theme when users ask.
    const created = new Terminal({
      fontFamily: token("--mono"),
      fontSize: 12,
      cursorBlink: true,
      theme: { background: token("--bg0"), foreground: token("--fg"), cursor: token("--fg"), selectionBackground: token("--line2") },
    });
    const fit = new FitAddon();
    created.loadAddon(fit);
    created.open(element);
    // F6 leaves the terminal, so the keyboard is never trapped in it; every other key goes to the shell.
    created.attachCustomKeyEventHandler((event) => event.key !== "F6");
    const keepKeys = (event: KeyboardEvent) => {
      if (event.key !== "F6") event.stopPropagation();
    };
    // The app's shortcuts listen on the window: Alt+digit, Esc, Ctrl+K and the others stop here and reach the shell.
    element.addEventListener("keydown", keepKeys);
    const resized = new ResizeObserver(() => fit.fit());
    resized.observe(element);
    fit.fit();
    setTerminal(created);
    return () => {
      resized.disconnect();
      element.removeEventListener("keydown", keepKeys);
      created.dispose();
    };
  }, []);

  useEffect(() => {
    if (!terminal) return;
    let closed = false;
    let session: Session | undefined;
    setState({ kind: "connecting" });
    open(
      container,
      terminal.cols,
      terminal.rows,
      (data, drawn) => terminal.write(data, drawn),
      (message) => !closed && setState({ kind: "ended", message }),
    ).then(
      (opened) => {
        if (closed) return opened.close();
        session = opened;
        setState((before) => (before.kind === "connecting" ? { kind: "connected" } : before));
        terminal.focus();
      },
      (reason: { message?: string }) => !closed && setState({ kind: "failed", message: reason.message ?? String(reason) }),
    );
    const typed = terminal.onData((keys) => session?.keys(keys));
    const resized = terminal.onResize(({ cols, rows }) => session?.resize(cols, rows));
    return () => {
      closed = true;
      typed.dispose();
      resized.dispose();
      session?.close();
    };
  }, [terminal, open, container, attempt]);

  const over = state.kind === "ended" || state.kind === "failed";
  return (
    <section className="shv" aria-label={`Shell in ${label}`}>
      <div className="shv-bar">
        <span className="shv-title">{label}</span>
        {containers.length > 1 && (
          <select className="shv-select" aria-label="Container" value={container} onChange={(e) => setContainer(e.target.value)}>
            {containers.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        )}
        <div className="shv-tools">
          <span className={`shv-state ${state.kind}`} role="status">
            {STATE_TEXT[state.kind]}
            {over && state.message && `: ${state.message}`}
          </span>
          {over && (
            <Button size="sm" onClick={() => setAttempt((count) => count + 1)}>
              Reconnect
            </Button>
          )}
        </div>
      </div>
      <div className="shv-tty" ref={host} data-region="terminal" />
    </section>
  );
}
