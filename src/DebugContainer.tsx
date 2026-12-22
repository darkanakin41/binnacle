import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { ConnectError } from "./App";
import type { Environment } from "./clusters";
import { TAGS } from "./components/atoms/EnvTag/EnvTag";
import { Input } from "./components/atoms/Input/Input";
import { ConfirmDialog } from "./components/molecules/ConfirmDialog/ConfirmDialog";

type Props = {
  context: string;
  namespace: string;
  pod: string;
  containers: string[];
  /** The name the user gave the cluster. */
  cluster: string;
  environment: Environment;
  /** The debug container `name` runs: opens a shell in it. */
  onStarted: (name: string) => void;
  onClose: () => void;
};

/** Asks for the image of a debug container and the container it goes beside, then starts it. */
export function DebugContainer({ context, namespace, pod, containers, cluster, environment, onStarted, onClose }: Props) {
  const [image, setImage] = useState("busybox:1.37");
  const [target, setTarget] = useState(containers[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Closed while the image is pulled: the container still comes, but no shell opens over what the user does then.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const start = () => {
    if (!image.trim()) return setError("Enter an image.");
    setBusy(true);
    setError(undefined);
    invoke<string>("start_debug", { context, namespace, pod, target, image }).then(
      (name) => open.current && onStarted(name),
      (reason: ConnectError) => {
        setBusy(false);
        setError(reason.message);
      },
    );
  };

  return (
    <ConfirmDialog
      open
      title={`Debug pod ${pod}`}
      where={
        <span>
          Pod in <b>{namespace}</b> on <b>{cluster}</b>
        </span>
      }
      env={TAGS[environment]}
      prod={environment === "production"}
      confirmLabel="Start debug container"
      cancelLabel={busy ? "Close" : undefined}
      confirmVariant="primary"
      busy={busy}
      error={error}
      onConfirm={start}
      onCancel={onClose}
    >
      <label>
        Image <Input value={image} onChange={(e) => setImage(e.target.value)} autoComplete="off" spellCheck={false} />
      </label>{" "}
      <label>
        Beside container{" "}
        <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
          {containers.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <br />
      Adds a container of this image to the running pod and opens a shell in it. It needs <span className="mono">/bin/sh</span>, and sees the processes of {target}.
      <br />
      <strong>Kubernetes cannot remove it:</strong> it stays in the pod, idle, until the pod is deleted.
    </ConfirmDialog>
  );
}
