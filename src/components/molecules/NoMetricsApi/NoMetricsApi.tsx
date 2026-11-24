import { Button } from "../../atoms/Button/Button";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import "./NoMetricsApi.css";

type Props = {
  /** The cluster as Settings > Clusters names it. */
  cluster: string;
  onSetUp: () => void;
  onHide: () => void;
};

/** Above a pod or node list on a cluster without the metrics API: why its CPU and memory columns stay empty. */
export function NoMetricsApi({ cluster, onSetUp, onHide }: Props) {
  return (
    <section className="nometrics" aria-label="No metrics API">
      <StatusIcon status="unk" />
      <p>
        <b>No metrics API on {cluster}.</b> CPU and memory columns stay empty until metrics-server or a PromQL source is set up.
      </p>
      <Button size="sm" onClick={onSetUp}>
        Set up metrics
      </Button>
      <Button size="sm" variant="ghost" onClick={onHide}>
        Hide columns
      </Button>
    </section>
  );
}
