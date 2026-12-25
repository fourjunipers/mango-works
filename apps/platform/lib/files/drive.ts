import type { Fetch } from "./google";

/**
 * Our server's calls to a shop's Google Drive (the building plan, revision
 * 2, section 3), with an access token of that shop. Every call is marked
 * "don't cache"; a file's bytes are only ever in this request's memory.
 *
 * Every answer is {ok, value} or {ok: false, reason} with one of our own
 * words. Nothing Google sent goes into an error or a log.
 */
export type DriveFailure =
  /** 404: Drive has no such file for this app. */
  | "not_found"
  /** Silence, a timeout, a server error, too many requests. */
  | "no_answer"
  /** 401: the access token is no good (access removed, blocked). */
  | "unauthorized"
  /** The shop's Drive is full. */
  | "full"
  /** 409: a file with this reserved id is there already. */
  | "conflict"
  /** Any other refusal. */
  | "refused"
  /** A download that is larger than the file we sent: not read to its end. */
  | "too_big";

export type DriveResult<T> = { ok: true; value: T } | { ok: false; reason: DriveFailure };

/** What Drive says about a file it holds. */
export type DriveFile = {
  id: string;
  size: number | null;
  sha256: string | null;
  /** Empty: Drive's answer left them out. */
  parents: string[];
  /** In the bin, by itself or with a folder above it. Null: Drive's answer left it out. */
  trashed: boolean | null;
  /** "": Drive's answer left it out. */
  mimeType: string;
};

/**
 * Whether Drive's answer says where the file lies, and what it is. One
 * that does not is "no answer yet", like one without a size, a checksum or
 * "in the bin?" (saysBin):
 * nothing is judged on it, by the upload, the file work or the daily check.
 */
export const saysFolders = (file: DriveFile) => file.parents.length > 0;
export const saysType = (file: DriveFile) => file.mimeType !== "";
export const saysBin = (file: DriveFile) => file.trashed !== null;
/** Everything an upload is judged by: size, checksum, folders, type, "in the bin?". */
export const saysAll = (file: DriveFile) =>
  file.size !== null && file.sha256 !== null && saysFolders(file) && saysType(file) && saysBin(file);

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";
const FIELDS = "id,size,sha256Checksum,parents,trashed,mimeType";
const QUICK_MS = 8_000;
const SLOW_MS = 20_000;

const FULL = new Set(["storageQuotaExceeded", "teamDriveFileLimitExceeded", "quotaExceeded"]);
const BUSY = new Set(["rateLimitExceeded", "userRateLimitExceeded", "backendError"]);

/** Our word for a refusal, from the status and Google's reason code. */
async function failure(response: Response): Promise<DriveFailure> {
  const { status } = response;
  if (status === 404) return "not_found";
  if (status === 401) return "unauthorized";
  if (status === 409) return "conflict";
  if (status === 429 || status >= 500) return "no_answer";
  if (status === 403) {
    let reason: unknown;
    try {
      const body = (await response.json()) as { error?: { errors?: { reason?: unknown }[] } };
      reason = body?.error?.errors?.[0]?.reason;
    } catch {
      reason = undefined;
    }
    if (typeof reason === "string" && FULL.has(reason)) return "full";
    if (typeof reason === "string" && BUSY.has(reason)) return "no_answer";
  }
  return "refused";
}

const asFile = (body: unknown): DriveFile | null => {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.id !== "string") return null;
  const size = Number(b.size);
  return {
    id: b.id,
    size: b.size !== undefined && Number.isSafeInteger(size) ? size : null,
    sha256: typeof b.sha256Checksum === "string" ? b.sha256Checksum.toLowerCase() : null,
    parents: Array.isArray(b.parents) ? b.parents.filter((p): p is string => typeof p === "string") : [],
    trashed: typeof b.trashed === "boolean" ? b.trashed : null,
    mimeType: typeof b.mimeType === "string" ? b.mimeType : "",
  };
};

export type Upload = {
  /** The id Google reserved, noted on our row before this send. */
  id: string;
  /** Date and type; no personal data. */
  name: string;
  mime: string;
  folderId: string;
  bytes: Uint8Array;
  /** Our own labels on the file (appProperties), e.g. our row's id. */
  labels: Record<string, string>;
};

/**
 * A response's bytes, and never more than `max` of them: a size said up
 * front that is larger is not read at all, and a body that goes on past
 * `max` is cut off there. Null: larger than `max`. So a file that was
 * replaced in the shop's Drive by something huge never fills our server's
 * memory.
 */
async function readCapped(response: Response, max: number): Promise<Uint8Array | null> {
  const said = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(said) && said > max) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

export function drive(fetcher: Fetch, accessToken: string) {
  async function call<T>(
    url: string,
    init: RequestInit,
    read: (response: Response) => Promise<T | null>,
    timeout = QUICK_MS,
  ): Promise<DriveResult<T>> {
    let response: Response;
    try {
      response = await fetcher(url, {
        ...init,
        headers: { ...init.headers, authorization: `Bearer ${accessToken}` },
        cache: "no-store",
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      return { ok: false, reason: "no_answer" };
    }
    if (!response.ok) return { ok: false, reason: await failure(response) };
    try {
      const value = await read(response);
      return value === null ? { ok: false, reason: "no_answer" } : { ok: true, value };
    } catch {
      return { ok: false, reason: "no_answer" };
    }
  }

  const json = async (response: Response): Promise<unknown> => response.json();

  return {
    /** An id for a file that is about to be sent (files.generateIds). */
    reserveId: () =>
      call(`${API}/files/generateIds?count=1&space=drive&type=files`, { method: "GET" }, async (r) => {
        const body = (await json(r)) as { ids?: unknown[] };
        const id = body?.ids?.[0];
        return typeof id === "string" ? id : null;
      }),

    /**
     * The file, in one request, with its reserved id, its folder and our
     * labels; the same answer says what Drive now holds. A second send with
     * the same id is `conflict`, and makes no second file.
     */
    upload({ id, name, mime, folderId, bytes, labels }: Upload) {
      const boundary = `mw${crypto.randomUUID().replaceAll("-", "")}`;
      const meta = JSON.stringify({ id, name, mimeType: mime, parents: [folderId], appProperties: labels });
      const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`;
      const body = Buffer.concat([Buffer.from(head, "utf8"), bytes, Buffer.from(`\r\n--${boundary}--`, "utf8")]);
      return call(
        `${UPLOAD}?uploadType=multipart&fields=${FIELDS}`,
        { method: "POST", headers: { "content-type": `multipart/related; boundary=${boundary}` }, body },
        async (r) => asFile(await json(r)),
        SLOW_MS,
      );
    },

    /** What Drive holds under an id: size, checksum, folder, "in the bin?". */
    get: (id: string) =>
      call(`${API}/files/${encodeURIComponent(id)}?fields=${FIELDS}`, { method: "GET" }, async (r) =>
        asFile(await json(r)),
      ),

    /**
     * The file's bytes, at most `maxBytes` of them (the size our row was made
     * ready with): anything larger is not the file we sent, and is not read
     * to its end ("too_big"). Drive's own type and name are not passed on.
     */
    download: async (id: string, maxBytes: number): Promise<DriveResult<Uint8Array>> => {
      let tooBig = false;
      const got = await call(
        `${API}/files/${encodeURIComponent(id)}?alt=media`,
        { method: "GET" },
        async (r) => {
          const bytes = await readCapped(r, maxBytes);
          tooBig = bytes === null;
          return bytes;
        },
        SLOW_MS,
      );
      return tooBig ? { ok: false, reason: "too_big" } : got;
    },

    /** Deleted for good, not into the bin. */
    remove: (id: string) =>
      call<true>(`${API}/files/${encodeURIComponent(id)}`, { method: "DELETE" }, async () => true).then(
        (result): DriveResult<null> => (result.ok ? { ok: true, value: null } : result),
      ),

    /** A new folder, in `parentId` or at the top of the Drive. */
    createFolder: (name: string, parentId?: string) =>
      call(
        `${API}/files?fields=id`,
        {
          method: "POST",
          headers: { "content-type": "application/json; charset=UTF-8" },
          body: JSON.stringify({ name, mimeType: FOLDER, ...(parentId ? { parents: [parentId] } : {}) }),
        },
        async (r) => asFile(await json(r))?.id ?? null,
      ),

    /** Whether the Drive has no room left. */
    isFull: () =>
      call(`${API}/about?fields=storageQuota`, { method: "GET" }, async (r) => {
        const body = (await json(r)) as { storageQuota?: { limit?: unknown; usage?: unknown } };
        const quota = body?.storageQuota;
        if (typeof quota !== "object" || quota === null) return null;
        // No limit: an account with unlimited storage.
        if (quota.limit === undefined) return false;
        return Number(quota.usage) >= Number(quota.limit);
      }),
  };
}

export type Drive = ReturnType<typeof drive>;
