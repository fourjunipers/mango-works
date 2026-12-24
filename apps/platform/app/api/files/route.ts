import { filesConfig } from "@/lib/files/config";
import { answer, fromOurSite, isSlug, isUuid, memberDb, memberOf, notHere, serverDb, statusOf } from "@/lib/files/requests";
import { MAX_FILE_BYTES } from "@/lib/files/sniff";
import { SEND_BUDGET_MS, sendFile } from "@/lib/files/upload";

/**
 * Sending one photo (file storage part 2). A form from our own page: shop,
 * recordKind, recordId, fileType, fingerprint (SHA-256 of the original, hex)
 * and file. The bytes live in this request's memory only and go to the
 * shop's own Drive. What the file is, is read from its bytes: its name and
 * the type the browser gave are ignored. While file storage is off: 404.
 */
export async function POST(request: Request) {
  const config = filesConfig();
  if (!config) return notHere();
  // One deadline for the whole request, counted from here.
  const until = Date.now() + SEND_BUDGET_MS;
  if (!fromOurSite(request, config)) return answer({ ok: false, reason: "not_allowed" }, 403);
  // The form adds a little to the file; more than that is not read at all.
  const length = Number(request.headers.get("content-length"));
  if (!Number.isFinite(length) || length <= 0) return answer({ ok: false, reason: "bad_input" }, 400);
  if (length > MAX_FILE_BYTES + 16_384) return answer({ ok: false, reason: "too_big" }, 413);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return answer({ ok: false, reason: "bad_input" }, 400);
  }
  const shop = form.get("shop");
  const recordKind = form.get("recordKind");
  const recordId = form.get("recordId");
  const fileType = form.get("fileType");
  const fingerprint = form.get("fingerprint");
  const file = form.get("file");
  if (
    !isSlug(shop) ||
    recordKind !== "customer" ||
    !isUuid(recordId) ||
    typeof fileType !== "string" ||
    typeof fingerprint !== "string" ||
    !(file instanceof Blob)
  )
    return answer({ ok: false, reason: "bad_input" }, 400);
  if (file.size > MAX_FILE_BYTES) return answer({ ok: false, reason: "too_big" }, 413);

  const member = await memberOf(shop);
  if (member instanceof Response) return member;

  const sent = await sendFile(config, fetch, await memberDb(), serverDb(), {
    tenantId: member.tenantId,
    recordKind,
    recordId,
    fileType,
    bytes: new Uint8Array(await file.arrayBuffer()),
    fingerprint,
  }, { until });
  return sent.ok ? answer(sent) : answer(sent, statusOf(sent.reason));
}
