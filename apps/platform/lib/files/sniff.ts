/**
 * What a file is, read from its first bytes and never from its name or from
 * what the browser said: JPEG, PNG, WebP or PDF, or null. "HTML named .jpg
 * is refused." The type we found is the only one we ever send a file back
 * with.
 */
export const FILE_MIMES = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;
export type FileMime = (typeof FILE_MIMES)[number];

/** The most one file may weigh: Netlify passes about 4.5 MB of a picture. */
export const MAX_FILE_BYTES = 4 * 1024 * 1024;

const starts = (bytes: Uint8Array, at: number, ...want: number[]) =>
  bytes.length >= at + want.length && want.every((byte, i) => bytes[at + i] === byte);

export function sniff(bytes: Uint8Array): FileMime | null {
  if (starts(bytes, 0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(bytes, 0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  // RIFF....WEBP
  if (starts(bytes, 0, 0x52, 0x49, 0x46, 0x46) && starts(bytes, 8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  // %PDF-
  if (starts(bytes, 0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return "application/pdf";
  return null;
}

const EXTENSIONS: Record<FileMime, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};
export const extensionOf = (mime: FileMime) => EXTENSIONS[mime];

/**
 * Does a picture still carry what a camera writes into it: EXIF (with the
 * place where it was taken) or XMP? Our page redraws every photo, and a
 * canvas writes none of it; so a picture that has some did not come from
 * our page, and the server refuses it (upload.ts) rather than pass a place
 * on to the shop's Drive. A picture whose parts can't be followed is
 * treated as carrying some. A PDF is no picture: false.
 */
export function carriesCameraData(bytes: Uint8Array, mime: FileMime): boolean {
  if (mime === "application/pdf") return false;
  const ascii = (at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));

  if (mime === "image/jpeg") {
    // Segments up to the picture's data: FF, a marker, two bytes of length.
    let at = 2;
    for (;;) {
      if (at + 4 > bytes.length || bytes[at] !== 0xff) return true;
      const marker = bytes[at + 1];
      if (marker === 0xe1) return true; // APP1: EXIF or XMP
      const length = (bytes[at + 2] << 8) | bytes[at + 3];
      if (length < 2) return true;
      if (marker === 0xda) break; // the picture's data begins
      at += 2 + length;
    }
    // In the picture's data FF is only ever followed by 00 or a restart
    // mark, so FF E1 from here on is a segment of its own.
    for (let i = at; i + 1 < bytes.length; i += 1) if (bytes[i] === 0xff && bytes[i + 1] === 0xe1) return true;
    return false;
  }

  if (mime === "image/png") {
    // Chunks: four bytes of length, four of type, the data, four of checksum.
    let at = 8;
    for (;;) {
      if (at + 12 > bytes.length) return true;
      const length = ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
      const type = ascii(at + 4, 4);
      if (type === "eXIf" || type === "iTXt" || type === "tEXt" || type === "zTXt") return true;
      if (type === "IEND") return false;
      at += 12 + length;
    }
  }

  // WebP: RIFF, four bytes of length, WEBP, then chunks (type, length, data, padded to even).
  let at = 12;
  let picture = false;
  while (at < bytes.length) {
    if (at + 8 > bytes.length) return true;
    const type = ascii(at, 4);
    const length = (bytes[at + 4] | (bytes[at + 5] << 8) | (bytes[at + 6] << 16) | (bytes[at + 7] << 24)) >>> 0;
    if (type === "EXIF" || type === "XMP ") return true;
    if (type === "VP8 " || type === "VP8L" || type === "ANMF") picture = true;
    at += 8 + length + (length % 2);
  }
  return !picture || at !== bytes.length;
}

/**
 * How an EXIF part says the picture is turned (the TIFF tag 0x0112 of its
 * first directory): 1 is upright, 2 to 8 are the seven other ways. Null: the
 * part says nothing about it, or can't be followed.
 */
function exifTurn(part: Uint8Array): number | null {
  // "Exif", two zero bytes, then a TIFF header.
  if (part.length < 14 || String.fromCharCode(...part.subarray(0, 4)) !== "Exif") return null;
  const t = part.subarray(6);
  const little = t[0] === 0x49 && t[1] === 0x49;
  if (!little && !(t[0] === 0x4d && t[1] === 0x4d)) return null;
  const u16 = (at: number) => (little ? t[at] | (t[at + 1] << 8) : (t[at] << 8) | t[at + 1]);
  const u32 = (at: number) => (little ? u16(at) | (u16(at + 2) << 16) : (u16(at) << 16) | u16(at + 2)) >>> 0;
  if (u16(2) !== 42) return null;
  const directory = u32(4);
  if (directory + 2 > t.length) return null;
  const entries = u16(directory);
  for (let i = 0; i < entries; i += 1) {
    const at = directory + 2 + i * 12;
    if (at + 12 > t.length) return null;
    if (u16(at) === 0x0112) return u16(at + 8);
  }
  return null;
}

/**
 * A picture without what a camera writes into it (see carriesCameraData):
 * in a JPEG every APP1 part before the picture's data, in a PNG the eXIf
 * and text chunks, in a WebP the EXIF and XMP chunks. Everything else stays
 * byte for byte. `turn`: how the first EXIF part taken out said the picture
 * is turned (1 upright, 2 to 8 not), or null if none said.
 *
 * The shrinker uses it on what the browser's canvas made (shrink.ts): a
 * canvas should write none of this, and Safari on an iPhone may. Null: the
 * picture's parts can't be followed, so nothing can be said about it.
 */
export function withoutCameraData(bytes: Uint8Array, mime: FileMime): { bytes: Uint8Array; turn: number | null } | null {
  if (mime === "application/pdf") return { bytes, turn: null };
  const ascii = (at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));
  const kept: Uint8Array[] = [];
  let turn: number | null = null;
  const joined = () => {
    const out = new Uint8Array(kept.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of kept) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  };

  if (mime === "image/jpeg") {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    kept.push(bytes.subarray(0, 2));
    let at = 2;
    for (;;) {
      if (at + 4 > bytes.length || bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1];
      const length = (bytes[at + 2] << 8) | bytes[at + 3];
      if (length < 2) return null;
      if (marker === 0xda) break;
      if (at + 2 + length > bytes.length) return null;
      if (marker === 0xe1) {
        if (turn === null) turn = exifTurn(bytes.subarray(at + 4, at + 2 + length));
      } else kept.push(bytes.subarray(at, at + 2 + length));
      at += 2 + length;
    }
    kept.push(bytes.subarray(at));
    return { bytes: joined(), turn };
  }

  if (mime === "image/png") {
    kept.push(bytes.subarray(0, 8));
    let at = 8;
    for (;;) {
      if (at + 12 > bytes.length) return null;
      const length = ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
      const type = ascii(at + 4, 4);
      if (at + 12 + length > bytes.length) return null;
      if (!(type === "eXIf" || type === "iTXt" || type === "tEXt" || type === "zTXt")) kept.push(bytes.subarray(at, at + 12 + length));
      at += 12 + length;
      if (type === "IEND") return { bytes: joined(), turn };
    }
  }

  // WebP: RIFF, the length of all that follows, WEBP, then chunks.
  if (bytes.length < 12) return null;
  kept.push(bytes.slice(0, 12));
  let at = 12;
  while (at < bytes.length) {
    if (at + 8 > bytes.length) return null;
    const type = ascii(at, 4);
    const length = (bytes[at + 4] | (bytes[at + 5] << 8) | (bytes[at + 6] << 16) | (bytes[at + 7] << 24)) >>> 0;
    const end = at + 8 + length + (length % 2);
    if (end > bytes.length) return null;
    if (type === "VP8X" && length >= 1) {
      // Its first byte says which chunks follow: EXIF (8) and XMP (4) no more.
      const header = bytes.slice(at, end);
      header[8] &= ~0x0c;
      kept.push(header);
    } else if (!(type === "EXIF" || type === "XMP ")) kept.push(bytes.subarray(at, end));
    at = end;
  }
  const out = joined();
  const size = out.length - 8;
  out[4] = size & 0xff;
  out[5] = (size >> 8) & 0xff;
  out[6] = (size >> 16) & 0xff;
  out[7] = (size >>> 24) & 0xff;
  return { bytes: out, turn };
}
