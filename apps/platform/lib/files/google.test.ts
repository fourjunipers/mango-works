/**
 * Our server's calls to Google's sign-in and to Drive (lib/files/google.ts,
 * lib/files/drive.ts), against the pretend Drive. No real Google: no client
 * id, no secret, no call.
 */
import { describe, expect, it } from "vitest";
import { drive, saysAll } from "./drive";
import { askTopFolder } from "./session";
import { accessToken, authorizationUrl, exchangeCode, SCOPES } from "./google";
import { codeFor, createPretendDrive, newVerifier, person, testConfig } from "@/tests/files-test-kit";

const config = testConfig();

describe("the address the owner is sent to", () => {
  it("asks for openid, userinfo.email and drive.file and nothing else, offline, with consent, a state and PKCE (S256)", () => {
    const url = new URL(authorizationUrl(config, { state: "s".repeat(64), challenge: "c".repeat(43) }));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(SCOPES).toEqual([
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/drive.file",
    ]);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: config.clientId,
      redirect_uri: "http://localhost:3200/api/storage/google/callback",
      response_type: "code",
      scope: SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      state: "s".repeat(64),
      code_challenge: "c".repeat(43),
      code_challenge_method: "S256",
    });
    expect(url.href).not.toContain(config.clientSecret);
  });

  it("the return address comes from our settings: exactly /api/storage/google/callback on the site's own address", () => {
    const live = testConfig({ MW_SITE_URL: "https://main--mango-works-platform.netlify.app" });
    const url = new URL(authorizationUrl(live, { state: "s", challenge: "c" }));
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://main--mango-works-platform.netlify.app/api/storage/google/callback",
    );
  });

  it("names the account that holds the shop's files, when there is one", () => {
    const url = new URL(authorizationUrl(config, { state: "s", challenge: "c", loginHint: "shop@drive.test" }));
    expect(url.searchParams.get("login_hint")).toBe("shop@drive.test");
  });
});

describe("the return: a code for tokens", () => {
  it("gives the account's stable id and email, and a refresh token", async () => {
    const pretend = createPretendDrive();
    const who = person("owner");
    const verifier = newVerifier();
    const got = await exchangeCode(config, pretend.fetch, { code: codeFor(who, verifier), verifier });
    expect(got).toMatchObject({ ok: true, account: { id: who.sub, email: who.email } });
    if (!got.ok) return;
    expect(got.refreshToken).toMatch(/^1\/\//);
    expect(pretend.calls()).toEqual([{ method: "POST", path: "https://oauth2.googleapis.com/token" }]);
  });

  it("PKCE: another verifier than the one the address was made with is refused", async () => {
    const pretend = createPretendDrive();
    const got = await exchangeCode(config, pretend.fetch, {
      code: codeFor(person("owner"), newVerifier()),
      verifier: newVerifier(),
    });
    expect(got).toEqual({ ok: false, reason: "refused" });
  });

  it("drive.file unticked on Google's screen: no connection", async () => {
    const pretend = createPretendDrive();
    const verifier = newVerifier();
    const code = codeFor(person("owner"), verifier, "openid https://www.googleapis.com/auth/userinfo.email");
    expect(await exchangeCode(config, pretend.fetch, { code, verifier })).toEqual({
      ok: false,
      reason: "no_drive_access",
    });
  });

  it("an ID token for another client, from another issuer, run out, or with no sub or email: refused", async () => {
    const verifier = newVerifier();
    const who = person("owner");
    const cases: Record<string, unknown>[] = [
      { aud: "another-client" },
      { iss: "https://evil.example.test" },
      { exp: Math.floor(Date.now() / 1000) - 10 },
      { sub: undefined },
      { email: undefined },
      { email: "has space@drive.test" },
    ];
    for (const change of cases) {
      const fake: typeof fetch = async () => {
        const claims = {
          iss: "https://accounts.google.com",
          aud: config.clientId,
          sub: who.sub,
          email: who.email,
          exp: Math.floor(Date.now() / 1000) + 600,
          ...change,
        };
        const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
        return Response.json({
          access_token: "ya29.x",
          refresh_token: "1//x",
          scope: SCOPES.join(" "),
          id_token: `${part({ alg: "RS256" })}.${part(claims)}.sig`,
        });
      };
      expect(await exchangeCode(config, fake, { code: "c", verifier })).toEqual({
        ok: false,
        reason: "bad_identity",
      });
    }
  });

  it("Google silent, or answering nonsense: no_answer, and nothing of Google's text in the answer", async () => {
    const quoted = "ya29.a0AfH6SMBsecret-looking-access-token";
    const silent: typeof fetch = async () => {
      throw new TypeError(`fetch failed for token ${quoted}`);
    };
    const html: typeof fetch = async () => new Response(`<html>${quoted}</html>`, { status: 502 });
    for (const f of [silent, html]) {
      const got = await exchangeCode(config, f, { code: "c", verifier: newVerifier() });
      expect(got).toEqual({ ok: false, reason: "no_answer" });
      expect(JSON.stringify(got)).not.toContain(quoted);
    }
  });
});

async function connected(pretend = createPretendDrive(), who = person("owner")) {
  const verifier = newVerifier();
  const got = await exchangeCode(config, pretend.fetch, { code: codeFor(who, verifier), verifier });
  if (!got.ok) throw new Error(got.reason);
  return { pretend, who, refreshToken: got.refreshToken, access: got.accessToken };
}

describe("a refresh token for an access token", () => {
  it("works; removed access is 'revoked'; an admin's block is 'blocked_by_admin'; silence is 'no_answer'", async () => {
    const { pretend, who, refreshToken } = await connected();
    expect(await accessToken(config, pretend.fetch, refreshToken)).toMatchObject({ ok: true });
    pretend.setFault("silent", true);
    expect(await accessToken(config, pretend.fetch, refreshToken)).toEqual({ ok: false, reason: "no_answer" });
    pretend.setFault("silent", false);
    pretend.block(who.sub);
    expect(await accessToken(config, pretend.fetch, refreshToken)).toEqual({ ok: false, reason: "blocked_by_admin" });
    pretend.block(who.sub, false);
    pretend.revoke(who.sub);
    expect(await accessToken(config, pretend.fetch, refreshToken)).toEqual({ ok: false, reason: "revoked" });
  });

  it("a new refresh token from Google is handed on", async () => {
    const { pretend, refreshToken } = await connected();
    pretend.setFault("rotateRefresh", 1);
    const got = await accessToken(config, pretend.fetch, refreshToken);
    expect(got.ok && got.newRefreshToken).toMatch(/^1\/\//);
    expect(got.ok && got.newRefreshToken).not.toBe(refreshToken);
  });

  it("a server error or an unknown refusal is no_answer: a token is only given up when Google says so", async () => {
    for (const status of [500, 503, 429, 400, 401]) {
      const odd: typeof fetch = async () => Response.json({ error: "something_new" }, { status });
      expect(await accessToken(config, odd, "1//x")).toEqual({ ok: false, reason: "no_answer" });
    }
  });
});

describe("Drive", () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

  it("a folder, a reserved id, a send in one request with that id, and what Drive then says about it", async () => {
    const { pretend, access } = await connected();
    const d = drive(pretend.fetch, access);
    const folder = await d.createFolder("Customer documents");
    expect(folder.ok).toBe(true);
    if (!folder.ok) return;
    const id = await d.reserveId();
    expect(id.ok).toBe(true);
    if (!id.ok) return;
    const sent = await d.upload({ id: id.value, name: "2026-12-24 passport", mime: "image/jpeg", folderId: folder.value, bytes, labels: { mw_file: "f1" } });
    expect(sent).toEqual({
      ok: true,
      value: {
        id: id.value,
        size: 8,
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        parents: [folder.value],
        trashed: false,
        mimeType: "image/jpeg",
      },
    });
    expect(await d.get(id.value)).toEqual(sent);
    const back = await d.download(id.value, 4_194_304);
    expect(back.ok && Buffer.from(back.value).equals(Buffer.from(bytes))).toBe(true);
  });

  it("a second send with the same id is answered 'conflict', and makes no second file", async () => {
    const { pretend, access, who } = await connected();
    const d = drive(pretend.fetch, access);
    const folder = await d.createFolder("F");
    const id = await d.reserveId();
    if (!folder.ok || !id.ok) throw new Error("setup");
    const send = () => d.upload({ id: id.value, name: "n", mime: "image/jpeg", folderId: folder.value, bytes, labels: {} });
    expect((await send()).ok).toBe(true);
    expect(await send()).toEqual({ ok: false, reason: "conflict" });
    expect(pretend.fileIds(who.sub).length).toBe(2);
  });

  it("not there, in the bin, full, silent, a lost answer and a removal", async () => {
    const { pretend, access, who } = await connected();
    const d = drive(pretend.fetch, access);
    const folder = await d.createFolder("F");
    const id = await d.reserveId();
    if (!folder.ok || !id.ok) throw new Error("setup");
    expect(await d.get("no-such-id")).toEqual({ ok: false, reason: "not_found" });

    pretend.fill(who.sub);
    const args = { id: id.value, name: "n", mime: "image/jpeg", folderId: folder.value, bytes, labels: {} };
    expect(await d.upload(args)).toEqual({ ok: false, reason: "full" });
    expect(await d.isFull()).toEqual({ ok: true, value: true });
    pretend.fill(who.sub, false);
    expect(await d.isFull()).toEqual({ ok: true, value: false });

    pretend.setFault("loseUploadAnswer", 1);
    expect(await d.upload(args)).toEqual({ ok: false, reason: "no_answer" });
    // Drive has it all the same.
    expect((await d.get(id.value)).ok).toBe(true);

    pretend.bin(folder.value);
    const binned = await d.get(id.value);
    expect(binned.ok && binned.value.trashed).toBe(true);
    pretend.bin(folder.value, false);

    pretend.setFault("silentRemoval", true);
    expect(await d.remove(id.value)).toEqual({ ok: false, reason: "no_answer" });
    expect((await d.get(id.value)).ok).toBe(true);
    pretend.setFault("silentRemoval", false);
    expect(await d.remove(id.value)).toEqual({ ok: true, value: null });
    expect(await d.remove(id.value)).toEqual({ ok: false, reason: "not_found" });

    pretend.revoke(who.sub);
    expect(await d.get(folder.value)).toEqual({ ok: false, reason: "unauthorized" });
  });

  it("an answer without 'trashed' does not say 'not in the bin' (the review of files-11, point 10)", async () => {
    const without: typeof fetch = async () => Response.json({ id: "x", size: "8", sha256Checksum: "ab", parents: ["f"], mimeType: "image/jpeg" });
    const got = await drive(without, "ya29.x").get("x");
    if (!got.ok) throw new Error(got.reason);
    expect(got.value.trashed).toBeNull();
    expect(saysAll(got.value)).toBe(false);
    expect(saysAll({ ...got.value, trashed: false })).toBe(true);
    expect(await askTopFolder(drive(without, "ya29.x"), "x")).toBe("unknown");
  });

  it("every call to Google is marked 'don't cache', and a failure carries a word of ours, never Google's text", async () => {
    const seen: RequestInit[] = [];
    const quoted = "1//04secret-looking-refresh-token";
    const spy: typeof fetch = async (_input, init) => {
      seen.push(init ?? {});
      return Response.json({ error: { message: `Invalid token ${quoted}`, errors: [{ reason: "weird" }] } }, { status: 400 });
    };
    const d = drive(spy, "ya29.x");
    const answers = [await d.get("x"), await d.reserveId(), await d.remove("x"), await d.createFolder("F"), await d.isFull(), await d.download("x", 1000)];
    for (const a of answers) {
      expect(a).toEqual({ ok: false, reason: "refused" });
      expect(JSON.stringify(a)).not.toContain(quoted);
    }
    expect(seen.length).toBe(6);
    for (const init of seen) expect(init.cache).toBe("no-store");
  });
});
