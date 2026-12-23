/**
 * The invitation page's rules (lib/join.ts): what a token looks like, its
 * cookie, how the database's answers are read, and which words each refusal
 * gets. Tokens are made here, never written down.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  isJoinToken,
  joinCookie,
  joinCookieOptions,
  joinErrorProblem,
  readAnswer,
} from "./join";
import { providerAnswerInAddress, tokenInAddress } from "./join-address";

const token = randomBytes(32).toString("hex");
const id = "a0000000-0000-4000-8000-000000000001";
const me = { user_id: id, you: "Somchai" };

describe("a token", () => {
  it("is 64 lower-case hex characters and nothing else", () => {
    expect(isJoinToken(token)).toBe(true);
    const others: unknown[] = [
      "", token.slice(1), `${token}0`, ` ${token}`, `${token}\n`,
      `g${token.slice(1)}`, `A${token.slice(1)}`, null, undefined, 64, [token],
    ];
    // Never the value itself: a failure would print it.
    others.forEach((other, i) => expect(isJoinToken(other), `case ${i}`).toBe(false));
  });
});

describe("reading the address", () => {
  it("takes what stands after the #, and nothing from the path or the query", () => {
    expect(tokenInAddress({ hash: `#${token}` }) === token).toBe(true);
    expect(tokenInAddress({ hash: "#cut-short" })).toBe("cut-short");
    expect(tokenInAddress({ hash: "#" })).toBeNull();
    expect(tokenInAddress({ hash: "" })).toBeNull();
    const query = { hash: "", search: `?t=${token}`, pathname: `/join/${token}` };
    expect(tokenInAddress(query) === null).toBe(true);
  });

  it.each([
    "#error=access_denied&error_code=user_banned&error_description=No&sb=",
    "#sb=", "#_=_", "#access_token=x", "#error_code=x",
  ])("%s is a sign-in provider's answer, never a link", (hash) => {
    expect(providerAnswerInAddress({ hash })).toBe(true);
    expect(tokenInAddress({ hash })).toBeNull();
  });

  it("a link, whole, cut short or with something added, is a link; nothing is neither", () => {
    const links = [token, token.slice(0, 9), token.slice(1), `${token}&a=b`, `${token}?a=b`, `${token})`];
    links.forEach((text, i) => {
      expect(providerAnswerInAddress({ hash: `#${text}` }), `case ${i}`).toBe(false);
      expect(tokenInAddress({ hash: `#${text}` }) === text, `case ${i}`).toBe(true);
    });
    expect(providerAnswerInAddress({ hash: "" })).toBe(false);
    expect(providerAnswerInAddress({ hash: "#" })).toBe(false);
  });
});

describe("the cookie", () => {
  it("is mw-join-token, for /join alone, one hour, not readable by scripts", () => {
    expect(joinCookie).toBe("mw-join-token");
    expect(joinCookieOptions("https")).toEqual({
      path: "/join",
      maxAge: 3600,
      httpOnly: true,
      sameSite: "lax",
      secure: true,
    });
  });

  it.each([
    ["https", true],
    ["https,http", true],
    ["http", false],
    ["http, https", false],
    // Unknown: the safe side.
    [null, true],
    ["", true],
  ])("came over %j: secure is %s", (proto, secure) =>
    expect(joinCookieOptions(proto).secure).toBe(secure),
  );
});

describe("the database's answer", () => {
  it("an open invitation", () => {
    expect(
      readAnswer({
        ...me, state: "open", invitation_id: id, shop: "BSR", role: "staff", last_day: "2026-12-28",
      }),
    ).toEqual({ state: "open", userId: id, you: "Somchai", invitationId: id, shop: "BSR", role: "staff" });
  });

  it.each(["already_member", "joined"])("%s: the shop and its address", (state) => {
    expect(readAnswer({ state, shop: "BSR", slug: "bsr", role: "staff" })).toEqual({
      state, you: null, shop: "BSR", slug: "bsr",
    });
  });

  it.each(["not_allowed", "changed", "expired", "used"])("%s as it is", (state) =>
    expect(readAnswer({ ...me, state })).toEqual({ state, you: "Somchai" }),
  );

  it.each(["not_found", "withdrawn", "dead"])("%s: no longer works, no reason given", (state) =>
    expect(readAnswer({ ...me, state })).toEqual({ state: "no_longer", you: "Somchai" }),
  );

  it.each([
    ["nothing", null],
    ["a new state", { state: "paused" }],
    ["open, with no invitation", { ...me, state: "open", shop: "BSR", role: "staff" }],
    ["open, for a role there is none of", { ...me, state: "open", invitation_id: id, shop: "BSR", role: "king" }],
    ["joined, with no address", { state: "joined", shop: "BSR" }],
  ])("%s: not read, so never shown as good", (_, data) => expect(readAnswer(data)).toBeNull());
});

describe("a database error", () => {
  it.each([
    ["42501", "user_disabled", "cannotJoin"],
    ["42501", "permission denied for function accept_team_invitation", "notAllowed"],
    // The words alone are never enough.
    ["P0001", "user_disabled", "generic"],
    ["55P03", "canceling statement due to lock timeout", "generic"],
    ["57014", "canceling statement due to statement timeout", "generic"],
    ["40P01", "deadlock detected", "generic"],
    ["23503", "violates foreign key constraint", "generic"],
    ["", "fetch failed", "generic"],
  ])("%s %s: %s", (code, message, problem) =>
    expect(joinErrorProblem({ code, message })).toBe(problem),
  );
});
