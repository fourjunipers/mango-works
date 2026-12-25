/**
 * The page for the sitting with Mark's test Google account (the building
 * plan, revision 2, sections 11 and 12 step 6). A throwaway page on
 * http://localhost:3200, one button per question. It talks to Google's real
 * sign-in and Drive through the app's own code (lib/files/google.ts,
 * drive.ts): what it finds decides rules of file storage. The buttons 3c, 7,
 * 8 and 9 were added after the review of 24 Dec 2026.
 *
 * HOW TO START IT (Mark):
 * 1. Stop anything on port 3200 (the platform's dev server uses it).
 * 2. Make the file apps/platform/.env.drive-sitting (git ignores it) with
 *    two lines, from your password manager:
 *      FILES_GOOGLE_CLIENT_ID=...
 *      FILES_GOOGLE_CLIENT_SECRET=...
 * 3. In apps/platform:  npm run drive-sitting
 * 4. Open http://localhost:3200 and press the buttons from the top.
 * 5. Press "Delete what the sitting made", then stop it with Ctrl+C and
 *    delete the file of step 2.
 *
 * WHAT IT NEVER DOES. It prints neither the id nor the secret, nor a token,
 * a code, an email or a file's id: the terminal shows only that it runs.
 * The answers on the page and in apps/platform/drive-sitting-results.json
 * (git ignores it) are yes or no, numbers and our own words. Tokens live in
 * this process's memory and are gone when it stops. It listens on this
 * computer only, answers only to its own address, and has no database: it
 * touches no shop and no setting of the app.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import type { FilesConfig } from "../lib/files/config.ts";
import { accessToken, authorizationUrl, exchangeCode, pkceChallenge } from "../lib/files/google.ts";
import {
  afterRemoval,
  checksumAndBin,
  checksumEveryTime,
  cleanUp,
  codeUsedTwice,
  folderToMove,
  newSitting,
  oldFileOpens,
  oldFolderAndFile,
  oneRequest,
  safe,
  sendAfterMove,
  sendUnderDeletedId,
  timings,
  uploadIntoDeletedFolder,
  type Result,
} from "./drive-sitting/steps.ts";

const PORT = 3200;
const ORIGIN = `http://localhost:${PORT}`;
const CALLBACK = "/api/storage/google/callback";
const SETTINGS = join(import.meta.dirname, "..", ".env.drive-sitting");
const RESULTS = join(import.meta.dirname, "..", "drive-sitting-results.json");

/** The two values from Mark's file. Never printed; a problem is named without them. */
function settings(): { clientId: string; clientSecret: string } {
  if (!existsSync(SETTINGS)) stop("The file apps/platform/.env.drive-sitting is not there. See the top of scripts/drive-sitting.mts.");
  const found: Record<string, string> = {};
  for (const line of readFileSync(SETTINGS, "utf8").split(/\r?\n/)) {
    const at = line.indexOf("=");
    if (at > 0 && !line.trimStart().startsWith("#")) found[line.slice(0, at).trim()] = line.slice(at + 1).trim().replace(/^["']|["']$/g, "");
  }
  const clientId = found.FILES_GOOGLE_CLIENT_ID ?? "";
  const clientSecret = found.FILES_GOOGLE_CLIENT_SECRET ?? "";
  if (!clientId || !clientSecret) stop("The file must hold FILES_GOOGLE_CLIENT_ID and FILES_GOOGLE_CLIENT_SECRET, each with a value.");
  return { clientId, clientSecret };
}

function stop(why: string): never {
  console.error(why);
  process.exit(1);
}

const config: FilesConfig = { ...settings(), keys: [], dbSecret: "", siteUrl: ORIGIN, redirectUri: ORIGIN + CALLBACK };
const sitting = newSitting(fetch);
/** In memory only. */
let refreshToken: string | null = null;
let accountId: string | null = null;
let firstAccountId: string | null = null;
/** `twice`: the return is for question 9, which uses Google's code two times. */
let pending: { stateHash: Buffer; verifier: string; twice: boolean } | null = null;
const answers: Record<string, Result> = {};

function note(question: string, result: Result) {
  answers[question] = result;
  writeFileSync(RESULTS, JSON.stringify(answers, null, 2) + "\n");
}

/** A new access token from the refresh token we hold; our word for what Google said. */
async function refresh(): Promise<string> {
  if (!refreshToken) return "not_connected";
  const got = await accessToken(config, sitting.fetch, refreshToken);
  if (!got.ok) return got.reason;
  sitting.accessToken = got.accessToken;
  if (got.newRefreshToken) refreshToken = got.newRefreshToken;
  return "ok";
}

/** `viaGoogle`: the button goes to Google's sign-in first, and the answer is noted on the return. */
const QUESTIONS: Record<string, { label: string; hint: string; run: () => Promise<Result>; viaGoogle?: true }> = {
  q1: {
    label: "1. One request with id, folder and labels? A second one refused with 409?",
    hint: "Makes one folder and one made-up file in the test Drive.",
    run: () => oneRequest(sitting),
  },
  q2: {
    label: "2. Does Drive give the checksum, and 'in the bin' for a file in a binned folder?",
    hint: "Puts the folder of question 1 into the bin and takes it out again.",
    run: () => checksumAndBin(sitting),
  },
  q3a: {
    label: "3a. Access removed at Google: what does Drive answer?",
    hint: "First open myaccount.google.com/connections with the TEST account, choose 'Mango Works (test)' and remove all access. Then press.",
    run: () => afterRemoval(sitting, refresh),
  },
  q3b: {
    label: "3b. Reconnected: does the old file open?",
    hint: "First press 'Connect the test account' again (same account). Then press.",
    run: () => oldFileOpens(sitting, accountId !== null && accountId === firstAccountId),
  },
  q3c: {
    label: "3c. Reconnected: do the old top folder and an old file answer 200 or 404?",
    hint: "After 3a and 'Connect the test account' (same account). The folder and the file are those of question 1.",
    run: () => oldFolderAndFile(sitting, accountId !== null && accountId === firstAccountId),
  },
  q4a: {
    label: "4a. Make a folder to rename and move",
    hint: "Then, in drive.google.com with the TEST account: rename that folder and move it into another folder you make.",
    run: () => folderToMove(sitting),
  },
  q4b: {
    label: "4b. Renamed and moved: does sending still work?",
    hint: "Press after renaming and moving the folder of 4a.",
    run: () => sendAfterMove(sitting),
  },
  q5: {
    label: "5. How long do one upload and one view take?",
    hint: "Sends and opens made-up files of 0.3, 1.5 and 4 MB, three times each. About a minute.",
    run: async () => {
      await refresh();
      return timings(sitting);
    },
  },
  q6: {
    label: "6. Does Drive accept a send under an id that was deleted?",
    hint: "After question 1. Sends a made-up file, deletes it, and sends again under the same id.",
    run: async () => {
      await refresh();
      return sendUnderDeletedId(sitting);
    },
  },
  q7: {
    label: "7. Is the checksum in the upload's own answer every time?",
    hint: "After question 1. Ten small made-up files, one after the other; counts only.",
    run: async () => {
      await refresh();
      return checksumEveryTime(sitting);
    },
  },
  q8: {
    label: "8. What does an upload into a deleted folder answer?",
    hint: "Makes a folder, deletes it, and sends one made-up file into it.",
    run: async () => {
      await refresh();
      return uploadIntoDeletedFolder(sitting);
    },
  },
  q9: {
    label: "9. Does a code used twice kill the first token?",
    hint: "Goes to Google's sign-in once more (TEST account, all three boxes ticked) and uses the code it returns with two times. If the answer is yes, press 'Connect the test account' again before 'Delete what the sitting made'.",
    viaGoogle: true,
    run: async () => safe({ not_asked: true }),
  },
  end: {
    label: "Delete what the sitting made",
    hint: "Removes every file and folder the buttons made (not the folder you made by hand for 4a).",
    run: () => cleanUp(sitting),
  },
};

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(): string {
  const rows = Object.entries(QUESTIONS)
    .map(([key, q]) => {
      const answer = answers[key];
      const list = answer
        ? `<table>${Object.entries(answer)
            .map(([k, v]) => `<tr><td>${escape(k.replaceAll("_", " "))}</td><td><b>${escape(v === true ? "yes" : v === false ? "no" : String(v))}</b></td></tr>`)
            .join("")}</table>`
        : "<p><i>Not asked yet.</i></p>";
      return `<section><form method="post" action="/ask/${key}"><button>${escape(q.label)}</button></form><p>${escape(q.hint)}</p>${list}</section>`;
    })
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Drive sitting</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:1.5rem auto;padding:0 1rem;color:#222}
section{border:1px solid #ccc;border-radius:8px;padding:.75rem 1rem;margin:1rem 0}
button{font:inherit;font-weight:600;padding:.6rem 1rem;border-radius:6px;border:1px solid #333;background:#fff;cursor:pointer;text-align:left}
table{border-collapse:collapse}td{padding:.15rem .75rem .15rem 0;vertical-align:top}
</style></head><body>
<h1>Drive sitting</h1>
<p>A throwaway page on this computer. Press the buttons from the top; one press can take a few seconds. The answers are also in <code>apps/platform/drive-sitting-results.json</code>.</p>
<section><form method="post" action="/connect"><button>Connect the test account</button></form>
<p>Sign in with the TEST Google account (never your own) and leave all three boxes ticked.</p>
<p>Connected: <b>${sitting.accessToken ? "yes" : "no"}</b></p>
${answers.connect ? `<table>${Object.entries(answers.connect).map(([k, v]) => `<tr><td>${escape(k.replaceAll("_", " "))}</td><td><b>${escape(v === true ? "yes" : v === false ? "no" : String(v))}</b></td></tr>`).join("")}</table>` : ""}
</section>
${rows}
</body></html>`;
}

const send = (res: http.ServerResponse, status: number, body = "", headers: Record<string, string> = {}) => {
  res.writeHead(status, {
    "cache-control": "no-store",
    "referrer-policy": "same-origin",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://accounts.google.com",
    ...headers,
  });
  res.end(body);
};
const home = (res: http.ServerResponse) => send(res, 303, "", { location: "/" });

let busy = false;

const server = http.createServer(async (req, res) => {
  try {
    // Only its own address: no other site, and no other name for this computer.
    if (req.headers.host !== `localhost:${PORT}`) return send(res, 421);
    const url = new URL(req.url ?? "/", ORIGIN);

    if (req.method === "GET" && url.pathname === "/")
      return send(res, 200, page(), { "content-type": "text/html; charset=utf-8" });

    if (req.method === "GET" && url.pathname === CALLBACK) {
      const state = url.searchParams.get("state") ?? "";
      const code = url.searchParams.get("code") ?? "";
      const waiting = pending;
      pending = null;
      const given = createHash("sha256").update(state).digest();
      if (!waiting || !timingSafeEqual(given, waiting.stateHash)) {
        note("connect", safe({ our_own_return: false }));
        return home(res);
      }
      if (!code) {
        note(waiting.twice ? "q9" : "connect", safe({ our_own_return: true, said_no_at_google: true }));
        return home(res);
      }
      if (waiting.twice) {
        // Question 9: the same code, two times; then the first exchange's tokens are tried.
        const twice = await codeUsedTwice(
          sitting,
          () => exchangeCode(config, sitting.fetch, { code, verifier: waiting.verifier }),
          (token) => accessToken(config, sitting.fetch, token),
        );
        if (twice.first) {
          refreshToken = twice.first.refreshToken;
          sitting.accessToken = twice.first.accessToken;
          accountId = twice.first.account.id;
          firstAccountId ??= twice.first.account.id;
        }
        // Killed: the page is not connected any more, and says so.
        if (twice.result.a_code_used_twice_kills_the_first_token === true) {
          refreshToken = null;
          sitting.accessToken = null;
        }
        note("q9", twice.result);
        return home(res);
      }
      const got = await exchangeCode(config, sitting.fetch, { code, verifier: waiting.verifier });
      if (got.ok) {
        refreshToken = got.refreshToken;
        sitting.accessToken = got.accessToken;
        accountId = got.account.id;
        firstAccountId ??= got.account.id;
      }
      note(
        "connect",
        safe({
          our_own_return: true,
          exchange: got.ok ? "ok" : got.reason,
          status: sitting.lastStatus,
          refresh_token_given: got.ok,
          same_account_as_first: got.ok ? got.account.id === firstAccountId : null,
        }),
      );
      return home(res);
    }

    if (req.method === "POST") {
      // A button of this page only.
      if (req.headers.origin !== ORIGIN) return send(res, 403);
      if (url.pathname === "/connect") {
        const state = randomBytes(32).toString("hex");
        const verifier = randomBytes(32).toString("base64url");
        pending = { stateHash: createHash("sha256").update(state).digest(), verifier, twice: false };
        return send(res, 303, "", { location: authorizationUrl(config, { state, challenge: pkceChallenge(verifier) }) });
      }
      const key = /^\/ask\/([a-z0-9]+)$/.exec(url.pathname)?.[1];
      const question = key ? QUESTIONS[key] : undefined;
      if (key && question?.viaGoogle) {
        const state = randomBytes(32).toString("hex");
        const verifier = randomBytes(32).toString("base64url");
        pending = { stateHash: createHash("sha256").update(state).digest(), verifier, twice: true };
        return send(res, 303, "", { location: authorizationUrl(config, { state, challenge: pkceChallenge(verifier) }) });
      }
      if (key && question) {
        if (busy) return home(res);
        busy = true;
        try {
          note(key, await question.run());
        } catch {
          // Our own word: an error's text could hold something of Google's.
          note(key, safe({ the_step_failed: true, status: sitting.lastStatus }));
        } finally {
          busy = false;
        }
        return home(res);
      }
    }
    return send(res, 404);
  } catch {
    return send(res, 500);
  }
});

server.on("error", () => stop(`Port ${PORT} is taken: stop the platform's dev server first.`));
// This computer only.
server.listen(PORT, "localhost", () => {
  console.log(`The sitting's page runs: open ${ORIGIN} (Ctrl+C stops it).`);
});
