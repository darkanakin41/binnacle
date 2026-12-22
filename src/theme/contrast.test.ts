import { expect, test } from "vitest";
import base from "./base.css?raw";
import css from "./tokens.css?raw";

type Tokens = Record<string, string>;

const SCHEMES = [
  "compass-dark",
  "compass-light",
  "nightwatch-dark",
  "chart-dark",
  "chart-light",
  "beacon-dark",
  "beacon-light",
];
const STATUSES = ["ok", "pend", "fail", "term", "unk"];

function schemes(source: string): Record<string, Tokens> {
  const out: Record<string, Tokens> = {};
  for (const [, selector, body] of source.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const name = selector.match(/data-scheme="([^"]+)"/)?.[1];
    if (!name) continue;
    out[name] = Object.fromEntries(
      [...body.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map(([, k, v]) => [k, v]),
    );
  }
  return out;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// How much of the accent tints a selected row or sidebar entry, over the background it is on.
const TINT = Number(base.match(/--soft-accent: color-mix\(in srgb, var\(--accent\) (\d+)%, transparent\)/)?.[1]) / 100;

/** The background `bg` of a scheme under the selection. */
function selected(t: Tokens, bg: string): string {
  const mixed = [1, 3, 5].map((i) => parseInt(t.accent.slice(i, i + 2), 16) * TINT + parseInt(t[bg].slice(i, i + 2), 16) * (1 - TINT));
  return `#${mixed.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;
}

// Port of report() in the prototypes' schemes.py: [foreground, background, minimum ratio].
function pairs(): [string, string, number][] {
  const p: [string, string, number][] = [];
  for (const bg of ["bg1", "bg2", "bg3"]) {
    p.push(["fg", bg, bg === "bg2" ? 7 : 4.5], ["fg2", bg, 4.5], ["fg3", bg, 4.5]);
  }
  for (const k of [...STATUSES, "accent"]) p.push([k, "bg2", 4.5], [k, "bg3", 4.5]);
  // The sidebar is on bg0, a list on bg1, the palette on bg2; each has a selected entry with a status and other text.
  for (const k of STATUSES) p.push([k, "bg0", 4.5]);
  for (const bg of ["bg0", "bg1", "bg2"]) for (const k of [...STATUSES, "fg2"]) p.push([k, `selected ${bg}`, 4.5]);
  p.push(["accent", "selected bg2", 4.5]);
  p.push(["accentfg", "accent", 4.5], ["prodfg", "prod", 4.5], ["prod", "bg0", 3], ["line2", "bg2", 3]);
  for (const k of ["loga", "logb", "logc", "logd", "loge"]) p.push(["bg0", k, 4.5]);
  for (const k of ["synkey", "synnum"]) p.push([k, "bg0", 4.5]);
  return p;
}

const parsed = schemes(css);

test("defines every scheme", () => {
  expect(Object.keys(parsed)).toEqual(SCHEMES);
});

test.each(SCHEMES)("%s passes WCAG AA on every token pair", (name) => {
  const scheme = parsed[name];
  const t: Tokens = { ...scheme, ...Object.fromEntries(["bg0", "bg1", "bg2"].map((bg) => [`selected ${bg}`, selected(scheme, bg)])) };
  const failures = pairs()
    .map(([fg, bg, min]) => ({ pair: `${fg}/${bg}`, ratio: ratio(t[fg], t[bg]), min }))
    .filter(({ ratio, min }) => !(ratio >= min))
    .map(({ pair, ratio, min }) => `${pair} ${ratio.toFixed(2)} < ${min}`);
  expect(failures).toEqual([]);
});
