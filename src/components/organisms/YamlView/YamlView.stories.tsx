import { EditorView } from "@codemirror/view";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, spyOn, userEvent, waitFor } from "storybook/test";
import { denial } from "../../../access";
import { editGuard } from "../../../provenance";
import { EditGuard } from "../../molecules/EditGuard/EditGuard";
import { YamlEdit } from "./YamlEdit";
import { YamlView } from "./YamlView";

// A large pod: 40 containers with 25 variables each, about 3,000 lines of YAML.
const containers = Array.from({ length: 40 }, (_, c) => ({
  name: `worker-${c}`,
  image: `ghcr.io/example/worker:v1.${c}`,
  env: Array.from({ length: 25 }, (_, e) => ({ name: `SETTING_${e}`, value: `value-${c}-${e}` })),
  resources: { requests: { cpu: "100m", memory: "128Mi" }, limits: { memory: "256Mi" } },
}));
const POD = {
  apiVersion: "v1",
  kind: "Pod",
  metadata: {
    name: "batch-6c8d9b7f4-q7m2x",
    namespace: "apps",
    annotations: { "kubectl.kubernetes.io/last-applied-configuration": JSON.stringify({ spec: { containers: containers.slice(0, 3) } }) },
  },
  spec: { nodeName: "k3s-w-2", containers },
  status: { phase: "Running", podIP: "10.42.2.118" },
};

// Read-only without `edit`: no disabled or error state. The copy reports a failure, and the edit stories cover the rest.
const meta = {
  title: "Organisms/YamlView",
  component: YamlView,
  args: { object: POD, label: "YAML of Pod batch-6c8d9b7f4-q7m2x" },
  decorators: [(Story) => <div style={{ width: 560, height: 480, display: "flex" }}>{Story()}</div>],
} satisfies Meta<typeof YamlView>;
export default meta;
type Story = StoryObj<typeof meta>;

const editor = (canvasElement: HTMLElement) => canvasElement.querySelector<HTMLElement>(".cm-content")!;

export const LargeObject: Story = {
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole("textbox", { name: "YAML of Pod batch-6c8d9b7f4-q7m2x" })).toHaveAttribute("aria-readonly", "true");
    await expect(canvas.getByText("apiVersion")).toBeVisible();
    // Only the lines in view are drawn, so the last container is not in the page yet.
    await expect(canvas.queryByText("worker-39")).toBeNull();
    // The long annotation stays on one line.
    await expect(editor(canvasElement).textContent).toContain('last-applied-configuration: \'{"spec"');
  },
};

export const ReadOnly: Story = {
  play: async ({ canvasElement }) => {
    const content = editor(canvasElement);
    await userEvent.click(content);
    await userEvent.keyboard("typed");
    await expect(content.textContent).not.toContain("typed");
  },
};

export const Search: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(editor(canvasElement));
    await userEvent.keyboard("{Control>}f{/Control}");
    const field = await canvas.findByRole("textbox", { name: "Find" });
    await expect(field).toHaveFocus();
    await userEvent.type(field, "worker-39");
    await userEvent.click(canvas.getByRole("button", { name: "next" }));
    // Going to the match scrolls the last container into view.
    await waitFor(() => expect(editor(canvasElement).textContent).toContain("name: worker-39"));
  },
};

export const Fold: Story = {
  play: async ({ canvas, canvasElement }) => {
    const lines = () => editor(canvasElement).textContent!;
    await expect(lines()).toContain("namespace: apps");
    // The first foldable line is `metadata:`.
    await userEvent.click(canvas.getAllByTitle("Fold line")[0]);
    await waitFor(() => expect(lines()).not.toContain("namespace: apps"));
    await expect(canvas.getByLabelText("folded code")).toBeVisible();
  },
};

export const Copy: Story = {
  play: async ({ canvas }) => {
    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await userEvent.click(canvas.getByRole("button", { name: "Copy" }));
    await expect(write).toHaveBeenCalledWith(expect.stringMatching(/^apiVersion: v1\nkind: Pod\n/));
    await expect(canvas.getByRole("status")).toHaveTextContent("Copied");
  },
};

export const CopyFailed: Story = {
  play: async ({ canvas }) => {
    spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    await userEvent.click(canvas.getByRole("button", { name: "Copy" }));
    await expect(canvas.getByRole("status")).toHaveTextContent("Copy failed");
  },
};

const DEPLOYMENT = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "apps", resourceVersion: "4815162" },
  spec: { replicas: 1, selector: { matchLabels: { app: "web" } } },
};
const SCHEMA = {
  components: {
    schemas: {
      Deployment: {
        type: "object",
        properties: {
          apiVersion: { type: "string" },
          kind: { type: "string" },
          metadata: { type: "object", "x-kubernetes-preserve-unknown-fields": true },
          spec: { type: "object", properties: { replicas: { type: "integer" }, selector: { type: "object", "x-kubernetes-preserve-unknown-fields": true } } },
        },
        "x-kubernetes-group-version-kind": [{ group: "apps", version: "v1", kind: "Deployment" }],
      },
    },
  },
};
const edit = (save = fn(() => Promise.resolve())) => ({ schema: () => Promise.resolve(SCHEMA), save, reload: fn() });

/** Replaces `from` with `to` in the editor, as typing would. */
function change(canvasElement: HTMLElement, from: string, to: string) {
  const view = EditorView.findFromDOM(editor(canvasElement))!;
  const at = view.state.doc.toString().indexOf(from);
  view.dispatch({ changes: { from: at, to: at + from.length, insert: to } });
}

const editArgs = { object: DEPLOYMENT, label: "YAML of Deployment web" };

export const EditDenied: Story = {
  args: { ...editArgs, edit: { ...edit(), denied: denial("work-prod", { verb: "update", group: "apps", plural: "deployments", namespace: "apps", name: "web" }) } },
  play: async ({ canvas }) => {
    const button = canvas.getByRole("button", { name: "Edit" });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAccessibleDescription("Your user on work-prod may not update deployments.apps/web in apps.");
  },
};

export const Edit: Story = {
  args: { ...editArgs, edit: edit() },
  play: async ({ args, canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    await expect(canvas.getByRole("textbox", { name: "YAML of Deployment web" })).not.toHaveAttribute("aria-readonly");
    change(canvasElement, "replicas: 1", "replicas: 3");
    await userEvent.click(canvas.getByRole("button", { name: /^Review changes/ }));

    await expect(await canvas.findByText("Accepted by the API server")).toBeVisible();
    await expect(canvas.getByRole("textbox", { name: "YAML of Deployment web, on the cluster" })).toHaveTextContent("replicas: 1");
    await expect(canvas.getByRole("textbox", { name: "YAML of Deployment web, your version" })).toHaveTextContent("replicas: 3");
    await expect(canvas.getByText(/^resourceVersion 4815162 - read \d\d:\d\d:\d\d$/)).toBeVisible();
    await expect(canvas.getByText("1 line changed")).toBeVisible();
    await expect(canvas.getByText("Valid apps/v1 Deployment")).toBeVisible();
    await expect(canvas.getByRole("radio", { name: "Review changes 1" })).toBeChecked();
    const object = expect.objectContaining({ spec: expect.objectContaining({ replicas: 3 }) });
    await expect(args.edit!.save).toHaveBeenCalledWith(object, true, false);
    await userEvent.click(canvas.getByRole("button", { name: /^Apply/ }));
    await expect(args.edit!.save).toHaveBeenLastCalledWith(object, false, false);
    // Applied, the view is read-only again.
    await waitFor(() => expect(canvas.getByRole("button", { name: "Edit" })).toBeVisible());
  },
};

export const EditProblems: Story = {
  args: { ...editArgs, edit: edit() },
  play: async ({ args, canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    await userEvent.click(canvas.getByRole("button", { name: /^Review changes/ }));
    await expect(canvas.getByRole("status")).toHaveTextContent("Nothing changed yet.");
    change(canvasElement, "replicas: 1", "replicas: three");
    await userEvent.click(canvas.getByRole("button", { name: /^Review changes/ }));
    await expect(canvas.getByRole("status")).toHaveTextContent("Fix 1 problem first.");
    await expect(args.edit!.save).not.toHaveBeenCalled();
    // The linter marks the field in the editor too.
    await waitFor(() => expect(canvasElement.querySelector(".cm-lintRange-error")).toHaveTextContent("three"));
  },
};

export const DryRunRefused: Story = {
  // Without the schema of the kind, only the dry run checks the fields.
  args: {
    ...editArgs,
    edit: { ...edit(fn(() => Promise.reject({ kind: "failed", message: 'Deployment.apps "web" is invalid: spec.replicas: Invalid value: -1' }))), schema: () => Promise.reject() },
  },
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    change(canvasElement, "replicas: 1", "replicas: -1");
    await userEvent.click(canvas.getByRole("button", { name: /^Review changes/ }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("spec.replicas: Invalid value: -1");
    await expect(canvas.getByText("None for apps/v1 Deployment, the dry run checks it")).toBeVisible();
    await expect(canvas.getByRole("button", { name: /^Apply/ })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Back to edit" }));
    await expect(canvas.getByRole("textbox", { name: "YAML of Deployment web" })).toHaveTextContent("replicas: -1");
  },
};

export const Conflict: Story = {
  args: { ...editArgs, edit: edit(fn(() => Promise.reject({ kind: "conflict", message: "the object has been modified" }))) },
  play: async ({ args, canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    change(canvasElement, "replicas: 1", "replicas: 2");
    await userEvent.click(canvas.getByRole("button", { name: /^Review changes/ }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Changed on the cluster since you opened it, so nothing was applied.");
    await expect(canvas.getByRole("button", { name: /^Apply/ })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Reload" }));
    await expect(args.edit!.reload).toHaveBeenCalled();
    // The live object replaces the draft.
    await waitFor(() => expect(canvas.getByRole("button", { name: "Edit" })).toBeVisible());
  },
};

/** A changed field another manager owns refuses the dry run; Force apply checks again with force, then applies with it. */
export const FieldConflict: Story = {
  args: {
    ...editArgs,
    edit: edit(
      fn((_object: unknown, _dryRun: boolean, force: boolean) =>
        force ? Promise.resolve() : Promise.reject({ kind: "fieldConflict", message: "Apply failed with 1 conflict", fields: [{ field: "spec.replicas", manager: "helm" }] }),
      ),
    ),
  },
  play: async ({ args, canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    change(canvasElement, "replicas: 1", "replicas: 2");
    await userEvent.click(canvas.getByRole("button", { name: /^Review changes/ }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Field spec.replicas belongs to helm. Nothing was applied.");
    await expect(canvas.getByRole("button", { name: /^Apply/ })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Force apply" }));
    await expect(await canvas.findByText("Accepted by the API server")).toBeVisible();
    await expect(canvas.getByText("Server-side apply, forced, as field manager binnacle")).toBeVisible();
    const object = expect.objectContaining({ spec: expect.objectContaining({ replicas: 2 }) });
    await expect(args.edit!.save).toHaveBeenLastCalledWith(object, true, true);
    await userEvent.click(canvas.getByRole("button", { name: /^Apply anyway/ }));
    await expect(args.edit!.save).toHaveBeenLastCalledWith(object, false, true);
  },
};

const GUARD = editGuard(
  DEPLOYMENT,
  { managedBy: null, deployedBy: { kind: "Argo CD", name: "web", confidence: "med", source: "annotation argocd.argoproj.io/tracking-id" }, lastWrittenBy: null },
  { namespace: "argocd", name: "web", automated: true, selfHeal: true, source: null },
)!;

/** The confirm of a managed object, which ResourceView shows, declined: the review stays, with nothing refused. */
export const EditManaged: Story = {
  args: {
    ...editArgs,
    edit: {
      ...edit(fn((_object: unknown, dryRun: boolean) => (dryRun ? Promise.resolve() : Promise.reject({ kind: "cancelled", message: "" })))),
      guard: (copyPatch?: () => Promise<void>) => <EditGuard guard={GUARD} onOpen={fn()} onCopyPatch={copyPatch} />,
    },
  },
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    await expect(canvas.getByRole("note")).toHaveTextContent("This Deployment is deployed by Argo CD app web");
    // Nothing to copy before the review.
    await expect(canvas.queryByRole("button", { name: "Copy the patch" })).toBeNull();
    change(canvasElement, "replicas: 1", "replicas: 2");
    await userEvent.click(canvas.getByRole("button", { name: /^Review changes/ }));
    await expect(await canvas.findByText("Accepted by the API server")).toBeVisible();
    await expect(canvas.getByRole("note")).toBeVisible();
    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await userEvent.click(canvas.getByRole("button", { name: "Copy the patch" }));
    await expect(write).toHaveBeenCalledWith(JSON.stringify({ spec: { replicas: 2 } }, null, 2));
    await expect(await canvas.findByText("Copied the patch")).toBeVisible();
    const apply = canvas.getByRole("button", { name: /^Apply anyway\u2026/ });
    // The guarded apply is the neutral button, not the primary one.
    await expect(apply).not.toHaveClass("primary");
    await userEvent.click(apply);
    await waitFor(() => expect(apply).toBeEnabled());
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/** Esc closes the edit, except when the search panel of the editor takes it first. */
export const EscCloses: Story = {
  args: { ...editArgs, edit: edit() },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    await expect(canvas.getByText("apps /")).toBeVisible();
    await userEvent.keyboard("{Control>}f{/Control}");
    await expect(await canvas.findByRole("textbox", { name: "Find" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByRole("textbox", { name: "Find" })).toBeNull());
    await expect(canvas.getByRole("radiogroup", { name: "Mode" })).toBeVisible();
    // Nothing changed, so Esc closes at once.
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.getByRole("button", { name: "Edit" })).toBeVisible());
    await expect(canvas.queryByRole("dialog")).toBeNull();
  },
};

/** Esc on a changed draft asks first: Keep editing (the default) keeps it, Discard closes. */
export const EscAsksOnChanges: Story = {
  args: { ...editArgs, edit: edit() },
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    change(canvasElement, "replicas: 1", "replicas: 5");
    await userEvent.click(editor(canvasElement));
    await userEvent.keyboard("{Escape}");
    const dialog = await canvas.findByRole("dialog", { name: "Discard your changes to Deployment web?" });
    const keep = canvas.getByRole("button", { name: "Keep editing" });
    await expect(keep).toHaveFocus();
    await userEvent.click(keep);
    await waitFor(() => expect(dialog).not.toBeVisible());
    await expect(canvas.getByRole("textbox", { name: "YAML of Deployment web" })).toHaveTextContent("replicas: 5");

    await userEvent.click(canvas.getByRole("button", { name: /^Close/ }));
    await userEvent.click(await canvas.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(canvas.getByRole("button", { name: "Edit" })).toBeVisible());
    await expect(canvas.getByRole("textbox", { name: "YAML of Deployment web" })).toHaveTextContent("replicas: 1");
  },
};

/** The mode control of the head runs the review and goes back to the edit. */
export const ModeSwitch: Story = {
  args: { ...editArgs, edit: edit() },
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    change(canvasElement, "replicas: 1", "replicas: 2");
    await userEvent.click(canvas.getByRole("radio", { name: /Review changes/ }));
    await expect(await canvas.findByRole("textbox", { name: "YAML of Deployment web, your version" })).toHaveTextContent("replicas: 2");
    await userEvent.click(canvas.getByRole("radio", { name: "Edit" }));
    await expect(canvas.getByRole("textbox", { name: "YAML of Deployment web" })).toHaveTextContent("replicas: 2");
  },
};

/** Ctrl Enter goes from the edit to the review, then applies once the dry run passed. */
export const CtrlEnterApplies: Story = {
  args: { ...editArgs, edit: edit() },
  play: async ({ args, canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    change(canvasElement, "replicas: 1", "replicas: 4");
    await userEvent.click(editor(canvasElement));
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect(await canvas.findByText("Accepted by the API server")).toBeVisible();
    await expect(canvas.getByRole("textbox", { name: "YAML of Deployment web, your version" })).toHaveFocus();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect(args.edit!.save).toHaveBeenLastCalledWith(expect.objectContaining({ spec: expect.objectContaining({ replicas: 4 }) }), false, false);
    await waitFor(() => expect(canvas.getByRole("button", { name: "Edit" })).toBeVisible());
  },
};

/** A changed field another manager owns shows among the checks, before Apply. */
export const ForeignField: Story = {
  args: { ...editArgs, edit: { ...edit(), foreignFields: fn(() => Promise.resolve([{ field: "spec.replicas", manager: "argocd-controller" }])) } },
  play: async ({ args, canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    change(canvasElement, "replicas: 1", "replicas: 2");
    await userEvent.click(canvas.getByRole("button", { name: /^Review changes/ }));
    const checks = canvas.getByRole("group", { name: "Checks" });
    await waitFor(() => expect(checks).toHaveTextContent("argocd-controller owns spec.replicas"));
    await expect(checks).toHaveTextContent("Scales from 1 to 2 pods");
    await expect(args.edit!.foreignFields).toHaveBeenCalledWith(expect.objectContaining({ spec: expect.objectContaining({ replicas: 2 }) }));
    await userEvent.click(canvas.getByRole("button", { name: "Back to edit" }));
    await expect(canvas.queryByRole("group", { name: "Checks" })).toBeNull();
  },
};

// A new object: the review compares it with nothing, the dry run checks it, and Create sends it.
export const Create: Story = {
  args: { ...editArgs, edit: edit() },
  render: ({ edit }) => (
    <YamlEdit
      creating
      text={'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ""\n  namespace: apps\n'}
      object={{ apiVersion: "apps/v1", kind: "Deployment", metadata: { name: "", namespace: "apps" } }}
      readAt={new Date()}
      label="New Deployment YAML"
      edit={edit!}
      onClose={fn()}
    />
  ),
  play: async ({ args, canvas, canvasElement }) => {
    change(canvasElement, '""', "web");
    await userEvent.click(canvas.getByRole("button", { name: /Review changes/ }));
    await expect(canvas.getByText("nothing yet")).toBeVisible();
    const create = canvas.getByRole("button", { name: /^Create/ });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    await expect(args.edit!.save).toHaveBeenLastCalledWith(expect.objectContaining({ metadata: { name: "web", namespace: "apps" } }), false, false);
  },
};
