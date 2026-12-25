/**
 * File storage part 3, the screens: rules that can be read off the words
 * and the pages' own source. What a browser shows is checked in the built
 * app (packages/db/built/platform-files.built.test.mts).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import th from "../messages/th.json";

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");
const code = (path: string) => read(path).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
type Words = { [key: string]: string | Words };
const flat = (words: Words, prefix = ""): [string, string][] =>
  Object.entries(words).flatMap(([key, value]) =>
    typeof value === "string" ? [[`${prefix}${key}`, value] as [string, string]] : flat(value, `${prefix}${key}.`),
  );
const filesEn = flat((en as unknown as { Files: Words }).Files);
const filesTh = flat((th as unknown as { Files: Words }).Files);

describe("the words of file storage", () => {
  it("are there in both languages", () => {
    expect(filesEn.length).toBeGreaterThan(60);
    expect(filesTh.map(([key]) => key)).toEqual(filesEn.map(([key]) => key));
    expect((en as unknown as { Settings: { nav: Words } }).Settings.nav.files).toBe("File storage");
    expect((th as unknown as { Settings: { nav: Words } }).Settings.nav.files).toBeTruthy();
  });

  it("have no em dash and no en dash", () => {
    for (const [key, value] of [...filesEn, ...filesTh]) expect(value, key).not.toMatch(/[\u2013\u2014]/);
  });

  it("offer no 'Try again': a photo that didn't arrive says to refresh the page", () => {
    expect(Object.fromEntries(filesEn)["photos.failed"]).toBe("This photo didn't arrive. Refresh the page and add it again.");
    for (const [key, value] of filesEn) {
      expect(value, key).not.toMatch(/try again/i);
      expect(key).not.toMatch(/retry|tryAgain/i);
    }
  });

  it("for a file we can no longer see, say what happened and what to do, naming the button", () => {
    for (const words of [Object.fromEntries(filesEn), Object.fromEntries(filesTh)]) {
      const text = words["toDelete.problem.top_folder_gone"];
      expect(text).toContain(words["toDelete.gone"]);
      expect(text).toContain("{folder}");
      expect(text).toContain("Google Drive");
      expect(text.length).toBeGreaterThan(200);
    }
  });

  it("name no receipt, job or vehicle: file storage is for customers' documents (Mark, 24 Dec 2026)", () => {
    for (const [key, value] of filesEn) expect(`${key} ${value}`, key).not.toMatch(/receipt|\bjobs?\b|vehicle/i);
    for (const [key, value] of filesTh) expect(value, key).not.toMatch(/ใบเสร็จ|งานซ่อม/);
  });

  it("the Thai is Thai", () => {
    const thai = /[\u0e00-\u0e7f]/;
    for (const [key, value] of filesTh) if (key !== "drive.title") expect(value, key).toMatch(thai);
  });
});

/** The photo field: the list, the two buttons, and the photos that wait for a new customer. */
const fieldFiles = ["record-files", "photo-buttons", "waiting-photos"].map((name) => `components/files/${name}.tsx`);

describe("Settings, File storage", () => {
  const page = code("app/[tenant]/settings/files/page.tsx");
  const buttons = code("app/[tenant]/settings/files/storage-actions.tsx");

  it("is not there while a setting is missing, and is in the menu only while it is on", () => {
    expect(page).toMatch(/if \(!filesConfig\(\)\) notFound\(\);/);
    const layout = code("app/[tenant]/settings/layout.tsx");
    expect(layout).toMatch(/settingsSectionsFor\(membership\.role, \{\s*files: filesConfig\(\) !== null,?\s*\}\)/);
  });

  it("only the owner is given Connect and Disconnect", () => {
    expect(page).toMatch(/const owner = role === "owner";/);
    for (const control of ["<ConnectDrive", "<DisconnectDrive"]) {
      const at = page.indexOf(control);
      expect(at, control).toBeGreaterThan(0);
      // Each stands inside a branch that asks for the owner: the nearest
      // condition before it names the owner, and is not closed before it.
      const before = page.slice(0, at);
      const asked = Math.max(before.lastIndexOf("{owner && "), before.lastIndexOf("(owner ? ("));
      expect(asked, control).toBeGreaterThan(0);
      const between = before.slice(asked);
      expect(between, control).not.toMatch(/\n {8}\)\}|\) : \(/);
    }
  });

  it("says before the press what stops working and what stays in the shop's Drive", () => {
    const press = page.indexOf("<DisconnectDrive");
    for (const key of ["disconnect.before", "disconnect.stops1", "disconnect.stops2", "disconnect.stays1", "disconnect.stays2", "disconnect.stays3"]) {
      const at = page.indexOf(`t("${key}")`);
      expect(at, key).toBeGreaterThan(0);
      expect(at, key).toBeLessThan(press);
    }
    // And once more in the question the press asks.
    expect(buttons).toMatch(/window\.confirm\(t\("question"\)\)/);
  });

  it("uses no link of Next's own, which may load a page in advance: an opening is logged", () => {
    for (const source of [page, buttons, ...fieldFiles.map(code)]) expect(source).not.toMatch(/from "next\/link"/);
  });

  it("every button and link is 44 px high", () => {
    for (const source of [buttons, fieldFiles.map(code).join("\n")]) {
      const controls = [...source.matchAll(/<(Button|a|label)\b[^>]*>/g)].map((m) => m[0]);
      expect(controls.length).toBeGreaterThan(2);
      for (const control of controls) expect(control).toMatch(/\bh-11\b|underline/);
    }
  });
});

describe("a record's files (components/files/record-files.tsx)", () => {
  const field = code("components/files/record-files.tsx");
  const send = code("components/files/send-photo.ts");

  it("the field stands in no form: a photo that fails takes no typed text with it", () => {
    expect(field).not.toMatch(/<form\b|ActionForm|useActionState/);
    expect(send).toMatch(/fetch\("\/api\/files", \{ method: "POST", body: form \}\)/);
  });

  it("a photo is shrunk and redrawn in the browser before it is sent", () => {
    // One place sends, and takes only what readyPhoto() made.
    expect(send).toMatch(/export async function readyPhoto\([\s\S]*?shrinkPhoto\(/);
    expect(send).toMatch(/photo: ReadyPhoto,\n\): Promise<PhotoSent>/);
    for (const source of fieldFiles.map(code)) {
      expect(source).not.toMatch(/fetch\("\/api\/files"|shrinkPhoto/);
      if (source.includes("sendPhoto({")) expect(source.indexOf("await readyPhoto(")).toBeGreaterThan(0);
    }
  });

  it("nothing of a photo is kept in the browser: it is in the page's memory only", () => {
    for (const source of [send, ...fieldFiles.map(code)])
      expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|caches\.|createObjectURL/);
  });
});
