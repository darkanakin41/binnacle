import { Channel, invoke } from "@tauri-apps/api/core";
import { lazy, Suspense, useCallback } from "react";
import type { OpenShell } from "./components/organisms/ShellView/ShellView";

// xterm loads with the first shell, so it stays out of the start-up bundle.
const ShellView = lazy(() => import("./components/organisms/ShellView/ShellView").then(({ ShellView }) => ({ default: ShellView })));

/** A shell in one pod, see src-tauri/src/shell.rs. */
export type ShellTarget = { context: string; namespace: string; pod: string; containers: string[] };

const PREFIX = "shell:";

/** The drawn bytes are told this many at a time; far below the window of crates/binnacle-kube/src/shell.rs, or the shell would wait forever. */
const DRAWN_BYTES = 64 * 1024;

/** The workspace view of a shell; JSON, as a context name may hold slashes. */
export const shellView = (target: ShellTarget) => PREFIX + JSON.stringify(target);

export function viewShell(view: string): ShellTarget | undefined {
  return view.startsWith(PREFIX) ? JSON.parse(view.slice(PREFIX.length)) : undefined;
}

/** A shell in the pod on a session in Rust; closing the view closes the session. */
export function PodShell({ context, namespace, pod, containers }: ShellTarget) {
  const open = useCallback<OpenShell>(
    async (container, columns, rows, output, ended) => {
      const channel = new Channel<ArrayBuffer | { ended: string | null }>();
      let session: number | undefined;
      let drawn = 0;
      const tellDrawn = () => {
        if (session === undefined || drawn < DRAWN_BYTES) return;
        void invoke("shell_drawn", { session, bytes: drawn });
        drawn = 0;
      };
      channel.onmessage = (message) => {
        if (!(message instanceof ArrayBuffer)) return ended(message.ended);
        output(new Uint8Array(message), () => {
          drawn += message.byteLength;
          tellDrawn();
        });
      };
      session = await invoke<number>("open_shell", { context, namespace, pod, container, columns, rows, output: channel });
      tellDrawn();
      return {
        keys: (keys) => invoke("shell_input", { session, keys }),
        resize: (columns, rows) => invoke("resize_shell", { session, columns, rows }),
        close: () => invoke("close_shell", { session }),
      };
    },
    [context, namespace, pod],
  );
  return (
    <Suspense
      fallback={
        <p className="detail-loading faint" role="status">
          Opening the shell...
        </p>
      }
    >
      <ShellView label={`pod/${pod}`} containers={containers} open={open} />
    </Suspense>
  );
}
