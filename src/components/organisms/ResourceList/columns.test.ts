import { expect, test } from "vitest";
import { age, listColumns, statusOf } from "./columns";

test("renders the age in the largest unit, as kubectl does", () => {
  const now = Date.parse("2026-11-21T12:00:00Z");
  expect(age("2026-11-21T11:59:15Z", now)).toBe("45s");
  expect(age("2026-11-21T09:30:00Z", now)).toBe("2h");
  expect(age("2026-11-09T12:00:00Z", now)).toBe("12d");
  expect(age("2024-11-01T12:00:00Z", now)).toBe("2y");
  expect(age("", now)).toBe("");
});

test("tells problems from healthy statuses", () => {
  expect(["Running", "Completed", "Pending", "Init:0/2", "Terminating", "Unknown", "CrashLoopBackOff"].map(statusOf)).toEqual([
    "ok",
    "ok",
    "pend",
    "pend",
    "term",
    "unk",
    "fail",
  ]);
});

test("shows the kubectl columns and the namespace of namespaced kinds", () => {
  const columns = [
    { name: "Name", type: "string", format: "name", priority: 0 },
    { name: "Restarts", type: "integer", format: "", priority: 0 },
    { name: "Node", type: "string", format: "", priority: 1 },
  ];
  expect(listColumns(columns, true).map(({ key, numeric }) => [key, !!numeric])).toEqual([
    ["Name", false],
    ["Namespace", false],
    ["Restarts", true],
  ]);
  expect(listColumns(columns, false).map(({ key }) => key)).toEqual(["Name", "Restarts"]);
});
