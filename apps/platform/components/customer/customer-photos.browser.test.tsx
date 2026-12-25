/**
 * Photos of a customer's documents where a customer is new (file storage
 * part 4b), in a real browser: chosen on "Add customer" before saving and
 * sent after it, and on an order once the new customer is saved.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { jpeg, start, type Kit } from "../../tests/browser-kit";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ENTRY = `
  import { createElement as h, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { NextIntlClientProvider } from "next-intl";
  import en from "@/messages/en.json";
  import th from "@/messages/th.json";
  import { emptyCustomer } from "@/lib/customers";
  import { CustomerForm } from "@/components/customer/customer-form";
  import { CustomerPicker } from "@/components/order/customer-picker";
  import { RecordFiles } from "@/components/files/record-files";
  const Picker = (props) => {
    const [customer, setCustomer] = useState(props.customer ?? null);
    return h(CustomerPicker, { ...props, customer, onChange: setCustomer });
  };
  const kinds = { form: (p) => h(CustomerForm, { initial: emptyCustomer, countries: [], languages: [], ...p }), picker: (p) => h(Picker, p), files: (p) => h(RecordFiles, p) };
  let root;
  window.server = async (name, args) => {
    window.calls.push([name, args]);
    const answer = window.replies[name];
    return typeof answer === "function" ? answer(...args) : answer;
  };
  window.show = (kind, props, replies, locale = "en") => {
    root?.unmount();
    window.refreshed = 0; window.went = []; window.calls = []; window.replies = replies;
    root = createRoot(document.getElementById("app"));
    root.render(h(NextIntlClientProvider, { locale, messages: locale === "th" ? th : en, timeZone: "Asia/Bangkok" }, kinds[kind](props)));
  };
  window.isReady = true;
`;
type Win = {
  show(kind: string, props: object, replies: object, locale: string): void;
  went: string[];
  calls: [string, unknown[]][];
  refreshed: number;
};

let kit: Kit | null = null;
beforeAll(async () => {
  kit = await start(ENTRY, {
    "customers/actions": ["addCustomerDetails", "findDuplicates", "saveCustomer", "checkExisting", "findExisting", "customerPhotos"],
    "new-order/actions": ["addCustomer", "findCustomers"],
  });
  await kit?.open("phone");
}, 120_000);
afterAll(async () => kit?.stop());
beforeEach((context) => {
  if (!kit) return context.skip();
  kit.asked.length = 0;
  kit.answers = {};
  kit.hold(Promise.resolve());
});

const page = () => kit!.page;
const show = (kind: string, props: object, replies: object = {}, locale = "en") =>
  page().evaluate(
    ([k, p, r, l]) => (window as unknown as Win).show(k as string, p as object, r as object, l as string),
    [
      kind,
      { slug: "shop-a", ...props },
      { findExisting: [], checkExisting: { ok: true, rows: [] }, findDuplicates: { ok: true, rows: [] }, ...replies },
      locale,
    ] as const,
  );
const win = <K extends "went" | "calls" | "refreshed">(key: K) =>
  page().evaluate((k) => (window as unknown as Win)[k as "went"], key) as unknown as Promise<Win[K]>;
const calls = async (name: string) => (await win("calls")).filter(([n]) => n === name).map(([, args]) => args);
const on = { photos: { connected: true, mayConnect: false } };
const sent = () => kit!.asked.filter((a) => a.path === "/api/files");
const part = (body: string, name: string) => body.match(new RegExp(`name="${name}"\r\n\r\n([^\r]*)\r\n`))?.[1];

describe("the two buttons", () => {
  const files = { recordKind: "customer", recordId: ID, files: [], connected: true, mayConnect: false };

  it("on a phone: 'Take photo' opens the camera, 'Choose from phone' the pictures and PDFs", async () => {
    await show("files", files);
    const take = page().getByLabel("Take photo");
    expect(await take.getAttribute("capture")).toBe("environment");
    expect(await take.getAttribute("accept")).toBe("image/*");
    const choose = page().getByLabel("Choose from phone");
    expect(await choose.getAttribute("capture")).toBeNull();
    expect(await choose.getAttribute("accept")).toContain("application/pdf");
    kit!.answers["/api/files"] = { status: 200, body: { ok: true, fileId: OTHER } };
    await take.setInputFiles(await jpeg(page()));
    await expect.poll(() => win("refreshed")).toBe(1);
    expect(sent()).toHaveLength(1);
    await show("files", files, {}, "th");
    await page().getByLabel("ถ่ายรูป").waitFor({ state: "attached" });
    await page().getByLabel("เลือกจากโทรศัพท์").waitFor({ state: "attached" });
  });

  it("on a computer: 'Choose a file' only", async () => {
    const phone = page();
    try {
      await kit!.open("computer");
      await show("files", files);
      await page().getByLabel("Choose a file").waitFor({ state: "attached" });
      expect(await page().locator('input[type="file"]').count()).toBe(1);
      expect(await page().getByText("Take photo").count()).toBe(0);
    } finally {
      kit!.page = phone;
    }
  });
});

describe("Add customer: photos chosen before saving", () => {
  const choose = async (kind: string, width?: number) => {
    await page().getByLabel("Kind of document").selectOption({ label: kind });
    await page().getByLabel("Choose from phone").setInputFiles(await jpeg(page(), `${kind}.jpg`, width));
    await page().getByRole("listitem").getByText(kind, { exact: true }).waitFor();
  };
  const saves = { saveCustomer: { ok: true, id: ID } };

  it("nothing is sent before Save; then the customer first, each photo after it, then their page", async () => {
    await show("form", on, saves);
    await choose("Passport", 300);
    await choose("Visa", 310);
    expect(kit!.asked).toEqual([]);
    expect(await calls("saveCustomer")).toEqual([]);
    kit!.answers["/api/files"] = { status: 200, body: { ok: true, fileId: OTHER } };
    let letGo = () => {};
    kit!.hold(new Promise((done) => (letGo = done)));
    await page().getByLabel("Name", { exact: true }).fill("Made Up");
    await page().getByRole("button", { name: "Save customer" }).click();
    await page().getByText("Customer saved. Sending photo 1 of 2…").waitFor();
    expect(await win("went")).toEqual([]);
    letGo();
    await expect.poll(() => win("went")).toEqual([`/shop-a/customers/${ID}`]);
    expect(sent().map((a) => [part(a.body, "recordId"), part(a.body, "fileType")])).toEqual([[ID, "passport"], [ID, "visa"]]);
    expect(await calls("saveCustomer")).toHaveLength(1);
  });

  it("a photo taken off the list is not sent", async () => {
    await show("form", on, saves);
    await choose("Passport");
    await page().getByRole("button", { name: "Remove Passport" }).click();
    expect(await page().getByRole("listitem").count()).toBe(0);
    await page().getByLabel("Name", { exact: true }).fill("Made Up");
    await page().getByRole("button", { name: "Save customer" }).click();
    await expect.poll(() => win("went")).toHaveLength(1);
    expect(kit!.asked).toEqual([]);
  });

  it("the save is refused: nothing is sent, and the photo still waits", async () => {
    await show("form", on, { saveCustomer: { ok: false, reason: "try_again" } });
    await choose("Passport");
    await page().getByLabel("Name", { exact: true }).fill("Made Up");
    await page().getByRole("button", { name: "Save customer" }).click();
    await page().getByTestId("customer-refusal").waitFor();
    expect(kit!.asked).toEqual([]);
    expect(await page().getByRole("listitem").count()).toBe(1);
  });

  it("one that doesn't arrive: the customer is saved, which photo and why, and the way to their page; no second save", async () => {
    await show("form", on, saves);
    await choose("Passport", 300);
    await choose("Visa", 310);
    kit!.answers["/api/files"] = [
      { status: 409, body: { ok: false, reason: "drive_full" } },
      { status: 503, body: { ok: false, reason: "no_answer", fileId: OTHER, checking: true } },
    ];
    await page().getByLabel("Name", { exact: true }).fill("Made Up");
    await page().getByRole("button", { name: "Save customer" }).click();
    const alert = page().getByRole("alert");
    await alert.getByText("The customer is saved, but 1 photo didn't arrive. Add it again on their page.").waitFor();
    await alert.getByText("Passport: The shop's Google Drive is full.").waitFor();
    // Still being checked is not "didn't arrive".
    expect(await alert.getByText("Visa").count()).toBe(0);
    expect(await page().getByRole("link", { name: "Open the customer" }).getAttribute("href")).toBe(`/shop-a/customers/${ID}`);
    expect(await page().getByRole("button", { name: "Save customer" }).count()).toBe(0);
    expect(await win("went")).toEqual([]);
  });

  it("not a photo: said when it is chosen, before anything is saved", async () => {
    await show("form", on, saves);
    await page().getByLabel("Choose from phone").setInputFiles({ name: "a.jpg", mimeType: "image/jpeg", buffer: Buffer.from("<html>") });
    await page().getByRole("alert").getByText("That is not a photo or a PDF.").waitFor();
    expect(await page().getByRole("listitem").count()).toBe(0);
  });

  it("they are a customer already: 'use and add these details' names the photos and sends them there", async () => {
    const row = {
      id: OTHER, name: "Anna Test", phone: "+66812345678", email: null, doNotRent: false, reason: null,
      archived: false, matches: ["phone"], updatedAt: "2026-12-22T03:00:00.123456+00:00", empty: [],
    };
    await show("form", on, { findExisting: [row], checkExisting: { ok: true, rows: [row] } });
    await choose("Passport");
    await page().getByLabel("Phone", { exact: true }).fill("+66812345678");
    await page().getByTestId("will-be-added").getByText("1 photo").waitFor();
    kit!.answers["/api/files"] = { status: 200, body: { ok: true, fileId: ID } };
    await page().waitForTimeout(700);
    await page().getByRole("button", { name: "Use Anna Test and add these details" }).click();
    await expect.poll(() => win("went")).toEqual([`/shop-a/customers/${OTHER}`]);
    expect(sent().map((a) => part(a.body, "recordId"))).toEqual([OTHER]);
    expect(await calls("addCustomerDetails")).toEqual([]);
  });

  it("no Drive: one line instead of the buttons; switched off: nothing", async () => {
    await show("form", { photos: { connected: false, mayConnect: true } });
    await page().getByRole("link", { name: "Connect Google Drive in Settings to add photos." }).waitFor();
    expect(await page().locator('input[type="file"]').count()).toBe(0);
    await show("form", {});
    await page().getByLabel("Name", { exact: true }).waitFor();
    expect(await page().getByText("Documents").count()).toBe(0);
    expect(await page().getByText("Google Drive").count()).toBe(0);
  });
});

describe("on an order", () => {
  const added = { id: ID, name: "Made Up", phone: null, email: null, doNotRent: false, reason: null };
  const field = { files: [], connected: true, mayConnect: false };
  const add = async () => {
    await page().getByRole("button", { name: /new customer/i }).click();
    await page().getByLabel("Name", { exact: true }).fill("Made Up");
    await page().getByRole("button", { name: "Save", exact: false }).first().click();
    await page().getByTestId("new-customer").waitFor();
  };

  it("the same field once the new customer is saved; after a photo the list is read again, the order isn't", async () => {
    await show("picker", {}, { addCustomer: { ok: true, customer: added }, customerPhotos: field });
    expect(await page().locator('input[type="file"]').count()).toBe(0);
    await add();
    kit!.answers["/api/files"] = { status: 200, body: { ok: true, fileId: OTHER } };
    await page().getByLabel("Take photo").setInputFiles(await jpeg(page()));
    await expect.poll(async () => (await calls("customerPhotos")).length).toBe(2);
    expect(await calls("customerPhotos")).toEqual([["shop-a", ID], ["shop-a", ID]]);
    expect(part(sent()[0].body, "recordId")).toBe(ID);
    expect(await win("refreshed")).toBe(0);
  });

  it("not for a customer who was there already, and nothing while file storage is off", async () => {
    await show("picker", { customer: added }, { customerPhotos: field });
    await page().getByTestId("new-customer").waitFor();
    expect(await calls("customerPhotos")).toEqual([]);
    await show("picker", {}, { addCustomer: { ok: true, customer: added }, customerPhotos: null });
    await add();
    await expect.poll(async () => (await calls("customerPhotos")).length).toBe(1);
    expect(await page().getByText("Documents").count()).toBe(0);
    expect(await page().locator('input[type="file"]').count()).toBe(0);
  });
});
