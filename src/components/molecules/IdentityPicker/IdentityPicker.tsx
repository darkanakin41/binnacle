import { useState } from "react";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import { Segmented } from "../Segmented/Segmented";
import { usePicker } from "../../../keyboard/usePicker";

/** Who a cluster acts as, as `cluster_identity` and `impersonate` answer. */
export type Identity = { user: string; groups: string[]; impersonated: boolean };
/** `--as` and `--as-group`. */
export type Impersonation = { user: string; groups: string[] };

type Props = {
  /** Undefined until the cluster answers. */
  identity?: Identity;
  /** Null acts as the kubeconfig user again. Rejects with why the cluster refused. */
  onImpersonate: (impersonation: Impersonation | null) => Promise<void>;
};

type Subject = "user" | "account";
const SUBJECTS: { value: Subject; label: string }[] = [
  { value: "user", label: "User" },
  { value: "account", label: "Service account" },
];

const words = (text: string) =>
  text
    .split(",")
    .map((word) => word.trim())
    .filter(Boolean);

/** Who every request of the cluster acts as: the kubeconfig user, or a user, groups or a service account it impersonates. Ctrl Shift A. */
export function IdentityPicker({ identity, onImpersonate }: Props) {
  const { chip, menu, place, close } = usePicker("a");
  const [subject, setSubject] = useState<Subject>("user");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const run = (impersonation: Impersonation | null) => {
    setBusy(true);
    setError(undefined);
    onImpersonate(impersonation).then(
      () => {
        setBusy(false);
        close();
      },
      (reason: { message?: string }) => {
        setBusy(false);
        setError(reason?.message ?? String(reason));
      },
    );
  };

  return (
    <>
      <button
        ref={chip}
        type="button"
        className={`chip${identity?.impersonated ? " impersonated" : ""}`}
        popoverTarget="ctx-identity"
        aria-keyshortcuts="Control+Shift+A"
        onClick={place}
      >
        As <b>{identity?.user ?? "..."}</b>
        {identity?.impersonated && <span className="sr">(impersonated)</span>}
        <span className="faint" aria-hidden="true">
          Ctrl Shift A
        </span>
      </button>
      <div ref={menu} id="ctx-identity" className="menu ctx-form" popover="auto" role="dialog" aria-label="Act as">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const field = (name: string) => form.get(name)?.toString().trim() ?? "";
            const user = subject === "user" ? field("user") : `system:serviceaccount:${field("namespace")}:${field("account")}`;
            run({ user, groups: words(field("groups")) });
          }}
        >
          <div className="mrow faint">
            Now {identity?.impersonated ? "impersonating" : "the context identity"}: {identity?.user ?? "unknown"}
            {identity?.groups.length ? ` (${identity.groups.join(", ")})` : ""}
          </div>
          <div className="mrow">
            <Segmented label="Impersonate" options={SUBJECTS} value={subject} onChange={setSubject} />
          </div>
          {subject === "user" ? (
            <div className="mrow">
              <Input name="user" aria-label="User" placeholder="User, such as jane@example.com" required />
            </div>
          ) : (
            <div className="mrow two">
              <Input name="namespace" aria-label="Service account namespace" placeholder="Namespace" required />
              <Input name="account" aria-label="Service account name" placeholder="Name" required />
            </div>
          )}
          <div className="mrow">
            <Input name="groups" aria-label="Groups" placeholder="Groups, separated by commas" />
          </div>
          <div className="mrow acts">
            <Button size="sm" type="submit" disabled={busy}>
              Impersonate
            </Button>
            {identity?.impersonated && (
              <Button size="sm" type="button" disabled={busy} onClick={() => run(null)}>
                Use the context identity
              </Button>
            )}
          </div>
          {error && (
            <p role="alert" className="mnote">
              {error}
            </p>
          )}
        </form>
      </div>
    </>
  );
}
