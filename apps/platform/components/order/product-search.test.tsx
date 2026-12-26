/** The one product search (one-order-page.md, J2), rendered to HTML. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { ProductSearch, enterAdds, searchedProducts, type SearchProduct } from "./product-search";

vi.mock("@/app/[tenant]/new-order/actions", () => ({ freeCounts: vi.fn() }));

const product = (id: string, name: string, type: SearchProduct["type"] = "vehicle") => ({ id, name, type });
const render = (locale: "en" | "th") =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <ProductSearch
        slug="demo"
        products={[product("a", "Honda Click 125i")]}
        locationId="loc"
        dates={{ pickupAt: "2026-11-26T03:00:00.000Z", returnAt: "2026-11-29T03:00:00.000Z" }}
        left={{}}
        onPick={() => {}}
      />
    </NextIntlClientProvider>,
  );

describe("the product search", () => {
  it.each(["en", "th"] as const)("closed: one field with its label (%s)", (locale) => {
    const html = render(locale);
    expect(html).toContain('id="product-search"');
    expect(html).toContain((locale === "en" ? en : th).NewOrderForm.searchProducts);
    // The results come with the focus.
    expect(html).not.toContain("product-results");
  });
  it("finds by a part of the name, in any case; nothing typed: all, twelve at most", () => {
    const list = [product("a", "Honda Click 125i"), product("b", "Honda PCX 160"), product("c", "Helmet", "gear")];
    expect(searchedProducts(list, " click ").map((p) => p.id)).toEqual(["a"]);
    expect(searchedProducts(list, "").map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(searchedProducts(list, "vespa")).toEqual([]);
    const many = Array.from({ length: 20 }, (_, i) => product(String(i), `Bike ${i}`));
    expect(searchedProducts(many, "bike")).toHaveLength(12);
  });
  it("Enter adds nothing that has 0 free, but where the shop overbooks", () => {
    expect(enterAdds(0, false)).toBe(false);
    expect(enterAdds(0, true)).toBe(true);
    expect(enterAdds(1, false)).toBe(true);
    // A service has no count; one not read yet is no 0: Reserve looks again.
    expect(enterAdds(null, false)).toBe(true);
    expect(enterAdds(undefined, false)).toBe(true);
  });
  it("New order uses this one and has none of its own", () => {
    const form = readFileSync(join(process.cwd(), "app/[tenant]/new-order/new-order-form.tsx"), "utf8");
    expect(form).toContain('from "@/components/order/product-search"');
    expect(form).not.toContain("product-results");
  });
});
