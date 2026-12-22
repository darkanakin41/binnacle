import { expect, test } from "vitest";
import { firing } from "./alerts";

const row = (labels: Record<string, string>, value = "1760000000") => ({ labels, value });

test("alerts come most severe first, then newest, with what they are about", () => {
  const { alerts } = firing({
    series: 5,
    rows: [
      row({ alertname: "Custom", node: "nuc-03", namespace: "monitoring", pod: "node-exporter-x" }),
      row({ alertname: "Old", severity: "warning", namespace: "shop", pod: "web-0" }, "1750000000"),
      row({ alertname: "New", severity: "warning", namespace: "shop", deployment: "web", pod: "kube-state-metrics-x" }),
      row({ alertname: "Down", severity: "critical", instance: "10.0.0.1:9100" }),
      row({ alertname: "Bare", severity: "info" }, "1750000000"),
    ],
  });
  expect(alerts.map(({ name, object }) => [name, object])).toEqual([
    ["Down", "10.0.0.1:9100"],
    ["New", "shop/web"],
    ["Old", "shop/web-0"],
    ["Custom", "nuc-03"],
    ["Bare", ""],
  ]);
  expect(alerts[0].since).toBe(1760000000);
});

test("an alert whose start the source does not hold has no age", () => {
  expect(firing({ series: 1, rows: [row({ alertname: "Down", severity: "critical" }, "1")] }).alerts[0].since).toBeNull();
});

test("the alerts that fire on a healthy cluster are named apart, once each", () => {
  const none = (alertname: string) => row({ alertname, severity: "none" });
  expect(firing({ series: 3, rows: [none("Watchdog"), none("InfoInhibitor"), none("InfoInhibitor")] })).toEqual({ alerts: [], quiet: ["InfoInhibitor", "Watchdog"] });
});
