/** As `resource_detail` returns it: crates/binnacle-kube/src/argo.rs. */
export type GitSource = { repoUrl: string; path: string; revision: string };
/** A folder of a repository on the web page of its host. */
export type GitFolder = { host: "GitHub" | "GitLab"; url: string };

// The address git takes for ssh without a scheme, such as git@github.com:acme/ops.git.
const SCP = /^(?:[^@/\s]+@)?([^:/@\s]+):(?!\/\/)(.+)$/;
const SEGMENT = /^(?!\.\.?$)[\w.][\w.-]*$/;
// What git allows in no branch, tag or commit, so a range of versions, whose folder is best read on the default branch.
const NOT_A_REF = /[\s*^~<>=|,:?[\\]|\.\./;

/** The web host and the path of a repository address; undefined for one that does not map to https. */
function repository(address: string): { host: string; path: string } | undefined {
  const scp = SCP.exec(address);
  if (scp) return { host: scp[1].toLowerCase(), path: scp[2] };
  if (!URL.canParse(address)) return undefined;
  const { protocol, hostname, host, port, pathname } = new URL(address);
  if (protocol === "https:") return { host, path: pathname };
  // The port of an ssh server says nothing about the one of the web page.
  return protocol === "ssh:" && (!port || port === "22") ? { host: hostname.toLowerCase(), path: pathname } : undefined;
}

const encoded = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/**
 * The folder of `source` on GitHub or GitLab, always an https URL without the credentials of the repository address;
 * undefined for another host or an address it does not read. A self-hosted GitLab is known by a name such as
 * `gitlab.example.com`.
 */
export function gitFolder({ repoUrl, path, revision }: GitSource): GitFolder | undefined {
  const repo = repository(repoUrl.trim());
  if (!repo) return undefined;
  const host = repo.host === "github.com" ? "GitHub" : /^gitlab(\.[a-z0-9-]+)+(:\d+)?$/.test(repo.host) ? "GitLab" : undefined;
  const project = repo.path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "").split("/");
  if (!host || !project.every((segment) => SEGMENT.test(segment)) || (host === "GitHub" ? project.length !== 2 : project.length < 2)) return undefined;
  const folder = path.split("/").filter((segment) => segment && segment !== ".");
  if (folder.includes("..")) return undefined;
  const ref = !revision || NOT_A_REF.test(revision) ? "HEAD" : revision.replace(/^refs\/(heads|tags)\//, "");
  const tree = host === "GitHub" ? "tree" : "-/tree";
  return { host, url: `https://${[repo.host, ...project, tree, encoded(ref), ...folder.map(encodeURIComponent)].join("/")}` };
}
