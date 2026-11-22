import { describe, expect, it } from "vitest";
import { changedKeys, decoded, editedValue, MASK, maskedSecret } from "./secrets";

describe("an edited Secret", () => {
  const live = { data: { user: MASK, password: MASK, old: MASK } };
  const edited = { data: { user: MASK, password: btoa("hunter3") }, stringData: { token: "abc" } };

  it("changes the keys it unmasks, sets in stringData or removes", () => {
    expect([...changedKeys(live, edited)].sort()).toEqual(["old", "password", "token"]);
    expect(changedKeys(live, live).size).toBe(0);
  });

  it("shows every value masked in the diff, and marks the changed keys", () => {
    const text = maskedSecret({ kind: "Secret", ...edited }, changedKeys(live, edited));
    expect(text).not.toContain("hunter3");
    expect(text).not.toContain("abc");
    expect(text).toContain(`user: "${MASK}"\n`);
    expect(text).toContain(`password: "${MASK}" # value changed`);
    expect(text).toContain(`token: "${MASK}" # value changed`);
  });

  it("reveals the edited value as text", () => {
    expect(editedValue(edited, "password")).toBe("hunter3");
    expect(editedValue(edited, "token")).toBe("abc");
    expect(editedValue(edited, "old")).toBeUndefined();
    expect(decoded("not base64!")).toBe("not base64!");
  });
});
