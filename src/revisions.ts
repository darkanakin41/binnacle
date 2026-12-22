import { mergePatch } from "./components/organisms/YamlView/patch";

/**
 * A revision of a Deployment, as `deployment_revisions` returns it: crates/binnacle-kube/src/revisions.rs. `created` is
 * its first rollout; a `reused` one was rolled back to since, at a time Kubernetes does not keep.
 */
export type Revision = { revision: number; created: string; reused: boolean; current: boolean; template: PodTemplate };

type Fields = Record<string, unknown>;
type Container = Fields & { name: string; image?: string; env?: { name: string; value?: string }[]; resources?: { requests?: Fields; limits?: Fields } };
export type PodTemplate = {
  metadata?: { labels?: Record<string, string>; annotations?: Record<string, string> };
  spec: Fields & { containers: Container[]; initContainers?: Container[] };
};

const RESTARTED = "kubectl.kubernetes.io/restartedAt";

const containersOf = ({ spec }: PodTemplate) => [...(spec.initContainers ?? []), ...spec.containers];
export const imagesOf = (template: PodTemplate) => containersOf(template).map(({ image = "" }) => image);

/** The tag of an image, or the start of its digest when it has none. */
export function tagOf(image: string): string {
  const [tagged, digest] = image.split("@");
  const tag = tagged.slice(tagged.lastIndexOf("/") + 1).split(":")[1];
  return tag ?? digest?.slice(0, 14) ?? "latest";
}

const same = (a: unknown, b: unknown) => Object.keys(mergePatch({ value: a ?? null }, { value: b ?? null }) as object).length === 0;
const changedKeys = (a: Fields = {}, b: Fields = {}) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => !same(a[key], b[key]));
const RESOURCES: Record<string, string> = { cpu: "CPU", memory: "Memory" };

/** What changed from one pod template to another, in a few words such as "Image" or "2 variables"; empty when they are the same. */
export function templateChanges(from: PodTemplate, to: PodTemplate): string[] {
  const changes = new Set<string>();
  let variables = 0;
  const [before, after] = [containersOf(from), containersOf(to)];
  const names = (containers: Container[]) => containers.map(({ name }) => name).sort();
  if (!same(names(before), names(after))) changes.add("Containers");
  for (const container of after) {
    const old = before.find(({ name }) => name === container.name);
    if (!old) continue;
    for (const key of changedKeys(old, container)) {
      if (key === "image") changes.add("Image");
      else if (key === "env") {
        const values = ({ env = [] }: Container) => Object.fromEntries(env.map((variable) => [variable.name, variable]));
        variables += changedKeys(values(old), values(container)).length;
      } else if (key === "resources") {
        for (const [part, label] of [["requests", "request"], ["limits", "limit"]] as const)
          for (const resource of changedKeys(old.resources?.[part], container.resources?.[part])) changes.add(`${RESOURCES[resource] ?? resource} ${label}`);
      } else changes.add("Container settings");
    }
  }
  if (variables > 0) changes.add(`${variables} variable${variables === 1 ? "" : "s"}`);
  for (const key of changedKeys(from.spec, to.spec)) if (key !== "containers" && key !== "initContainers") changes.add(key === "volumes" ? "Volumes" : "Pod settings");
  if (changedKeys(from.metadata?.labels, to.metadata?.labels).length > 0) changes.add("Labels");
  const annotations = changedKeys(from.metadata?.annotations, to.metadata?.annotations);
  if (annotations.some((key) => key !== RESTARTED)) changes.add("Annotations");
  if (changes.size === 0 && annotations.includes(RESTARTED)) changes.add("Restart only");
  return [...changes];
}
