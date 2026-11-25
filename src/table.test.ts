import { expect, test } from "vitest";
import { badgeOf } from "./table";

const counts = (statuses: Record<string, number>, problems: number) => ({ statuses, problems, managers: {}, values: {} });

test("a list's badge counts its problems in the colour of the worst, or else its rows at their limit", () => {
  expect(badgeOf(counts({ ok: 4, fail: 1, unk: 1, pend: 2 }, 3))).toEqual({ status: "fail", count: 3 });
  // One of the two Pending rows is stuck, so it is a problem and outranks the Unknown one.
  expect(badgeOf(counts({ unk: 1, pend: 2 }, 2))).toEqual({ status: "pend", count: 2 });
  expect(badgeOf(counts({ unk: 1, pend: 2 }, 1))).toEqual({ status: "unk", count: 1 });
  expect(badgeOf(counts({ ok: 3, limit: 2 }, 0))).toEqual({ status: "limit", count: 2 });
  expect(badgeOf(counts({ ok: 3, pend: 1 }, 0))).toBeUndefined();
});
