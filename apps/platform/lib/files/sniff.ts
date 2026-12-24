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
