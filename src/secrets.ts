import { useEffect, useRef, useState } from "react";
import { Document, isMap, isScalar } from "yaml";
import type { Denial } from "./access";

/** What Rust shows in place of each value of a Secret, see binnacle_kube::secrets::MASK. */
export const MASK = "********";

declare global {
  interface Window {
    /** Shorter timeouts for the e2e tests, which do not wait 30 real seconds. */
    __BINNACLE_SECRET_TIMEOUTS__?: Partial<SecretTimeouts>;
  }
}

type SecretTimeouts = { revealMs: number; clipboardMs: number };

/** A revealed value hides after `revealMs`; the clipboard clears after `clipboardMs` if it still holds the copied value. */
export const secretTimeouts = (): SecretTimeouts => ({ revealMs: 24_000, clipboardMs: 30_000, ...window.__BINNACLE_SECRET_TIMEOUTS__ });

/** How a view reads the values of one Secret: each call is a `get`, made only on an explicit user action. */
export type SecretAccess = {
  reveal: (key: string) => Promise<string>;
  /** Rust copies the value and clears the clipboard later; the webview never holds it. */
  copy: (key: string) => Promise<void>;
  /** RBAC denies the user a get: Reveal and Copy show disabled, with why. Undefined while the review runs. */
  denied?: Denial | null;
};

/** The revealed values by key, each dropped `revealMs` after its reveal, and on unmount. */
export function useRevealed() {
  const [values, setValues] = useState<Record<string, string>>({});
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);
  const hide = (key: string) => {
    clearTimeout(timers.current.get(key));
    timers.current.delete(key);
    setValues(({ [key]: _, ...rest }) => rest);
  };
  const show = (key: string, value: string) => {
    clearTimeout(timers.current.get(key));
    timers.current.set(
      key,
      setTimeout(() => hide(key), secretTimeouts().revealMs),
    );
    setValues((before) => ({ ...before, [key]: value }));
  };
  return { values, show, hide };
}

/** The text of a base64 value of `data`, or the value itself when it is not base64 of UTF-8 text. */
export function decoded(value: string) {
  try {
    const bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return value;
  }
}

export type SecretObject = { data?: Record<string, string> | null; stringData?: Record<string, string> | null };

/**
 * The keys an edit of a Secret changes: a `data` value no longer masked, a `stringData` key, or a key it removes. Rust
 * puts the masked values back from the live Secret before it applies the edit.
 */
export function changedKeys(live: SecretObject, edited: SecretObject) {
  const changed = new Set(Object.keys(edited.stringData ?? {}));
  for (const [key, value] of Object.entries(edited.data ?? {})) if (value !== MASK) changed.add(key);
  for (const key of Object.keys(live.data ?? {})) if (!(key in (edited.data ?? {})) && !(key in (edited.stringData ?? {}))) changed.add(key);
  return changed;
}

/** The value of `key` an edit of a Secret sets, as text, or undefined when the edit removes it. */
export const editedValue = (edited: SecretObject, key: string) => edited.stringData?.[key] ?? (edited.data?.[key] !== undefined ? decoded(edited.data[key]) : undefined);

/**
 * The YAML of a Secret with every value of `data` and `stringData` masked, and the `changed` keys marked, so a diff
 * shows which keys change but no value.
 */
export function maskedSecret(object: unknown, changed: Set<string>) {
  const document = new Document(object);
  for (const field of ["data", "stringData"]) {
    const map = document.get(field, true);
    if (!isMap(map)) continue;
    for (const pair of map.items) {
      if (!isScalar(pair.value)) continue;
      pair.value.value = MASK;
      if (isScalar(pair.key) && changed.has(String(pair.key.value))) pair.value.comment = " value changed";
    }
  }
  return document.toString({ lineWidth: 0 });
}
