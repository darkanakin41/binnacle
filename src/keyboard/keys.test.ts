import { describe, expect, it } from "vitest";
import { shortcutOf } from "./keys";

// The unit tests run without a DOM; a stand-in class is enough for `instanceof`.
const scope = globalThis as { HTMLElement?: unknown };
scope.HTMLElement ??= class {};
const element = (tagName: string, isContentEditable = false) =>
  Object.assign(Object.create((scope.HTMLElement as { prototype: object }).prototype), { tagName, isContentEditable }) as EventTarget;

const press = (key: string, modifiers: { ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean; shiftKey?: boolean; target?: EventTarget } = {}) => ({
  key,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  target: element("TR"),
  ...modifiers,
});

describe("shortcutOf", () => {
  it("names a single key and a Ctrl key as aria-keyshortcuts does", () => {
    expect(shortcutOf(press("l"))).toBe("l");
    expect(shortcutOf(press("d", { ctrlKey: true }))).toBe("Control+D");
  });

  it("leaves out other modifiers and named keys", () => {
    expect(shortcutOf(press("L", { shiftKey: true }))).toBeUndefined();
    expect(shortcutOf(press("l", { altKey: true }))).toBeUndefined();
    expect(shortcutOf(press("l", { metaKey: true }))).toBeUndefined();
    expect(shortcutOf(press("Escape"))).toBeUndefined();
  });

  it("ignores keys typed in an input, a text area, the YAML editor or the terminal", () => {
    expect(shortcutOf(press("l", { target: element("INPUT") }))).toBeUndefined();
    expect(shortcutOf(press("s", { target: element("TEXTAREA") }))).toBeUndefined();
    expect(shortcutOf(press("e", { target: element("DIV", true) }))).toBeUndefined();
    expect(shortcutOf(press("d", { ctrlKey: true, target: element("INPUT") }))).toBeUndefined();
  });
});
