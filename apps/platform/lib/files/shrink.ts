import { MAX_FILE_BYTES, carriesCameraData, sniff, withoutCameraData } from "./sniff";

/**
 * The shrinker, in the browser (the building plan, revision 2, section 3):
 * "The browser shrinks the photo: longest edge 2048, JPEG. This also removes
 * the place where it was taken" (and whatever EXIF part the canvas itself
 * may write is taken out of the bytes afterwards), and works out the fingerprint of the
 * ORIGINAL, by which a photo sent twice is known as
 * the same one whatever the shrinking made of it.
 *
 * No Node and no server code in here: it runs on the page. The drawing is
 * handed in (`decode`), so the rules can be tested without a browser;
 * `browserPicture` is the real one.
 */
export const LONGEST_EDGE = 2048;

export function targetSize(width: number, height: number, longest = LONGEST_EDGE) {
  const scale = Math.min(1, longest / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * SHA-256 of the bytes as they were chosen, hex. Worked out here in plain
 * arithmetic: the browser's own digest lives in an API that this repo keeps
 * for the signer alone (lint rule mango/signer-only). It names a photo; it
 * guards nothing. The server works out its own checksum of what it receives.
 */
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export async function fingerprintOf(bytes: Uint8Array): Promise<string> {
  const length = bytes.length;
  const padded = new Uint8Array((((length + 8) >> 6) + 1) << 6);
  padded.set(bytes);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(length / 0x20000000));
  view.setUint32(padded.length - 4, (length << 3) >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rot = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let at = 0; at < padded.length; at += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(at + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i += 1) {
      const t1 = (hh + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
    // Let the page breathe on a large photo.
    if ((at & 0xfffff) === 0xfffc0) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
}

/** A decoded picture that can be drawn at a size and given back as JPEG. */
export type Picture = {
  width: number;
  height: number;
  encode: (width: number, height: number, quality: number) => Promise<Uint8Array>;
};

export type Shrunk =
  | { ok: true; bytes: Uint8Array; fingerprint: string }
  /** cant_redraw: this browser can't read or redraw the photo. It is never sent as it is. */
  | { ok: false; reason: "not_a_photo" | "too_big" | "cant_redraw" };

/** Tried in this order until the result fits: [longest edge, JPEG quality]. */
const STEPS: [number, number][] = [
  [2048, 0.85],
  [2048, 0.7],
  [2048, 0.55],
  [1536, 0.7],
  [1280, 0.6],
];

export async function shrinkPhoto(original: Uint8Array, decode: (bytes: Uint8Array) => Promise<Picture>): Promise<Shrunk> {
  const mime = sniff(original);
  if (!mime) return { ok: false, reason: "not_a_photo" };
  const fingerprint = await fingerprintOf(original);
  // A PDF is never drawn.
  if (mime === "application/pdf")
    return original.length <= MAX_FILE_BYTES ? { ok: true, bytes: original, fingerprint } : { ok: false, reason: "too_big" };
  const drawn = await redraw(original, decode, STEPS, MAX_FILE_BYTES);
  return drawn.ok ? { ...drawn, fingerprint } : drawn;
}

/**
 * A picture drawn again as a JPEG of our own, at the first of `steps` that
 * weighs no more than `most`. The customers' documents and the models'
 * photos (product-photo.ts) are both made by this and nothing else.
 */
export async function redraw(
  original: Uint8Array,
  decode: (bytes: Uint8Array) => Promise<Picture>,
  steps: readonly (readonly [longest: number, quality: number])[],
  most: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; reason: "too_big" | "cant_redraw" }> {
  // EVERY picture is redrawn, a small JPEG too: what is sent is the canvas's
  // own JPEG, never the file as it was chosen, so the place where it was
  // taken (EXIF) and everything else a camera writes into a photo never
  // reaches our server or the shop's Drive. A photo this browser can't
  // redraw is refused in words.
  let picture: Picture;
  try {
    picture = await decode(original);
  } catch {
    return { ok: false, reason: "cant_redraw" };
  }
  if (!(picture.width > 0) || !(picture.height > 0)) return { ok: false, reason: "cant_redraw" };

  for (const [longest, quality] of steps) {
    const { width, height } = targetSize(picture.width, picture.height, longest);
    let bytes: Uint8Array;
    try {
      bytes = await picture.encode(width, height, quality);
    } catch {
      return { ok: false, reason: "cant_redraw" };
    }
    // The canvas must have made a JPEG of its own: not nothing, not another
    // kind of file, and not the photo it was given.
    if (sniff(bytes) !== "image/jpeg" || sameBytes(bytes, original)) return { ok: false, reason: "cant_redraw" };
    // A canvas should write nothing a camera writes, and Safari on an
    // iPhone may put an EXIF part into its JPEG. Every such part is taken
    // out here, before the bytes are sent; the server goes on refusing a
    // picture that still has one. The canvas drew the photo upright (the
    // browser applies a photo's turn when it reads it), so a part of the
    // canvas's own that says "turned" is not understood: such a photo is
    // refused in words rather than stored on its side.
    const clean = withoutCameraData(bytes, "image/jpeg");
    if (!clean || (clean.turn !== null && clean.turn !== 1) || carriesCameraData(clean.bytes, "image/jpeg"))
      return { ok: false, reason: "cant_redraw" };
    bytes = clean.bytes;
    if (bytes.length <= most) return { ok: true, bytes };
  }
  return { ok: false, reason: "too_big" };
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a === b || (a.length === b.length && a.every((byte, i) => byte === b[i]));

/** The browser's own decoder and canvas. A photo's turn (EXIF) is applied by the browser. */
export async function browserPicture(bytes: Uint8Array): Promise<Picture> {
  const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]), { imageOrientation: "from-image" });
  return {
    width: bitmap.width,
    height: bitmap.height,
    encode: async (width, height, quality) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no canvas");
      // White behind a see-through PNG: JPEG has no transparency.
      context.fillStyle = "#fff";
      context.fillRect(0, 0, width, height);
      context.drawImage(bitmap, 0, 0, width, height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (!blob) throw new Error("no picture");
      return new Uint8Array(await blob.arrayBuffer());
    },
  };
}
