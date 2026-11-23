import { expect, test } from "vitest";
import { packIco } from "./pack-ico.mjs";

function png(size, bytes) {
  const b = Buffer.alloc(24 + bytes);
  b.writeUInt32BE(size, 16);
  b.writeUInt32BE(size, 20);
  return b;
}

test("writes one directory entry per PNG, pointing at its bytes", () => {
  const [small, large] = [png(16, 10), png(256, 20)];
  const ico = packIco([small, large]);
  expect(ico.readUInt16LE(2)).toBe(1);
  expect(ico.readUInt16LE(4)).toBe(2);
  expect([ico[6], ico[22]]).toEqual([16, 0]);
  const offset = ico.readUInt32LE(6 + 16 + 12);
  expect(ico.readUInt32LE(6 + 16 + 8)).toBe(large.length);
  expect(ico.subarray(offset, offset + large.length)).toEqual(large);
  expect(ico.length).toBe(6 + 32 + small.length + large.length);
});
