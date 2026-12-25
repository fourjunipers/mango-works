/**
 * The customer's form, the order's customer picker and the photo field in a
 * real browser (tests/browser-kit.ts), with made-up answers of our server:
 * what customer-photos, passport-number and merge-number (.browser.test.tsx)
 * share.
 */
import { afterAll, beforeAll, beforeEach, vi } from "vitest";
import { start, type Kit } from "./browser-kit";

// Their own limit: a real browser, a click at a time.
vi.setConfig({ testTimeout: 30_000 });

export const ID = "11111111-1111-4111-8111-111111111111";
export const OTHER = "22222222-2222-4222-8222-222222222222";
const ENTRY = `
  import { createElement as h, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { NextIntlClientProvider } from "next-intl";
  import en from "@/messages/en.json";
  import th from "@/messages/th.json";
  import { emptyCustomer } from "@/lib/customers";
  import { CustomerForm } from "@/components/customer/customer-form";
  import { MergeScreen } from "@/components/customer/merge-screen";
  import { CustomerPicker } from "@/components/order/customer-picker";
  import { RecordFiles } from "@/components/files/record-files";
  const Picker = (props) => {
    const [customer, setCustomer] = useState(props.customer ?? null);
    return h(CustomerPicker, { ...props, customer, onChange: setCustomer });
  };
  const kinds = { form: (p) => h(CustomerForm, { initial: emptyCustomer, countries: [], languages: [], ...p }), picker: (p) => h(Picker, p), files: (p) => h(RecordFiles, p), merge: (p) => h(MergeScreen, p) };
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

export let kit: Kit | null = null;
beforeAll(async () => {
  kit = await start(ENTRY, {
    "customers/actions": ["addCustomerDetails", "findDuplicates", "saveCustomer", "checkExisting", "findExisting", "customerPhotos", "mergeCustomers"],
    "new-order/actions": ["addCustomer", "findCustomers"],
  });
  await kit?.open("phone");
}, 120_000);
// Closing a browser takes long on a busy computer.
afterAll(async () => kit?.stop(), 60_000);
beforeEach((context) => {
  if (!kit) return context.skip();
  kit.asked.length = 0;
  kit.answers = {};
  kit.hold(Promise.resolve());
});

export const page = () => kit!.page;
export const show = (kind: string, props: object, replies: object = {}, locale = "en") =>
  page().evaluate(
    ([k, p, r, l]) => (window as unknown as Win).show(k as string, p as object, r as object, l as string),
    [
      kind,
      { slug: "shop-a", ...props },
      { findExisting: [], checkExisting: { ok: true, rows: [] }, findDuplicates: { ok: true, rows: [] }, ...replies },
      locale,
    ] as const,
  );
export const win = <K extends "went" | "calls" | "refreshed">(key: K) =>
  page().evaluate((k) => (window as unknown as Win)[k as "went"], key) as unknown as Promise<Win[K]>;
export const calls = async (name: string) => (await win("calls")).filter(([n]) => n === name).map(([, args]) => args);
export const on = { photos: { connected: true, mayConnect: false } };
export const sent = () => kit!.asked.filter((a) => a.path === "/api/files");
export const part = (body: string, name: string) => body.match(new RegExp(`name="${name}"\r\n\r\n([^\r]*)\r\n`))?.[1];

