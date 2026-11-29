/** A ZIP of stored (uncompressed) files: evidence is mostly images, so compression adds little. */
import * as NodeZlib from "node:zlib";

const header = (size: number, write: (view: DataView) => void) => {
  const bytes = new Uint8Array(size);
  write(new DataView(bytes.buffer));
  return bytes;
};
// Bit 11 marks names as UTF-8; 0x21 is 1 January 1980, the format's first date.
const UTF8_NAMES = 0x0800;
const FIRST_DATE = 0x21;

export function zipStore(
  files: ReadonlyArray<{ readonly name: string; readonly bytes: Uint8Array }>,
): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Array<Uint8Array> = [];
  const directory: Array<Uint8Array> = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const checksum = NodeZlib.crc32(file.bytes);
    const size = file.bytes.byteLength;
    const local = header(30, (view) => {
      view.setUint32(0, 0x04034b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, UTF8_NAMES, true);
      view.setUint16(12, FIRST_DATE, true);
      view.setUint32(14, checksum, true);
      view.setUint32(18, size, true);
      view.setUint32(22, size, true);
      view.setUint16(26, name.byteLength, true);
    });
    const central = header(46, (view) => {
      view.setUint32(0, 0x02014b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, 20, true);
      view.setUint16(8, UTF8_NAMES, true);
      view.setUint16(14, FIRST_DATE, true);
      view.setUint32(16, checksum, true);
      view.setUint32(20, size, true);
      view.setUint32(24, size, true);
      view.setUint16(28, name.byteLength, true);
      view.setUint32(42, offset, true);
    });
    parts.push(local, name, file.bytes);
    directory.push(central, name);
    offset += local.byteLength + name.byteLength + size;
  }
  const directorySize = directory.reduce((total, part) => total + part.byteLength, 0);
  const end = header(22, (view) => {
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, files.length, true);
    view.setUint16(10, files.length, true);
    view.setUint32(12, directorySize, true);
    view.setUint32(16, offset, true);
  });
  const all = [...parts, ...directory, end];
  const output = new Uint8Array(all.reduce((total, part) => total + part.byteLength, 0));
  let position = 0;
  for (const part of all) {
    output.set(part, position);
    position += part.byteLength;
  }
  return output;
}
