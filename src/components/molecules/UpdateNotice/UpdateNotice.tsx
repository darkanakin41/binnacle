import { Button } from "../../atoms/Button/Button";
import { ExternalLink } from "../../atoms/ExternalLink/ExternalLink";
import { percent, RELEASES_URL, type UpdateState } from "../../../updates";
import "./UpdateNotice.css";

type Props = {
  state: UpdateState;
  onInstall: () => void;
  onDismiss: () => void;
};

/** A new version, its download, or why the check or the install failed, in the status bar. Nothing installs unasked. */
export function UpdateNotice({ state, onInstall, onDismiss }: Props) {
  if ("downloading" in state) {
    const done = percent(state.downloaded, state.total);
    return (
      <span className="update-notice" role="status">
        Downloading Binnacle {state.downloading.version}
        {done !== undefined && `: ${done}%`}
      </span>
    );
  }
  return (
    <span className="update-notice" role="status">
      {"available" in state ? (
        <>
          A new version is available: Binnacle {state.available.version}
          {state.available.installable ? (
            <Button size="sm" variant="primary" onClick={onInstall}>
              Install and restart
            </Button>
          ) : (
            <ExternalLink href={RELEASES_URL}>Releases page</ExternalLink>
          )}
        </>
      ) : "error" in state ? (
        `Update failed: ${state.error}`
      ) : (
        "Binnacle is up to date"
      )}
      <Button size="sm" variant="ghost" onClick={onDismiss}>
        {"available" in state ? "Later" : "Dismiss"}
      </Button>
    </span>
  );
}
