/**
 * One stored thing: a few typed arrays in one buffer, with the key it belongs to and a checksum.
 *
 *   word 0  magic and format   1  checksum of every word after it
 *   2, 3    hash of the key    4  number of arrays (n)
 *   5 …     n pairs: array type, length       then the arrays, each padded to 4 bytes
 *
 * `unpackEntry` gives null for anything that is not exactly what `packEntry` wrote under that key: a cut,
 * changed, misfiled or older entry is made again, never drawn.
 */
export type Packed = Float32Array | Uint32Array | Uint8Array;

const MAGIC = 0x4f574331; // "OWC1"
const TYPES = [Float32Array, Uint32Array, Uint8Array] as const;
const HEAD = 5;

/** Two independent 32-bit hashes of a string. */
export function hashText(text: string): [number, number] {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul((b ^ c) + (b >>> 13), 0x5bd1e995);
  }
  return [a >>> 0, (b ^ (b >>> 15)) >>> 0];
}

export const hashHex = (text: string): string => hashText(text).map((h) => h.toString(16).padStart(8, "0")).join("");

/** Each step can be undone, so a change to any one word always changes the result. */
function checksum(words: Uint32Array): number {
  let h = 0x811c9dc5;
  for (let i = 2; i < words.length; i++) {
    h = Math.imul(h ^ words[i]!, 0x01000193);
    h ^= h >>> 15;
  }
  return h >>> 0;
}

const pad = (bytes: number) => (bytes + 3) & ~3;

export function packEntry(key: string, arrays: readonly Packed[]): ArrayBuffer {
  let bytes = (HEAD + arrays.length * 2) * 4;
  for (const a of arrays) bytes += pad(a.byteLength);
  const out = new ArrayBuffer(bytes), words = new Uint32Array(out), all = new Uint8Array(out);
  const [a, b] = hashText(key);
  words.set([MAGIC, 0, a, b, arrays.length]);
  let at = (HEAD + arrays.length * 2) * 4;
  arrays.forEach((x, i) => {
    words[HEAD + i * 2] = TYPES.findIndex((T) => x instanceof T);
    words[HEAD + i * 2 + 1] = x.length;
    all.set(new Uint8Array(x.buffer, x.byteOffset, x.byteLength), at);
    at += pad(x.byteLength);
  });
  words[1] = checksum(words);
  return out;
}

/** The arrays, as views into `data` (no copy), or null. */
export function unpackEntry(key: string, data: ArrayBuffer): Packed[] | null {
  if (data.byteLength % 4 || data.byteLength < HEAD * 4) return null;
  const words = new Uint32Array(data);
  const [a, b] = hashText(key), n = words[4]!;
  if (words[0] !== MAGIC || words[2] !== a || words[3] !== b || n > 16 || words.length < HEAD + n * 2 || words[1] !== checksum(words)) return null;
  const out: Packed[] = [];
  let at = (HEAD + n * 2) * 4;
  for (let i = 0; i < n; i++) {
    const T = TYPES[words[HEAD + i * 2]!], length = words[HEAD + i * 2 + 1]!;
    if (!T || at + length * T.BYTES_PER_ELEMENT > data.byteLength) return null;
    out.push(new T(data, at, length));
    at += pad(length * T.BYTES_PER_ELEMENT);
  }
  return at === data.byteLength ? out : null;
}
