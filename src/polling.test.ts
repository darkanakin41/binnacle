import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { poll } from "./polling";

const page = Object.assign(new EventTarget(), { hidden: false });

function show(shown: boolean) {
  page.hidden = !shown;
  page.dispatchEvent(new Event("visibilitychange"));
}

/** Calls that end when told to. */
function calls() {
  const ends: ((failed?: boolean) => void)[] = [];
  const run = vi.fn((_first: boolean) => new Promise<void>((resolve, reject) => ends.push((failed) => (failed ? reject(new Error("refused")) : resolve()))));
  return { run, end: async (failed?: boolean) => (ends.shift()!(failed), await vi.advanceTimersByTimeAsync(0)) };
}

beforeEach(() => {
  page.hidden = false;
  vi.stubGlobal("document", page);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("the next call starts after the previous one ends, also when it fails", async () => {
  const { run, end } = calls();
  const stop = poll(run, 1000);
  expect(run.mock.calls).toEqual([[true]]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(run).toHaveBeenCalledTimes(1);

  await end(true);
  await vi.advanceTimersByTimeAsync(999);
  expect(run).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(run.mock.calls).toEqual([[true], [false]]);
  stop();
});

test("nothing runs while the window is hidden, and a call runs at once when it is shown", async () => {
  const { run, end } = calls();
  const stop = poll(run, 1000);
  await end();
  show(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(run).toHaveBeenCalledTimes(1);

  show(true);
  expect(run).toHaveBeenCalledTimes(2);
  stop();
});

test("a call still running when the window is hidden and shown again gets no second one beside it", async () => {
  const { run, end } = calls();
  const stop = poll(run, 1000);
  show(false);
  show(true);
  expect(run).toHaveBeenCalledTimes(1);

  show(false);
  await end();
  await vi.advanceTimersByTimeAsync(5000);
  expect(run).toHaveBeenCalledTimes(1);
  stop();
});

test("nothing runs once stopped", async () => {
  const { run, end } = calls();
  const stop = poll(run, 1000);
  stop();
  await end();
  show(false);
  show(true);
  await vi.advanceTimersByTimeAsync(5000);
  expect(run).toHaveBeenCalledTimes(1);
});
