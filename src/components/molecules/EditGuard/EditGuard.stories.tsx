import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import type { KubeObject } from "../../organisms/ResourceDetail/summary";
import { editGuard, type ArgoApplication, type Owner } from "../../../provenance";
import { EditGuard } from "./EditGuard";

// Each guard comes from editGuard, as the YAML edit and the scale dialog show it. A low-confidence guess shows none.
const secret: KubeObject = {
  apiVersion: "v1",
  kind: "Secret",
  metadata: {
    name: "authentik-db",
    namespace: "apps",
    ownerReferences: [{ apiVersion: "external-secrets.io/v1", kind: "ExternalSecret", name: "authentik-db", controller: true }],
    labels: { "helm.toolkit.fluxcd.io/name": "authentik", "helm.toolkit.fluxcd.io/namespace": "flux-system" },
  },
};
const deployment: KubeObject = { apiVersion: "apps/v1", kind: "Deployment", metadata: { name: "open-webui", namespace: "apps" } };
const owner = (kind: string, name: string, confidence: Owner["confidence"] = "med"): Owner => ({ kind, name, confidence, source: "story" });
const guard = (object: KubeObject, managedBy: Owner | null, deployedBy: Owner | null, argo: ArgoApplication | null = null) =>
  editGuard(object, { managedBy, deployedBy, lastWrittenBy: null }, argo)!;
const GIT = { repoUrl: "git@github.com:acme/homelab.git", path: "apps/open-webui", revision: "main" };
const argo = (automated: boolean, selfHeal: boolean, source: ArgoApplication["source"] = null) =>
  guard(deployment, null, owner("Argo CD", "open-webui"), { namespace: "argocd", name: "open-webui", automated, selfHeal, source });

const meta = {
  title: "Molecules/EditGuard",
  component: EditGuard,
  args: { onOpen: fn(), guard: guard(secret, owner("ExternalSecret", "authentik-db", "high"), null) },
  decorators: [(Story) => <div style={{ width: 560 }}>{Story()}</div>],
} satisfies Meta<typeof EditGuard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Controller: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("note")).toHaveTextContent("This Secret is managed by ExternalSecret authentik-db");
    await userEvent.click(canvas.getByRole("button", { name: "Edit the ExternalSecret instead" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "external-secrets.io", kind: "ExternalSecret", namespace: "apps", name: "authentik-db" });
  },
};

export const ControllerFromALabel: Story = {
  args: { guard: guard({ ...secret, metadata: { name: "forgejo-tls" } }, owner("Certificate", "forgejo-tls"), null) },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};

export const ArgoSelfHeal: Story = {
  args: { guard: argo(true, true) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("note")).toHaveTextContent("Self-heal is on, so Argo CD reverts this change at once.");
    await expect(canvas.getByRole("button", { name: "Open the Application instead" })).toBeVisible();
  },
};

/** The folder of the Application, on the web page of its Git host. */
export const ArgoGitFolder: Story = {
  args: { guard: argo(true, true, GIT), onCopyPatch: fn(() => Promise.resolve()) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: "Open the folder on GitHub" })).toHaveAttribute("href", "https://github.com/acme/homelab/tree/main/apps/open-webui");
  },
};

/** A host the app does not know has no link. */
export const ArgoOtherGitHost: Story = {
  args: { guard: argo(true, true, { ...GIT, repoUrl: "https://git.example.com/acme/homelab.git" }) },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("link")).toBeNull();
    await expect(canvas.getByRole("button", { name: "Open the Application instead" })).toBeVisible();
  },
};

export const ArgoAutoSync: Story = { args: { guard: argo(true, false) } };

export const ArgoManualSync: Story = { args: { guard: argo(false, false) } };

export const ArgoUnreadable: Story = {
  args: { guard: guard(deployment, null, owner("Argo CD", "open-webui")) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("note")).toHaveTextContent("Argo CD may revert this change");
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};

export const FluxHelmRelease: Story = { args: { guard: guard(secret, null, owner("Flux HelmRelease", "authentik")) } };

export const Helm: Story = { args: { guard: guard(deployment, null, owner("Helm", "open-webui")) } };

export const CopyPatch: Story = {
  args: { guard: argo(true, true), onCopyPatch: fn(() => Promise.resolve()) },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Copy the patch" }));
    await expect(args.onCopyPatch).toHaveBeenCalled();
    await expect(await canvas.findByRole("status")).toHaveTextContent("Copied the patch");
  },
};

export const CopyPatchFailed: Story = {
  args: { guard: argo(true, true), onCopyPatch: fn(() => Promise.reject(new Error("denied"))) },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Copy the patch" }));
    await expect(await canvas.findByRole("status")).toHaveTextContent("Copy failed");
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };
