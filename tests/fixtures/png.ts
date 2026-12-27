import { inflateSync } from "zlib";

// Small decoder for our 8-bit, non-interlaced native PNG test artifacts.
// This inspects exported pixels rather than treating a PNG header as proof.
export async function decodeTestPng(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (Array.from(bytes.slice(0, 8)).join(",") !== "137,80,78,71,13,10,26,10") throw new Error("Not a PNG");
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const channels = bytes[25] === 6 ? 4 : bytes[25] === 2 ? 3 : 0;
  if (!channels || bytes[24] !== 8 || bytes[28] !== 0 || width * height > 8_000_000) throw new Error("Unsupported test PNG format");
  const chunks: Uint8Array[] = [];
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    if (offset + length + 12 > bytes.length) throw new Error("Truncated PNG chunk");
    const type = String.fromCharCode(...bytes.slice(offset + 4, offset + 8));
    if (type === "IDAT") chunks.push(bytes.slice(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  const filtered = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  if (filtered.length !== (stride + 1) * height) throw new Error("Unexpected PNG pixel size");
  const data = new Uint8Array(width * height * 4);
  const previous = new Uint8Array(stride);
  const current = new Uint8Array(stride);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c);
    return da <= db && da <= dc ? a : db <= dc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    const filter = filtered[row]!;
    if (filter > 4) throw new Error("Unknown PNG row filter");
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? current[x - channels]! : 0;
      const b = previous[x]!;
      const c = x >= channels ? previous[x - channels]! : 0;
      const prediction = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a + b) / 2) : paeth(a, b, c);
      current[x] = (filtered[row + 1 + x]! + prediction) & 255;
    }
    for (let x = 0; x < width; x++) {
      const target = (y * width + x) * 4;
      data[target] = current[x * channels]!;
      data[target + 1] = current[x * channels + 1]!;
      data[target + 2] = current[x * channels + 2]!;
      data[target + 3] = channels === 4 ? current[x * channels + 3]! : 255;
    }
    previous.set(current);
    // Native tests bound each JS turn. Yield while decoding larger exports.
    if (y % 16 === 15) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return { width, height, data, pixel: (x: number, y: number) => Array.from(data.slice((y * width + x) * 4, (y * width + x) * 4 + 4)) };
}
