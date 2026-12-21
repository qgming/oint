const encoder = new TextEncoder();
const nonAscii = /[^\x00-\x7f]/;

/** UTF-8 byte length without allocating a buffer for ASCII text. */
export function utf8Bytes(value: string): number {
  return nonAscii.test(value) ? encoder.encode(value).length : value.length;
}
