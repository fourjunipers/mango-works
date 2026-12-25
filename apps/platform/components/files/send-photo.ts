import { browserPicture, shrinkPhoto } from "@/lib/files/shrink";
import type { RecordKind } from "@/lib/files/upload";

/**
 * One photo from the page to our server (POST /api/files), in two steps, so
 * that a new customer's photos can wait on the page until the customer is
 * saved. What waits is in the page's memory only: nothing of it is written
 * to the phone, and it is gone when the page closes.
 */

/** The kinds of document of a customer, in the order they are asked for. */
export const FILE_TYPES = ["passport", "driving_licence", "idp", "visa", "other"] as const;
export type FileType = (typeof FILE_TYPES)[number];
export const typeOf = (value: string): FileType => FILE_TYPES.find((type) => type === value) ?? "other";

/** The refusals with words of their own (Files.photos.refused); any other is "didn't arrive". */
export const REFUSED = ["not_a_photo", "too_big", "cant_redraw", "drive_full", "not_connected", "not_allowed", "not_found"] as const;
export type PhotoProblem = (typeof REFUSED)[number] | "failed";
const problemOf = (reason: unknown): PhotoProblem => REFUSED.find((word) => word === reason) ?? "failed";

/** A photo ready to go: shrunk and redrawn (lib/files/shrink.ts); a PDF as it is. */
export type ReadyPhoto = { bytes: Uint8Array; fingerprint: string };

export async function readyPhoto(file: File): Promise<({ ok: true } & ReadyPhoto) | { ok: false; problem: PhotoProblem }> {
  try {
    const shrunk = await shrinkPhoto(new Uint8Array(await file.arrayBuffer()), browserPicture);
    return shrunk.ok
      ? { ok: true, bytes: shrunk.bytes, fingerprint: shrunk.fingerprint }
      : { ok: false, problem: problemOf(shrunk.reason) };
  } catch {
    return { ok: false, problem: "failed" };
  }
}

/**
 * Sent, or why not. `checking`: the time was up and the photo may have
 * arrived, so nobody says "didn't arrive". `answered`: our server answered,
 * so a row may have been written.
 */
export type PhotoSent = { ok: true } | { ok: false; checking: true } | { ok: false; checking: false; problem: PhotoProblem; answered: boolean };

export async function sendPhoto(
  to: { slug: string; recordKind: RecordKind; recordId: string },
  fileType: FileType,
  photo: ReadyPhoto,
): Promise<PhotoSent> {
  const form = new FormData();
  form.set("shop", to.slug);
  form.set("recordKind", to.recordKind);
  form.set("recordId", to.recordId);
  form.set("fileType", fileType);
  form.set("fingerprint", photo.fingerprint);
  form.set("file", new Blob([photo.bytes as Uint8Array<ArrayBuffer>]));
  try {
    const response = await fetch("/api/files", { method: "POST", body: form });
    const answer = (await response.json().catch(() => null)) as { ok?: boolean; reason?: string; checking?: boolean } | null;
    if (answer?.ok === true) return { ok: true };
    if (answer?.checking === true) return { ok: false, checking: true };
    return { ok: false, checking: false, problem: problemOf(answer?.reason), answered: true };
  } catch {
    return { ok: false, checking: false, problem: "failed", answered: false };
  }
}
