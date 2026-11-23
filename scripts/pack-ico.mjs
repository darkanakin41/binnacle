// Packs PNG files into one .ico, so the small sizes can come from the simplified master: `tauri icon` renders every
// size of its .ico from a single source. Usage: node scripts/pack-ico.mjs out.ico 16.png 24.png ...
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function packIco(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach((png, i) => {
    // The IHDR chunk holds the width and height at bytes 16 and 20; an .ico stores 256 as 0.
    const entry = 6 + 16 * i;
    header.writeUInt8(png.readUInt32BE(16) % 256, entry);
    header.writeUInt8(png.readUInt32BE(20) % 256, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...pngs]);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [out, ...files] = process.argv.slice(2);
  writeFileSync(out, packIco(files.map((f) => readFileSync(f))));
}
