import { useEffect, useState } from "react";
import { REGIONS, type Region } from "./keys";

// Controls taken out of the Tab order, like the sort headers of a list, are not where a region starts either.
const FOCUSABLE = ':is(button, input, select, textarea, a[href], [tabindex]):not([tabindex="-1"])';

const regionOf = (element: EventTarget | null) =>
  element instanceof Element ? (element.closest("[data-region]")?.getAttribute("data-region") as Region | null) ?? undefined : undefined;

const reachable = (element: HTMLElement) => !element.matches(":disabled") && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";

/**
 * F6 and Shift F6 move between the mounted regions, in the order of REGIONS; Esc returns to the list.
 * Entering a region focuses where the user left it, else its first control. Returns the region that holds the focus.
 */
export function useFocusRegions(): Region | undefined {
  const [focused, setFocused] = useState<Region>();

  useEffect(() => {
    const last = new Map<Region, HTMLElement>();

    const target = (region: Region) => {
      const root = document.querySelector(`[data-region="${region}"]`);
      if (!root) return undefined;
      const left = last.get(region);
      if (left && root.contains(left) && reachable(left)) return left;
      return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].find(reachable);
    };

    const onFocus = (event: FocusEvent) => {
      const region = regionOf(event.target);
      // The region itself takes the focus only until its content arrives.
      if (region && event.target instanceof HTMLElement && !event.target.matches("[data-region]")) last.set(region, event.target);
      setFocused(region);
    };

    const onKey = (event: KeyboardEvent) => {
      // A modal keeps the focus until it closes.
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || document.querySelector("dialog:modal")) return;
      const current = regionOf(document.activeElement);
      if (event.key === "F6") {
        const mounted = REGIONS.filter((region) => target(region));
        if (mounted.length === 0) return;
        event.preventDefault();
        const at = current ? mounted.indexOf(current) : -1;
        const next = at < 0 ? (event.shiftKey ? mounted.length - 1 : 0) : (at + (event.shiftKey ? -1 : 1) + mounted.length) % mounted.length;
        target(mounted[next])?.focus();
      } else if (event.key === "Escape" && current !== "list") {
        target("list")?.focus();
      }
    };

    document.addEventListener("focusin", onFocus);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("focusin", onFocus);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return focused;
}
