/**
 * The Team page's invitation links: the database's answers in words, the
 * link as it is sent, and the last day. A token is made at run time and is in
 * no test's name and no expect() that would print it.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import th from "../messages/th.json";
import { roles } from "./roles";
import {
  isHigherRole,
  joinLink,
  lastDayLabel,
  linkIsGone,
  makeErrorProblem,
  readList,
  readMade,
  readWithdrawn,
  type InvitationList,
} from "./team-invitations";
import { tokenInAddress } from "./join-address";

const SITE = "https://platform.example.test";
const token = randomBytes(32).toString("hex");
const id = randomUUID();

describe("the link", () => {
  it("has the token after the # and nowhere else, and /join reads it there", () => {
    const url = new URL(joinLink(SITE, token));
    expect(url.origin + url.pathname + url.search).toBe(
      `${SITE}/join?openExternalBrowser=1`,
    );
    expect(tokenInAddress(url) === token).toBe(true);
  });

  it.each([
    ["en", en],
    ["th", th],
  ] as const)("the %s message for LINE holds the whole link, on a line of its own", (locale, messages) => {
    const t = createTranslator({ locale, messages, namespace: "Team" });
    const link = joinLink(SITE, token);
    const message = t("invite.message", { shop: "Shop <1> {x}", link });
    expect(message.split("\n").at(-1) === link).toBe(true);
    expect(message.startsWith("Shop <1> {x}: ")).toBe(true);
  });

  it("the last day, in both languages", () => {
    expect(lastDayLabel("2026-12-28", "en")).toBe("Monday 28 December");
    expect(lastDayLabel("2026-12-28", "th")).toBe("วันจันทร์ที่ 28 ธันวาคม");
  });
});

describe("create_team_invitation()'s answer", () => {
  it("a link that was made", () => {
    const read = readMade(
      { ok: true, invitation_id: id, last_day: "2026-12-28", token, role: "staff" },
      SITE,
      "en",
    );
    if (!("made" in read)) throw new Error("not read as made");
    expect(read.made.link === joinLink(SITE, token)).toBe(true);
    expect([read.made.id, read.made.until]).toEqual([id, "Monday 28 December"]);
  });

  it.each([
    ["not_allowed", "errorNotAllowed"],
    ["role_not_allowed", "errorNotAllowed"],
    ["replaced_role_not_allowed", "errorNotAllowed"],
    ["note_too_long", "invite.noteTooLong"],
    ["limit_reached", "invite.limitReached"],
    ["replaced_not_found", "invite.notOpen"],
    ["replaced_not_open", "invite.notOpen"],
    ["no_default_location", "invite.noMainLocation"],
    ["toString", "errorGeneric"],
  ])("refused, %s: %s", (reason, problem) => {
    expect(readMade({ ok: false, reason }, SITE, "en")).toEqual({ problem });
  });

  it.each([[null], [{}], [{ ok: true, invitation_id: id }], ["text"]])(
    "one that can't be read (%#): a link may have been made",
    (data) => {
      expect(readMade(data, SITE, "en")).toEqual({ problem: "invite.maybeMade" });
    },
  );

  it.each([
    ["42501", "errorNotAllowed"],
    ["55P03", "errorGeneric"],
    ["57014", "errorGeneric"],
    ["40P01", "errorGeneric"],
    ["23503", "errorGeneric"],
    ["", "invite.maybeMade"],
    [undefined, "invite.maybeMade"],
    ["57P01", "invite.maybeMade"],
    ["08006", "invite.maybeMade"],
    ["PGRST001", "invite.maybeMade"],
  ])("an error with code %s: %s", (code, problem) => {
    expect(makeErrorProblem({ code, message: "x" })).toBe(problem);
  });
});

describe("the list and withdrawing", () => {
  it("open and used links; a blank note or name is none", () => {
    expect(
      readList(
        {
          ok: true,
          open: [
            { id, role: "driver", note: " ", last_day: "2026-12-28", can_withdraw: false, created_by: null },
          ],
          used: [{ id, role: "staff", note: "Somchai", used_by: null, used_at: "x" }],
        },
        "en",
      ),
    ).toEqual({
      open: [{ id, role: "driver", note: null, until: "Monday 28 December", canWithdraw: false }],
      used: [{ id, name: null, note: "Somchai" }],
    });
  });

  it("a refusal or anything unreadable is no list, never an empty one", () => {
    expect(readList({ ok: false, reason: "not_allowed" }, "en")).toBeNull();
    expect(readList([], "en")).toBeNull();
    expect(readList(null, "en")).toBeNull();
  });

  it.each([
    [{ ok: true }, { ok: true }],
    [{ ok: false, reason: "used", used_by: "Som" }, { usedBy: "Som" }],
    [{ ok: false, reason: "used", used_by: null }, { usedBy: null }],
    [{ ok: false, reason: "not_found" }, { problem: "errorNotAllowed" }],
    [{ ok: false, reason: "role_not_allowed" }, { problem: "errorNotAllowed" }],
    [null, { problem: "errorGeneric" }],
  ])("withdraw_team_invitation() %#", (data, answer) => {
    expect(readWithdrawn(data)).toEqual(answer);
  });
});

it("a higher role than the one shown: further up the Team page's order; the same one or off the team is not", () => {
  const higher = roles.flatMap((from) =>
    [...roles, null].filter((to) => isHigherRole(from, to)).map((to) => `${from}>${to}`),
  );
  expect(higher).toEqual([
    "manager>owner",
    "staff>owner", "staff>manager",
    "mechanic>owner", "mechanic>manager", "mechanic>staff",
    "driver>owner", "driver>manager", "driver>staff", "driver>mechanic",
  ]);
});

describe("a new link that is still shown", () => {
  const list = (...ids: string[]): InvitationList => ({
    open: ids.map((one) => ({ id: one, role: "staff", note: null, until: "", canWithdraw: true })),
    used: [],
  });

  it("goes once a list read after it was made doesn't have it among the open ones", () => {
    expect(linkIsGone(id, list(), list())).toBe(true);
    expect(linkIsGone(id, list(randomUUID()), null)).toBe(true);
    expect(linkIsGone(id, { ...list(), used: [{ id, name: "Som", note: null }] }, list())).toBe(true);
  });

  it("stays while it is open, while the list is the one from before it, and when the list can't be read", () => {
    const before = list();
    expect(linkIsGone(id, list(randomUUID(), id), before)).toBe(false);
    expect(linkIsGone(id, before, before)).toBe(false);
    expect(linkIsGone(id, null, before)).toBe(false);
  });
});
