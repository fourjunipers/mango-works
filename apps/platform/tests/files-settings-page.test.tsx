/**
 * Settings, File storage: what the page itself shows (the review of files-11,
 * 24 Dec 2026, points 2, 6, 7 and 8). The page is rendered as it is, with the
 * real words; only the database's answers are made up.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import th from "../messages/th.json";

const said = vi.hoisted(() => ({
  locale: "en" as "en" | "th",
  role: "owner",
  status: {} as unknown,
  toDelete: {} as unknown,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  useRouter: () => ({ refresh() {} }),
}));
vi.mock("next-intl/server", () => ({
  getLocale: async () => said.locale,
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: said.locale, messages: (said.locale === "th" ? th : en) as never, namespace: namespace as never }),
}));
vi.mock("@/lib/access", () => ({
  requireArea: async () => ({ membership: { role: said.role, tenant: { id: "t", slug: "shop", timezone: "Asia/Tokyo" } } }),
}));
vi.mock("@/lib/files/config", () => ({ filesConfig: () => ({ siteUrl: "https://site.test" }) }));
vi.mock("@/lib/files/requests", () => ({ memberDb: async () => ({}) }));
vi.mock("@/lib/files/storage-page", () => ({ driveStatus: async () => said.status }));
vi.mock("@/lib/files/delete", () => ({ filesStillToDelete: async () => said.toDelete }));

const { default: Page } = await import("../app/[tenant]/settings/files/page");

const connected = {
  ok: true, full: true, state: "connected", accountEmail: "shop@drive.test", connectedAt: "2026-12-20T03:00:00Z",
  disconnectedAt: null, disconnectedReason: null, problem: null, checkedAt: null, filesExist: true,
};
const disconnected = { ...connected, state: "disconnected", disconnectedAt: "2026-12-23T03:00:00Z", disconnectedReason: "revoked" };
const waiting = (problem: string | null) => ({
  ok: true,
  files: [{
    id: "f", recordKind: "customer", recordId: "c", fileType: "passport", reason: "by_hand",
    deletedAt: "2026-12-23T03:00:00Z", deletedBy: null, problem,
  }],
});
async function shown(files?: string) {
  const page = await Page({
    params: Promise.resolve({ tenant: "shop" }),
    searchParams: Promise.resolve(files ? { files } : {}),
  } as never);
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale={said.locale} messages={(said.locale === "th" ? th : en) as never} timeZone="Asia/Tokyo">
      {page}
    </NextIntlClientProvider>,
  );
  return html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ");
}
const NONE = en.Files.toDelete.none;
const MYSELF = en.Files.toDelete.gone;

beforeEach(() => {
  Object.assign(said, { locale: "en", role: "owner", status: connected, toDelete: { ok: true, files: [] } });
});

describe("before the trip to Google", () => {
  it.each(["en", "th"] as const)("%s: under Connect the owner reads which box to tick; nobody else, and not once connected", async (locale) => {
    const line = { en, th }[locale].Files.drive.tickBox;
    said.locale = locale;
    said.status = disconnected;
    expect(await shown()).toContain(line);
    said.role = "manager";
    expect(await shown()).not.toContain(line);
    Object.assign(said, { role: "owner", status: connected });
    expect(await shown()).not.toContain(line);
  });
});

describe("what could not be read is said, never made up (point 2)", () => {
  it("the list could not be read: that is said, not 'Nothing is waiting to be deleted'", async () => {
    said.toDelete = { ok: false, reason: "failed" };
    const text = await shown();
    expect(text).toContain("The list couldn't be read. Refresh the page.");
    expect(text).not.toContain(NONE);
    said.locale = "th";
    expect(await shown()).not.toContain(th.Files.toDelete.none);
  });

  it("an empty list still says so", async () => {
    expect(await shown()).toContain(NONE);
  });

  it("the connection could not be read: the page is there and says so, with no button that needs to know it", async () => {
    said.status = { ok: false, reason: "failed" };
    said.toDelete = waiting(null);
    const text = await shown();
    expect(text).toContain("The connection couldn't be read. Refresh the page.");
    expect(text).toContain("Passport");
    for (const wrong of [en.Files.drive.none, en.Files.drive.connect, en.Files.check.intro, en.Files.disconnect.button])
      expect(text).not.toContain(wrong);
  });

  it("somebody the database refuses still finds no such page", async () => {
    said.status = { ok: false, reason: "not_allowed" };
    await expect(shown()).rejects.toThrow("NOT_FOUND");
    said.status = { ok: true, full: false, connected: true };
    await expect(shown()).rejects.toThrow("NOT_FOUND");
  });
});

describe("'Google Drive is connected.' (point 6)", () => {
  it("only when the status says so: the address alone is not believed", async () => {
    expect(await shown("connected")).toContain(en.Files.returned.connected);
    for (const status of [disconnected, { ...connected, state: "none" }, { ok: false, reason: "failed" }]) {
      said.status = status;
      expect(await shown("connected")).not.toContain(en.Files.returned.connected);
    }
  });

  it("the return that wants a fresh sign-in is said in words (point 5)", async () => {
    said.status = disconnected;
    expect(await shown("sign_in_again")).toContain(
      "Google Drive was not connected. Your sign-in has ended. Sign in again.",
    );
  });
});

describe("a sign-in that is wanted again", () => {
  it("the words promise no more than is checked, in both languages", () => {
    expect(en.Files.problem.sign_in_again).toBe("Your sign-in has ended. Sign in again.");
    expect(th.Files.problem.sign_in_again).toBe("การลงชื่อเข้าใช้ของคุณสิ้นสุดแล้ว กรุณาลงชื่อเข้าใช้อีกครั้ง");
    for (const words of [en, th]) expect(words.Files.returned.sign_in_again).toContain(words.Files.problem.sign_in_again);
  });
});

describe("a file that waits (points 7 and 8)", () => {
  it.each([null, "no_answer", "refused", "folder_unreadable", "just_sent", "no_drive"])(
    "in a disconnected shop (%s): it waits for the connection, and nothing promises a try every hour or in a few minutes",
    async (problem) => {
      said.status = disconnected;
      said.toDelete = waiting(problem);
      const text = await shown();
      expect(text).toContain(en.Files.toDelete.problem.no_drive);
      expect(text).not.toMatch(/every hour|It is tried again|in a few minutes/);
      expect(text).toContain(MYSELF);
    },
  );

  it("in a connected shop it still says when it is tried", async () => {
    said.toDelete = waiting(null);
    expect(await shown()).toContain(en.Files.toDelete.problem.waiting);
  });

  it.each([null, "just_sent", "no_answer", "folder_unreadable"])(
    "connected, and we delete it ourselves (%s): no 'I deleted it in Drive myself'",
    async (problem) => {
      said.toDelete = waiting(problem);
      expect(await shown()).not.toContain(` ${MYSELF} `);
    },
  );

  it.each(["top_folder_gone", "refused", "no_drive"])("we can't delete it ourselves (%s): the button is there", async (problem) => {
    said.toDelete = waiting(problem);
    expect(await shown()).toContain(` ${MYSELF} `);
  });

  it("a folder we can't see any more: disconnected or not, the words say what to do", async () => {
    said.toDelete = waiting("top_folder_gone");
    for (const status of [connected, disconnected]) {
      said.status = status;
      const text = await shown();
      expect(text).toContain("We can't see this file any more");
      expect(text).toContain("or that folder was deleted");
    }
  });
});
