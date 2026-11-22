import { expect, test } from "vitest";
import type { KubeObject } from "./components/organisms/ResourceDetail/summary";
import { bounds, formatCpu, formatMemory, quantity, total, type Metrics } from "./metrics";

test("a quantity reads its decimal and binary suffixes and its exponent", () => {
  expect(quantity("1520318n")).toBeCloseTo(0.001520318);
  expect(quantity("250m")).toBe(0.25);
  expect(quantity("2")).toBe(2);
  expect(quantity("41236Ki")).toBe(41236 * 1024);
  expect(quantity("1Gi")).toBe(2 ** 30);
  expect(quantity("1.5G")).toBe(1.5e9);
  expect(quantity("1e3")).toBe(1000);
  expect(quantity("12Xi")).toBeNaN();
});

test("CPU shows in millicores below a core, memory in the largest binary unit", () => {
  expect(formatCpu(0.312)).toBe("312m");
  expect(formatCpu(1.234)).toBe("1.23");
  expect(formatMemory(418 * 2 ** 20)).toBe("418Mi");
  expect(formatMemory(1.5 * 2 ** 30)).toBe("1.5Gi");
  expect(formatMemory(512)).toBe("512");
});

test("a pod uses the sum of its containers", () => {
  const metrics: Metrics = { source: "metricsApi", usage: null, containers: [{ name: "a", cpu: "100m", memory: "1Mi" }, { name: "b", cpu: "50m", memory: "1Mi" }] };
  const sum = total(metrics);
  expect(sum.cpu).toBeCloseTo(0.15);
  expect(sum.memory).toBe(2 ** 21);
});

const pod = (limits: ({ cpu?: string; memory?: string } | undefined)[]): KubeObject => ({
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: "web" },
  spec: { containers: limits.map((limit) => ({ resources: { limits: limit } })) } as KubeObject["spec"],
});

test("a pod has a limit only when every container sets one, and a node compares to its allocatable", () => {
  expect(bounds(pod([{ cpu: "500m", memory: "1Gi" }, { cpu: "500m" }]))).toEqual({ cpu: 1, memory: undefined });
  expect(bounds(pod([]))).toEqual({ cpu: undefined, memory: undefined });
  const node: KubeObject = { apiVersion: "v1", kind: "Node", metadata: { name: "n" }, status: { allocatable: { cpu: "8", memory: "32Gi" } } as KubeObject["status"] };
  expect(bounds(node)).toEqual({ cpu: 8, memory: 32 * 2 ** 30 });
});
