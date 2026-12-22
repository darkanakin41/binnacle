import { expect, test } from "vitest";
import { formatJson, looksLikeJson } from "./json";

test("puts each field on its own line and keeps the values as they are written", () => {
  const line = '{"msg":"a, \\"b\\": {c}","trace":12345678901234567890,"ok":true,"tags":["x",{}],"none":[],"n":1.0}';
  expect(formatJson(line)).toBe(
    ["{", '  "msg": "a, \\"b\\": {c}",', '  "trace": 12345678901234567890,', '  "ok": true,', '  "tags": [', '    "x",', "    {}", "  ],", '  "none": [],', '  "n": 1.0', "}"].join("\n"),
  );
  expect(JSON.parse(formatJson(line)!)).toEqual(JSON.parse(line));
});

test("tells what is not JSON", () => {
  expect(formatJson("{not json}")).toBeUndefined();
  expect(looksLikeJson('{"a":1}')).toBe(true);
  // The end of a long line is cut.
  expect(looksLikeJson('{"a":1')).toBe(false);
  expect(looksLikeJson('INFO {"a":1}')).toBe(false);
});
