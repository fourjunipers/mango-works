/**
 * The location form's time-zone field: the saved zone is always among the
 * options and is the one selected, whether or not the runtime's own list
 * names it. Rendered to HTML with ActionForm stubbed (no DOM test setup in
 * apps/platform).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

vi.mock("@/components/action-form", async (original) => ({
  ...(await original<typeof import("@/components/action-form")>()),
  ActionForm: (props: { children: React.ReactNode }) => (
    <form>{props.children}</form>
  ),
}));
vi.mock("./actions", () => ({
  addClosure: async () => ({}),
  deleteClosure: async () => ({}),
  saveHours: async () => ({}),
  saveLocation: async () => ({}),
}));

const { LocationForm } = await import("./location-forms");

const LISTED = ["Asia/Bangkok", "Asia/Calcutta", "Europe/Berlin"];

/** The zones the field offers, and the ones marked selected. */
function zoneField(timezone: string, id?: string) {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <LocationForm
        slug="s"
        timeZones={LISTED}
        canChangeZone
        values={{
          id,
          name: "Shop",
          timezone,
          address: "",
          maps_url: "",
          phone: "",
          whatsapp: "",
          line_id: "",
          email: "",
        }}
      />
    </NextIntlClientProvider>,
  );
  const options = [...html.matchAll(/<option value="([^"]*)"([^>]*)>/g)];
  return {
    offered: options.map((option) => option[1]),
    selected: options
      .filter((option) => option[2].includes("selected"))
      .map((option) => option[1]),
  };
}

describe("the location form's time zone", () => {
  it.each(["UTC", "Asia/Kolkata"])(
    "offers and selects a saved zone the list doesn't name: %s",
    (zone) => {
      for (const id of ["l1", undefined]) {
        const field = zoneField(zone, id);
        expect(field.selected).toEqual([zone]);
        expect(field.offered).toEqual([...LISTED, zone].sort());
      }
    },
  );

  it("offers a listed zone once, and selects it", () => {
    const field = zoneField("Europe/Berlin", "l1");
    expect(field.selected).toEqual(["Europe/Berlin"]);
    expect(field.offered).toEqual(LISTED);
  });
});
