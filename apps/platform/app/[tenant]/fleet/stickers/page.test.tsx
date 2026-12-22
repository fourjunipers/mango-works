/**
 * The sticker screens draw a code only when the site's own address is known
 * (lib/qr.ts, siteOrigin): the sticker sheet, and the sticker panel on a
 * vehicle's page. Rendered to HTML (react-dom/server).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";

const TOKEN = "0123456789abcdef0123456789abcdef";
const request = vi.hoisted(() => ({ host: "" }));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: request.host }),
}));
vi.mock("@/lib/access", () => ({
  requireArea: async () => ({ membership: { tenant: { id: "t1" } } }),
}));
vi.mock("@/lib/fleet-data", () => ({
  getFleet: async () => [
    {
      id: "p1",
      name: "Honda Click 125",
      units: [
        {
          id: "u1",
          product_id: "p1",
          status: "available",
          plate: "1AB-1234",
          model_year: 2024,
          qr_token: TOKEN,
          created_at: "2026-12-01T00:00:00Z",
        },
      ],
    },
  ],
}));
vi.mock("@/lib/model-options", () => ({ shopModelOptions: () => [] }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: "en",
      messages: en,
      namespace: namespace as never,
    }),
}));

const { default: StickersPage } = await import("./page");
const { UnitSticker } = await import("@/components/fleet/unit-sticker");

const html = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
const sheet = async () =>
  html(
    await StickersPage({
      params: Promise.resolve({ tenant: "bsr" }),
      searchParams: Promise.resolve({}),
    } as never),
  );
const panel = async () =>
  html(
    await UnitSticker({
      token: TOKEN,
      printHref: "/bsr/fleet/stickers?unit=u1",
    }),
  );

const MESSAGE =
  "Stickers can&#x27;t be printed here: this site&#x27;s address isn&#x27;t set.";

beforeEach(() => {
  vi.stubEnv("MW_SITE_URL", "");
  request.host = "platform.example.test";
});
afterEach(() => vi.unstubAllEnvs());

describe("no address", () => {
  it("the sheet: the message, no code and no Print button", async () => {
    const page = await sheet();
    expect(page).toContain(MESSAGE);
    expect(page).not.toContain("sticker-sheet");
    expect(page).not.toContain('shape-rendering="crispEdges"');
    expect(page).not.toContain('type="checkbox"');
  });

  it("a vehicle's panel: the message, no code, no link", async () => {
    const page = await panel();
    expect(page).toContain(MESSAGE);
    expect(page).not.toContain("<svg");
    expect(page).not.toContain("href=");
  });
});

describe("the address set", () => {
  beforeEach(() => vi.stubEnv("MW_SITE_URL", "https://platform.example.test"));

  it("the sheet draws the vehicle's code", async () => {
    const page = await sheet();
    expect(page).toContain("sticker-sheet");
    expect(page).toContain("1AB-1234");
    expect(page).toContain('shape-rendering="crispEdges"');
    expect(page).not.toContain(MESSAGE);
  });

  it("a vehicle's panel: the code links to the same address, and Print", async () => {
    const page = await panel();
    expect(page).toContain(`href="https://platform.example.test/q/${TOKEN}"`);
    expect(page).toContain('shape-rendering="crispEdges"');
    expect(page).toContain('href="/bsr/fleet/stickers?unit=u1"');
  });
});

it("the message is in both languages", () => {
  for (const messages of [en, th])
    expect(
      (messages.Fleet.sticker as Record<string, string>).noAddress,
    ).toBeTruthy();
  expect((th.Fleet.sticker as Record<string, string>).noAddress).not.toBe(
    (en.Fleet.sticker as Record<string, string>).noAddress,
  );
});
