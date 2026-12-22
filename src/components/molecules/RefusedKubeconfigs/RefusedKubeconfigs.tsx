import "./RefusedKubeconfigs.css";

/** An added kubeconfig file whose contexts Home does not list, and why. */
export type RefusedFile = { path: string; reason: string };

/** Why the contexts of some added kubeconfig files are missing from Home. */
export function RefusedKubeconfigs({ files }: { files: RefusedFile[] }) {
  if (files.length === 0) return null;
  return (
    <div className="refused-kc" role="alert">
      {files.map(({ path, reason }) => (
        <p key={path}>
          <strong>
            The contexts of <code>{path}</code> are not listed.
          </strong>{" "}
          {reason}
        </p>
      ))}
    </div>
  );
}
