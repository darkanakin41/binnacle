import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { ConnectError } from "./App";
import type { Environment } from "./clusters";
import { TAGS } from "./components/atoms/EnvTag/EnvTag";
import { Input } from "./components/atoms/Input/Input";
import { ConfirmDialog } from "./components/molecules/ConfirmDialog/ConfirmDialog";

type Progress = { received: number; size: number };
/** `warning` is what `tar` said although the whole file came. */
export type Downloaded = { size: number; warning: string | null };

type Props = {
  context: string;
  namespace: string;
  pod: string;
  containers: string[];
  /** The name the user gave the cluster. */
  cluster: string;
  environment: Environment;
  onDone: (path: string, file: Downloaded) => void;
  onClose: () => void;
};

const UNITS = ["B", "KB", "MB", "GB", "TB"];
export function formatSize(bytes: number): string {
  const unit = bytes < 1000 ? 0 : Math.min(UNITS.length - 1, Math.floor(Math.log10(bytes) / 3));
  return `${+(bytes / 1000 ** unit).toFixed(1)} ${UNITS[unit]}`;
}

let nextId = 0;

/** Asks for a path in a container, then where to save it, and shows how the download goes; closing it cancels it. */
export function DownloadFile({ context, namespace, pod, containers, cluster, environment, onDone, onClose }: Props) {
  const [path, setPath] = useState("");
  const [container, setContainer] = useState(containers[0]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<Progress>();
  const [error, setError] = useState<string>();
  const running = useRef<number>(undefined);
  const cancel = () => {
    if (running.current !== undefined) void invoke("cancel_download", { id: running.current });
    running.current = undefined;
  };
  useEffect(() => cancel, []);

  const start = () => {
    const id = nextId++;
    running.current = id;
    setBusy(true);
    setProgress(undefined);
    setError(undefined);
    const updates = new Channel<Progress>();
    updates.onmessage = (update) => running.current === id && setProgress(update);
    invoke<Downloaded | null>("download_file", { id, context, namespace, pod, container, path, progress: updates }).then(
      (file) => {
        if (running.current !== id) return;
        running.current = undefined;
        setBusy(false);
        // Null when the user left the save dialog.
        if (file) onDone(path, file);
      },
      (reason: ConnectError) => {
        if (running.current !== id) return;
        running.current = undefined;
        setBusy(false);
        setProgress(undefined);
        setError(reason.message);
      },
    );
  };

  return (
    <ConfirmDialog
      open
      title={`Download a file from ${pod}`}
      where={
        <span>
          Pod in <b>{namespace}</b> on <b>{cluster}</b>
        </span>
      }
      env={TAGS[environment]}
      confirmLabel="Choose where to save"
      cancelLabel={busy ? "Cancel download" : undefined}
      confirmVariant="primary"
      busy={busy}
      error={error}
      onConfirm={start}
      onCancel={() => {
        cancel();
        onClose();
      }}
    >
      <label>
        Path in the container{" "}
        <Input value={path} placeholder="/var/log/app.log" disabled={busy} onChange={(e) => setPath(e.target.value)} autoComplete="off" spellCheck={false} />
      </label>{" "}
      <label>
        Container{" "}
        <select className="input" value={container} disabled={busy} onChange={(e) => setContainer(e.target.value)}>
          {containers.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <br />
      {progress ? (
        <>
          <progress aria-label="Download" value={progress.received} max={Math.max(progress.size, 1)} /> {formatSize(progress.received)} of {formatSize(progress.size)}
        </>
      ) : (
        <>
          One file, read with the <span className="mono">tar</span> of the container.
        </>
      )}
    </ConfirmDialog>
  );
}
