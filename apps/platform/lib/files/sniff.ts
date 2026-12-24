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
