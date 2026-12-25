// The pretend Google Drive (file storage, building plan revision 2, section
// 14). Test code only: it answers the calls our server makes to Google's
// sign-in and Drive, so that connecting, sending, opening and deleting files
// can be built and tested with no Google account, no client id and no call
// to Google.
//
// Two ways in:
//   * createPretendDrive(store) gives a `fetch` for a test to hand to the
//     code under test (apps/platform/lib/files takes its fetch as an
//     argument).
//   * Loaded into a built app's `next start` (Node's --import, through
//     NODE_OPTIONS, by testing/built-app.mts), it puts itself in front of
//     globalThis.fetch, with its state in the file MW_PRETEND_DRIVE_FILE so
//     that the test can read and change it from outside.
//
// IT CAN'T RUN ON A REAL SITE. Nothing imports it but tests and the built-app
// harness (pretend-drive-guard.test.mts checks that, and that no build output
// names it), and the preload does nothing unless MW_BUILT_APP_PRETEND_DRIVE
// is "1" AND the site's own address (MW_SITE_URL) is http://localhost: two
// refusals, so it can't come alive by one variable on a real host. A pretend
// token endpoint on a real site would hand any Google account's files to
// anyone.
//
// What it can do (the plan's list): be full, be slow, be disconnected, be
// blocked by an admin, lose a file, bin a folder, lose its answer after
// taking a file, not answer a removal, answer as another account. Set through
// `faults` and the helpers below.
//
// The browser's own trip to Google is the test's: it sends the browser
// straight back to the app's return address with a code of the form
//
//   mwdrive.<base64url of JSON {sub, email, challenge, scope?}>
//
// `challenge` is the code_challenge the app put in its address for Google:
// the token endpoint here checks the app's code_verifier against it (S256),
// as Google does.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export const CODE_PREFIX = "mwdrive.";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";
const ALL_SCOPES =
  "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/drive.file";

/** A new, empty state. Plain data: it can be written to a file as JSON. */
export const emptyState = () => ({
  /** sub → { email, revoked, blocked, full } */
  accounts: {},
  /** refresh token → sub */
  refreshTokens: {},
  /** access token → sub */
  accessTokens: {},
  /** id → { owner, name, mimeType, parents, trashed, bytes (base64), appProperties, forgotten? } */
  files: {},
  /** ids handed out by generateIds, not yet used: id → sub */
  reserved: {},
  faults: {
    /** Every answer waits this long. */
    slowMs: 0,
    /** Nothing answers: every call fails as a network error. */
    silent: false,
    /** The next n uploads are stored, and their answer is lost. */
    loseUploadAnswer: 0,
    /** A removal is not answered (and not done). */
    silentRemoval: false,
    /** A removal is done, and its answer is lost. */
    loseRemovalAnswer: false,
    /**
     * Access removed and given again: from then on Drive answers 404 for
     * everything the app made before, although it is all still there.
     */
    forgetOnReconnect: false,
    /** The next n answers about a file (an upload's own, or a question) leave out its checksum. */
    noChecksum: 0,
    /** The next n answers about a file leave out the folders it lies in. */
    noParents: 0,
    /** The next n answers about a file leave out its type. */
    noType: 0,
    /** The next n answers about a file leave out whether it is in the bin. */
    noTrashed: 0,
    /**
     * Right after a folder goes into the bin, Drive still answers "not in
     * the bin" for what lies in it (seen at the sitting of 25 Dec 2026). The
     * folder's own answer is right at once.
     */
    binLag: false,
    /** A question about a folder is not answered. */
    silentFolders: false,
    /** An answer about a folder leaves out whether it is in the bin. */
    noTrashedFolders: false,
    /** A removal is refused (403), and not done. */
    refuseRemoval: false,
    /**
     * A send under an id whose file was deleted is taken (the worst case;
     * whether the real Drive does is a question for the sitting). Without
     * it such a send is refused, as an id that was never reserved.
     */
    acceptDeletedIds: false,
    /** The token endpoint answers a code as this account: { sub, email }. */
    answerAs: null,
    /** The next n refreshes give a new refresh token with the access token. */
    rotateRefresh: 0,
  },
  /** Every call that reached "Google": { method, path }. */
  calls: [],
  counter: 0,
});

/** The code the test sends the browser back with. */
export const pretendCode = (claims) =>
  CODE_PREFIX + Buffer.from(JSON.stringify(claims)).toString("base64url");

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=UTF-8" },
  });
const driveError = (status, reason, message = reason) =>
  json(status, { error: { code: status, message, errors: [{ reason, message }] } });

const bodyText = async (init) => {
  const body = init?.body;
  if (body == null) return "";
  if (typeof body === "string") return body;
  if (body instanceof URLSearchParams) return body.toString();
  return new Response(body).text();
};
const bodyBytes = async (init) => {
  const body = init?.body;
  if (body == null) return Buffer.alloc(0);
  return Buffer.from(await new Response(body).arrayBuffer());
};

const idToken = (aud, account) =>
  [
    Buffer.from(JSON.stringify({ alg: "RS256", kid: "pretend", typ: "JWT" })).toString("base64url"),
    Buffer.from(
      JSON.stringify({
        iss: "https://accounts.google.com",
        aud,
        sub: account.sub,
        email: account.email,
        email_verified: true,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    ).toString("base64url"),
    "c2lnbmF0dXJl",
  ].join(".");

/** What files.get answers, by the `fields` asked for. */
function shown(id, file, fields) {
  const all = {
    id,
    name: file.name,
    mimeType: file.mimeType,
    parents: file.parents,
    trashed: file.trashed,
    appProperties: file.appProperties ?? {},
    ...(file.mimeType === FOLDER
      ? {}
      : {
          size: String(Buffer.from(file.bytes, "base64").length),
          sha256Checksum: createHash("sha256").update(Buffer.from(file.bytes, "base64")).digest("hex"),
        }),
  };
  if (!fields) return { id, name: all.name, mimeType: all.mimeType };
  return Object.fromEntries(fields.split(",").filter((f) => f in all).map((f) => [f, all[f]]));
}

/** A folder in the bin takes everything in it along. */
function inBin(state, id, seen = new Set()) {
  const file = state.files[id];
  if (!file || seen.has(id)) return false;
  seen.add(id);
  return file.trashed || file.parents.some((p) => inBin(state, p, seen));
}

/**
 * The pretend Drive over a store: `load()` gives the state, `save(state)`
 * keeps it. With no store, the state lives in memory, as `.state`.
 */
export function createPretendDrive(store) {
  const memory = { state: emptyState() };
  const load = store?.load ?? (() => memory.state);
  const save = store?.save ?? ((state) => void (memory.state = state));

  async function handle(url, init) {
    const state = load();
    const method = (init?.method ?? "GET").toUpperCase();
    const u = new URL(url);
    state.calls.push({ method, path: u.origin + u.pathname });
    const done = (response) => {
      save(state);
      return response;
    };
    if (state.faults.slowMs > 0) await new Promise((r) => setTimeout(r, state.faults.slowMs));
    if (state.faults.silent) {
      save(state);
      throw new TypeError("fetch failed");
    }

    // ---- The token endpoint: a code, or a refresh token.
    if (url === TOKEN_URL) {
      const form = new URLSearchParams(await bodyText(init));
      if (form.get("grant_type") === "authorization_code") {
        const code = form.get("code") ?? "";
        let claims = null;
        try {
          claims = JSON.parse(Buffer.from(code.slice(CODE_PREFIX.length), "base64url").toString("utf8"));
        } catch {
          claims = null;
        }
        const verifier = form.get("code_verifier") ?? "";
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        if (!code.startsWith(CODE_PREFIX) || !claims?.sub || !verifier || claims.challenge !== challenge)
          return done(json(400, { error: "invalid_grant", error_description: "Bad Request" }));
        const who = state.faults.answerAs ?? { sub: claims.sub, email: claims.email };
        state.accounts[who.sub] ??= { email: who.email, revoked: false, blocked: false, full: false };
        if (state.accounts[who.sub].revoked && state.faults.forgetOnReconnect)
          for (const old of Object.values(state.files)) if (old.owner === who.sub) old.forgotten = true;
        state.accounts[who.sub].revoked = false;
        const n = ++state.counter;
        const refresh = `1//pretend-refresh-${who.sub}-${n}-${randomBytes(12).toString("base64url")}`;
        const access = `ya29.pretend-access-${who.sub}-${n}-${randomBytes(12).toString("base64url")}`;
        state.refreshTokens[refresh] = who.sub;
        state.accessTokens[access] = who.sub;
        return done(
          json(200, {
            access_token: access,
            expires_in: 3599,
            refresh_token: refresh,
            scope: claims.scope ?? ALL_SCOPES,
            token_type: "Bearer",
            id_token: idToken(form.get("client_id"), who),
          }),
        );
      }
      if (form.get("grant_type") === "refresh_token") {
        const sub = state.refreshTokens[form.get("refresh_token") ?? ""];
        const account = sub && state.accounts[sub];
        if (account?.blocked)
          return done(
            json(400, {
              error: "invalid_grant",
              error_subtype: "admin_policy_enforced",
              error_description: "Blocked by the Workspace admin.",
            }),
          );
        if (!account || account.revoked)
          return done(
            json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." }),
          );
        const n = ++state.counter;
        const access = `ya29.pretend-access-${sub}-${n}-${randomBytes(12).toString("base64url")}`;
        state.accessTokens[access] = sub;
        const answer = { access_token: access, expires_in: 3599, scope: ALL_SCOPES, token_type: "Bearer" };
        if (state.faults.rotateRefresh > 0) {
          state.faults.rotateRefresh -= 1;
          const next = `1//pretend-refresh-${sub}-${n}-${randomBytes(12).toString("base64url")}`;
          delete state.refreshTokens[form.get("refresh_token")];
          state.refreshTokens[next] = sub;
          answer.refresh_token = next;
        }
        return done(json(200, answer));
      }
      return done(json(400, { error: "unsupported_grant_type" }));
    }

    // ---- Drive: every call wants a live access token.
    const bearer = new Headers(init?.headers).get("authorization") ?? "";
    const sub = state.accessTokens[bearer.replace(/^Bearer /, "")];
    const account = sub && state.accounts[sub];
    if (!account || account.revoked || account.blocked)
      return done(driveError(401, "authError", "Invalid Credentials"));
    const mine = (id) => {
      const file = state.files[id];
      return file && file.owner === sub && !file.forgotten ? file : null;
    };
    /** What Drive says about a file; its checksum is left out while the fault says so. */
    const about = (id, file) => {
      const answer = shown(id, file, fields);
      // Drive says it of a file in a folder that is in the bin, too.
      // Right after the folder went there it doesn't yet (binLag).
      if ("trashed" in answer) answer.trashed = state.faults.binLag ? file.trashed : inBin(state, id);
      if (file.mimeType === FOLDER && state.faults.noTrashedFolders) delete answer.trashed;
      if ("sha256Checksum" in answer && state.faults.noChecksum > 0) {
        state.faults.noChecksum -= 1;
        delete answer.sha256Checksum;
      }
      // Folders have none of these faults: only a file with bytes.
      if (file.mimeType !== FOLDER) {
        if ("parents" in answer && state.faults.noParents > 0) {
          state.faults.noParents -= 1;
          delete answer.parents;
        }
        if ("mimeType" in answer && state.faults.noType > 0) {
          state.faults.noType -= 1;
          delete answer.mimeType;
        }
        if ("trashed" in answer && state.faults.noTrashed > 0) {
          state.faults.noTrashed -= 1;
          delete answer.trashed;
        }
      }
      return answer;
    };
    const fields = u.searchParams.get("fields");

    if (url.startsWith(`${DRIVE}/about`))
      return done(
        json(200, {
          user: { emailAddress: account.email, permissionId: sub },
          storageQuota: account.full
            ? { limit: "16106127360", usage: "16106127360" }
            : { limit: "16106127360", usage: "1048576" },
        }),
      );

    if (url.startsWith(`${DRIVE}/files/generateIds`)) {
      const id = `pretend${(++state.counter).toString().padStart(6, "0")}${randomBytes(9).toString("base64url")}`;
      state.reserved[id] = sub;
      return done(json(200, { kind: "drive#generatedIds", space: "drive", ids: [id] }));
    }

    // A send, in one request: the metadata and the bytes.
    if (u.origin + u.pathname === UPLOAD && method === "POST") {
      const raw = await bodyBytes(init);
      const type = new Headers(init?.headers).get("content-type") ?? "";
      const boundary = /boundary=("?)([^";]+)\1/.exec(type)?.[2];
      if (u.searchParams.get("uploadType") !== "multipart" || !boundary)
        return done(driveError(400, "badRequest"));
      const parts = splitMultipart(raw, boundary);
      if (parts.length !== 2) return done(driveError(400, "badRequest"));
      let meta;
      try {
        meta = JSON.parse(parts[0].body.toString("utf8"));
      } catch {
        return done(driveError(400, "parseError"));
      }
      if (meta.id && state.files[meta.id])
        return done(driveError(409, "fileIdInUse", "A file already exists with the provided ID."));
      if (meta.id && state.reserved[meta.id] !== sub) return done(driveError(400, "invalid"));
      for (const parent of meta.parents ?? [])
        if (!mine(parent)) return done(driveError(404, "notFound", `File not found: ${parent}.`));
      if (account.full)
        return done(driveError(403, "storageQuotaExceeded", "The user's Drive storage quota has been exceeded."));
      const id = meta.id ?? `pretend${(++state.counter).toString().padStart(6, "0")}auto`;
      delete state.reserved[id];
      state.files[id] = {
        owner: sub,
        name: meta.name ?? "Untitled",
        mimeType: meta.mimeType ?? parts[1].type ?? "application/octet-stream",
        parents: meta.parents ?? [],
        trashed: false,
        bytes: parts[1].body.toString("base64"),
        appProperties: meta.appProperties ?? {},
      };
      if (state.faults.loseUploadAnswer > 0) {
        state.faults.loseUploadAnswer -= 1;
        save(state);
        throw new TypeError("fetch failed");
      }
      return done(json(200, about(id, state.files[id])));
    }

    // A new folder.
    if (u.origin + u.pathname === `${DRIVE}/files` && method === "POST") {
      const meta = JSON.parse((await bodyText(init)) || "{}");
      if (meta.mimeType !== FOLDER) return done(driveError(400, "badRequest"));
      for (const parent of meta.parents ?? [])
        if (!mine(parent)) return done(driveError(404, "notFound"));
      const id = `pretendfolder${(++state.counter).toString().padStart(6, "0")}`;
      state.files[id] = {
        owner: sub,
        name: meta.name ?? "Untitled",
        mimeType: FOLDER,
        parents: meta.parents ?? [],
        trashed: false,
        bytes: "",
        appProperties: meta.appProperties ?? {},
      };
      return done(json(200, shown(id, state.files[id], fields)));
    }

    const one = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (one) {
      const id = decodeURIComponent(one[1]);
      const file = mine(id);
      if (method === "GET") {
        if (!file) return done(driveError(404, "notFound", `File not found: ${id}.`));
        if (u.searchParams.get("alt") === "media")
          return done(
            new Response(Buffer.from(file.bytes, "base64"), {
              status: 200,
              // Drive's own type and name: our server must never pass them on.
              headers: { "content-type": file.mimeType, "content-disposition": `inline; filename="${file.name}"` },
            }),
          );
        if (file.mimeType === FOLDER && state.faults.silentFolders) {
          save(state);
          throw new TypeError("fetch failed");
        }
        return done(json(200, about(id, file)));
      }
      if (method === "DELETE") {
        if (state.faults.silentRemoval) {
          save(state);
          throw new TypeError("fetch failed");
        }
        if (state.faults.refuseRemoval) return done(driveError(403, "forbidden", "Pretend refusal."));
        if (!file) return done(driveError(404, "notFound", `File not found: ${id}.`));
        delete state.files[id];
        if (state.faults.acceptDeletedIds) state.reserved[id] = file.owner;
        if (state.faults.loseRemovalAnswer) {
          save(state);
          throw new TypeError("fetch failed");
        }
        return done(new Response(null, { status: 204 }));
      }
    }
    return done(driveError(404, "notFound", "No such pretend endpoint."));
  }

  const pretendFetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return handle(url, init);
  };

  /** Changes the state in one step: `change(state)` may return a value. */
  const change = (fn) => {
    const state = load();
    const out = fn(state);
    save(state);
    return out;
  };

  return {
    fetch: pretendFetch,
    get state() {
      return load();
    },
    change,
    /** The calls that reached "Google" since the last clear. */
    calls: () => load().calls,
    clearCalls: () => change((s) => void (s.calls = [])),
    setFault: (name, value) => change((s) => void (s.faults[name] = value)),
    /** The owner removed our access in their Google account. */
    revoke: (sub) => change((s) => void (s.accounts[sub].revoked = true)),
    /** Google forgets, for the app, everything it made in this account so far (it is all still there). */
    forget: (sub) =>
      change((s) => {
        for (const old of Object.values(s.files)) if (old.owner === sub) old.forgotten = true;
      }),
    /** A Workspace admin blocked the app. */
    block: (sub, on = true) => change((s) => void (s.accounts[sub].blocked = on)),
    fill: (sub, on = true) => change((s) => void (s.accounts[sub].full = on)),
    /** The shop deleted a file in Drive, for good. */
    loseFile: (id) => change((s) => void delete s.files[id]),
    /** The shop moved a file or a folder to the bin. */
    bin: (id, on = true) => change((s) => void (s.files[id].trashed = on)),
    fileIds: (sub) => Object.keys(load().files).filter((id) => !sub || load().files[id].owner === sub),
    file: (id) => load().files[id] ?? null,
  };
}

/** The two parts of a multipart/related body. */
function splitMultipart(raw, boundary) {
  const mark = Buffer.from(`--${boundary}`);
  const parts = [];
  let at = raw.indexOf(mark);
  while (at !== -1) {
    const next = raw.indexOf(mark, at + mark.length);
    if (next === -1) break;
    let chunk = raw.subarray(at + mark.length, next);
    // \r\n after the boundary, \r\n before the next one.
    if (chunk.subarray(0, 2).toString() === "\r\n") chunk = chunk.subarray(2);
    if (chunk.subarray(chunk.length - 2).toString() === "\r\n") chunk = chunk.subarray(0, chunk.length - 2);
    const split = chunk.indexOf("\r\n\r\n");
    if (split !== -1) {
      const head = chunk.subarray(0, split).toString("utf8");
      parts.push({
        type: /content-type:\s*([^\r\n;]+)/i.exec(head)?.[1]?.trim(),
        body: chunk.subarray(split + 4),
      });
    }
    at = next;
  }
  return parts;
}

/** A store in a file, for a built app and the test that drives it. */
export function fileStore(path) {
  return {
    load: () => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : emptyState()),
    save: (state) => writeFileSync(path, JSON.stringify(state)),
  };
}

// ---- The preload: only for a built app on http://localhost, asked for by name.
const site = (() => {
  try {
    return new URL(process.env.MW_SITE_URL ?? "");
  } catch {
    return null;
  }
})();

if (
  process.env.MW_BUILT_APP_PRETEND_DRIVE === "1" &&
  process.env.MW_PRETEND_DRIVE_FILE &&
  site?.protocol === "http:" &&
  site.hostname === "localhost"
) {
  const pretend = createPretendDrive(fileStore(process.env.MW_PRETEND_DRIVE_FILE));
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const host = (() => {
      try {
        return new URL(url).hostname;
      } catch {
        return "";
      }
    })();
    if (host === "oauth2.googleapis.com" || host === "www.googleapis.com" || host === "accounts.google.com")
      return pretend.fetch(input, init);
    return realFetch(input, init);
  };
}
