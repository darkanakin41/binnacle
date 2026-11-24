import { expect, test } from "vitest";
import { age, listColumns, relative } from "./columns";

test("renders the age in the largest unit, as kubectl does", () => {
  const now = Date.parse("2026-11-21T12:00:00Z");
  expect(age("2026-11-21T11:59:15Z", now)).toBe("45s");
  expect(age("2026-11-21T09:30:00Z", now)).toBe("2h");
  expect(age("2026-11-09T12:00:00Z", now)).toBe("12d");
  expect(age("2024-11-01T12:00:00Z", now)).toBe("2y");
  expect(age("", now)).toBe("");
});

test("shows the kubectl columns and a pod's Node, Status first, the namespace of namespaced kinds and what manages each row", () => {
  const columns = [
    { name: "Name", type: "string", format: "name", priority: 0 },
    { name: "Restarts", type: "integer", format: "", priority: 0 },
    { name: "IP", type: "string", format: "", priority: 1 },
    { name: "Node", type: "string", format: "", priority: 1 },
  ];
  expect(listColumns(columns, true).map(({ key, numeric }) => [key, !!numeric])).toEqual([
    ["Name", false],
    ["Namespace", false],
    ["Restarts", true],
    ["Node", false],
    ["Managed by", false],
  ]);
  const status = { name: "Status", type: "string", format: "", priority: 0 };
  expect(listColumns([...columns, status, { name: "Age", type: "date", format: "", priority: 0 }], false).map(({ key }) => key)).toEqual([
    "Status",
    "Name",
    "Restarts",
    "Node",
    "Managed by",
    "Age",
  ]);
});

test("renders a time as a distance from now, ahead or past", () => {
  const now = Date.parse("2026-11-21T12:00:00Z");
  expect(relative("2027-01-27T12:00:00Z", now)).toBe("in 67d");
  expect(relative("2026-11-19T12:00:00Z", now)).toBe("2d ago");
});

test("puts the CPU and Memory columns of pods and nodes before Managed by", () => {
  const columns = [
    { name: "Name", type: "string", format: "name", priority: 0 },
    { name: "Age", type: "date", format: "", priority: 0 },
  ];
  expect(listColumns(columns, false, true).map(({ key }) => key)).toEqual(["Name", "CPU", "Memory", "Managed by", "Age"]);
  expect(listColumns(columns.slice(0, 1), false, true).map(({ key }) => key)).toEqual(["Name", "CPU", "Memory", "Managed by"]);
});
