import "./ClusterHeader.css";

type Props = {
  /** The cluster as Settings > Clusters names it. */
  name: string;
  /** From the snapshot Home keeps, such as k3s and v1.31.4; absent before the first connection answered. */
  distribution?: string;
  version?: string;
};

/** Which cluster the sidebar below belongs to, and its version. */
export function ClusterHeader({ name, distribution, version }: Props) {
  const shown = [distribution, version].filter(Boolean).join(" ");
  return (
    <div className="cluster-header" title={`${name} ${shown}`.trim()}>
      Cluster <b>{name}</b> {shown && <span className="faint">{shown}</span>}
    </div>
  );
}
