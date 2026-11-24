import { useState, type KeyboardEvent } from "react";
import { displayName, sameForward, type AllClusterSettings, type SavedForward } from "../../../clusters";
import { shortcutOf } from "../../../keyboard/keys";
import { STATUS, type Status } from "../../../theme/status";
import { Button } from "../../atoms/Button/Button";
import { Kbd } from "../../atoms/Kbd/Kbd";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { ConfirmDialog } from "../../molecules/ConfirmDialog/ConfirmDialog";
import { age } from "../ResourceList/columns";
import { Table, type Column } from "../Table/Table";
import "./PortForwardList.css";

/** A forward as src-tauri/src/forward.rs lists it; `failed` says why a saved one did not start on launch. */
export type RunningForward = SavedForward & { id: number; context: string; pod?: string | null; error?: string | null; failed?: string; startedAt?: number };

type Props = {
  forwards?: RunningForward[];
  error?: string;
  settings: AllClusterSettings;
  /** Shows the heading; without it the list sits under a heading of its own, as in a cluster's settings. */
  title?: string;
  now?: number;
  onStop: (forwards: RunningForward[]) => void;
  onRestore: (forward: RunningForward, restore: boolean) => void;
  onNew?: () => void;
};

const statusOf = (forward: RunningForward): [Status, string] => (forward.failed ? ["fail", "Failed"] : forward.error ? ["pend", "Reconnecting"] : ["ok", "Active"]);

/** "3 running, 1 failed in homelab", per cluster. */
function counts(forwards: RunningForward[], settings: AllClusterSettings) {
  const contexts = [...new Set(forwards.map((forward) => forward.context))];
  return contexts
    .map((context) => {
      const of = forwards.filter((forward) => forward.context === context);
      const failed = of.filter((forward) => forward.failed).length;
      const running = `${of.length - failed} running${failed ? `, ${failed} failed` : ""}`;
      return `${running} in ${displayName(context, settings[context])}`;
    })
    .join(" · ");
}

/** The port forwards, which run until stopped or the app quits. */
export function PortForwardList({ forwards, error, settings, title, now = Date.now(), onStop, onRestore, onNew }: Props) {
  const [selected, setSelected] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const saved = (forward: RunningForward) => settings[forward.context]?.forwards?.some((other) => sameForward(other, forward)) ?? false;
  const all = forwards ?? [];
  const stopAll = () => (all.length > 1 ? setConfirming(true) : onStop(all));

  const columns: Column<RunningForward>[] = [
    {
      key: "status",
      header: "Status",
      width: 136,
      render: (forward) => {
        const [status, label] = statusOf(forward);
        return (
          <span className="pfw-status" style={{ color: STATUS[status].color }}>
            <StatusIcon status={status} />
            {label}
          </span>
        );
      },
    },
    { key: "local", header: "Local address", width: 140, name: true, render: (forward) => `127.0.0.1:${forward.localPort}` },
    { key: "target", header: "Target", width: 210, name: true, render: (forward) => `${forward.kind === "Service" ? "svc" : "pod"}/${forward.name}:${forward.port}` },
    { key: "namespace", header: "Namespace", width: 110, render: (forward) => forward.namespace },
    { key: "cluster", header: "Cluster", width: 120, render: (forward) => displayName(forward.context, settings[forward.context]) },
    { key: "pod", header: "Through pod", render: (forward) => <span title={forward.failed ?? forward.error ?? undefined}>{forward.failed ?? forward.error ?? forward.pod ?? "-"}</span> },
    { key: "up", header: "Up", width: 64, numeric: true, render: (forward) => (forward.startedAt ? age(new Date(forward.startedAt).toISOString(), now) : "-") },
    {
      key: "restore",
      header: "Restore on launch",
      width: 130,
      render: (forward) => (
        <input type="checkbox" role="switch" className="pfw-toggle" aria-label="Restore on launch" checked={saved(forward)} onChange={(e) => onRestore(forward, e.target.checked)} />
      ),
    },
    {
      key: "actions",
      header: <span className="pfw-hidden">Actions</span>,
      width: 150,
      render: (forward) => (
        <span className="pfw-acts">
          {!forward.failed && (
            // shortcut: a plain link, which the webview opens itself; #90 opens it in the system browser.
            <a className="btn sm" href={`http://localhost:${forward.localPort}`} target="_blank" rel="noreferrer">
              Open
            </a>
          )}
          <Button size="sm" variant="ghost" onClick={() => onStop([forward])}>
            Stop
          </Button>
        </span>
      ),
    },
  ];

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!onNew || event.defaultPrevented || shortcutOf(event.nativeEvent) !== "n") return;
    event.preventDefault();
    onNew();
  };

  return (
    // Untitled, it sits in a section that names it, which would name a second landmark the same.
    <section className="pfw" aria-label={title} data-region="list" onKeyDown={onKeyDown}>
      <div className="pfw-head">
        {title ? (
          <h1>
            {title} {all.length > 0 && <span className="pfw-count">{counts(all, settings)}</span>}
          </h1>
        ) : (
          <span className="pfw-count">{all.length > 0 ? counts(all, settings) : ""}</span>
        )}
        <span className="pfw-spacer" />
        {all.length > 0 && (
          <Button size="sm" variant="ghost" onClick={stopAll}>
            Stop all
          </Button>
        )}
        {onNew && (
          <Button size="sm" variant="primary" aria-keyshortcuts="n" onClick={onNew}>
            New port forward <Kbd>n</Kbd>
          </Button>
        )}
      </div>
      <div className="pfw-table">
        <Table
          label="Port forwards"
          columns={columns}
          rows={all}
          rowKey={(forward) => String(forward.id)}
          selectedKey={selected}
          onSelect={setSelected}
          loading={!forwards && !error}
          error={error}
          empty="No port forwards. Start one from the header of a pod or a service."
        />
      </div>
      <ConfirmDialog
        open={confirming}
        title={`Stop ${all.length} port forwards?`}
        where={
          <span>
            On <b>{[...new Set(all.map((forward) => displayName(forward.context, settings[forward.context])))].join(", ")}</b>
          </span>
        }
        env=""
        confirmLabel="Stop all"
        onConfirm={() => {
          setConfirming(false);
          onStop(all);
        }}
        onCancel={() => setConfirming(false)}
      >
        Their local ports close, and they no longer start on launch.
      </ConfirmDialog>
    </section>
  );
}
