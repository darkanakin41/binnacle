import { lazy, Suspense, useState, type KeyboardEvent } from "react";
import { chartName, type Revision } from "../../../helm";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import { ConfirmDialog } from "../../molecules/ConfirmDialog/ConfirmDialog";
import { useFullWidth } from "../Workspace/pane";
import "./HelmUpgrade.css";

// The editor loads with the first upgrade, so it stays out of the start-up bundle.
const YamlDiff = lazy(() => import("../YamlView/YamlDiff").then(({ YamlDiff }) => ({ default: YamlDiff })));

/** A repository that holds the chart of the release, with its versions newest first. */
export type Source = { url: string; name: string; versions: string[] };
/** What to upgrade to: the chart of the release at `source`, or `chart` as helm takes it. An empty version is the latest. */
export type Target = { source?: Source; chart: string; version: string; values: string };

type Props = {
  name: string;
  namespace: string;
  /** The deployed revision. */
  now: Revision;
  /** The values the user gave it, as YAML. */
  values: string;
  /** Undefined while the repositories are read; with none, the user names the chart. */
  sources?: Source[];
  /** Absent while the cluster is read-only. */
  onUpgrade?: (target: Target) => void;
  onClose: () => void;
};

/**
 * Upgrades a release: the version, and the new values beside the ones it has now. It takes the full width of the
 * workspace, as the edit of an object does.
 */
export function HelmUpgrade({ name, namespace, now, values, sources, onUpgrade, onClose }: Props) {
  const [chosen, setChosen] = useState<{ url?: string; version?: string }>({});
  const [typed, setTyped] = useState({ chart: "", version: "" });
  const [edited, setEdited] = useState(values);
  const [hint, setHint] = useState<string>();
  const [discarding, setDiscarding] = useState(false);
  useFullWidth();
  const chart = chartName(now.chart);
  const source = sources?.find(({ url }) => url === chosen.url) ?? sources?.[0];

  const upgrade = () => {
    if (!sources || !onUpgrade) return;
    if (!source && !typed.chart.trim()) return setHint("Enter the chart to upgrade to.");
    setHint(undefined);
    onUpgrade(source ? { source, chart, version: chosen.version ?? source.versions[0], values: edited } : { ...typed, values: edited });
  };
  // One key press must not lose the new values: changed ones ask first.
  const close = () => (edited === values ? onClose() : setDiscarding(true));

  // Captured before CodeMirror, whose default keymap inserts a blank line on Ctrl Enter.
  const onKeyDownCapture = (event: KeyboardEvent) => {
    if (discarding || event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    upgrade();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || discarding) return;
    event.preventDefault();
    close();
  };

  return (
    // Focusable, so a click beside its controls keeps Esc and Ctrl Enter working.
    <div className="yaml" data-region="edit" tabIndex={-1} onKeyDown={onKeyDown} onKeyDownCapture={onKeyDownCapture}>
      <div className="yaml-head" data-keys>
        <Button size="sm" variant="ghost" aria-keyshortcuts="Escape" onClick={close}>
          Close
        </Button>
        <span className="yaml-title">
          <span className="faint">{namespace} / </span>
          Upgrade {name}
        </span>
      </div>
      <div className="helm-to">
        <span>
          Chart <code>{now.chart}</code> to
        </span>
        {!sources ? (
          <span className="faint" role="status">
            Looking for {chart} in the chart repositories...
          </span>
        ) : source ? (
          <>
            <label>
              Repository{" "}
              <select className="input" value={source.url} onChange={(e) => setChosen({ url: e.target.value })}>
                {sources.map(({ url, name }) => (
                  <option key={url} value={url}>
                    {name} ({url})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Version{" "}
              <select className="input" value={chosen.version ?? source.versions[0]} onChange={(e) => setChosen({ url: source.url, version: e.target.value })}>
                {source.versions.map((version) => (
                  <option key={version}>{version}</option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <>
            <label>
              Chart <Input value={typed.chart} placeholder="repo/chart, a path or oci://" spellCheck={false} onChange={(e) => setTyped({ ...typed, chart: e.target.value })} />
            </label>
            <label>
              Version <Input value={typed.version} placeholder="Latest" spellCheck={false} onChange={(e) => setTyped({ ...typed, version: e.target.value })} />
            </label>
            <span className="faint">No chart repository of the cluster holds {chart}: name the chart.</span>
          </>
        )}
      </div>
      <Suspense
        fallback={
          <p className="detail-loading faint" role="status">
            Opening the editor...
          </p>
        }
      >
        <YamlDiff label={`Values of ${name}`} a={{ name: "Values now", text: values }} b={{ name: "New values", text: values }} onEdit={setEdited} />
      </Suspense>
      <div className="applybar" data-keys>
        <span className="faint" role="status">
          {hint ?? `Becomes revision ${now.revision + 1}. You can roll back to ${now.revision}.`}
        </span>
        <div className="right">
          <Button variant="primary" aria-keyshortcuts="Control+Enter" disabled={!sources || !onUpgrade} onClick={upgrade}>
            Upgrade release
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={discarding}
        title={`Discard the new values of ${name}?`}
        where={
          <span>
            Helm release in <b>{namespace}</b>
          </span>
        }
        env=""
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        focusCancel
        onConfirm={onClose}
        onCancel={() => setDiscarding(false)}
      >
        The new values are lost; the release stays as it is.
      </ConfirmDialog>
    </div>
  );
}
