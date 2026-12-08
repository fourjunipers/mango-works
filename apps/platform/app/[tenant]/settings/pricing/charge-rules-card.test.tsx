/**
 * The Charge rules card's first save (issue 164): its Save goes through
 * save_order_settings(), which makes the shop's pricing settings row and so
 * fixes its currency, so the card asks the same question as the main
 * pricing form. Rendered to HTML with ActionForm stubbed (no DOM test setup
 * in apps/platform), reading the question the form would ask.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";
import { DEFAULT_RULES } from "@mango/core/rental-days";

const asked: { confirmIf?: (data: FormData) => string | undefined }[] = [];
vi.mock("@/components/action-form", async (original) => ({
  ...(await original<typeof import("@/components/action-form")>()),
  ActionForm: (props: {
    confirmIf?: (data: FormData) => string | undefined;
    children: React.ReactNode;
  }) => {
    asked.push({ confirmIf: props.confirmIf });
    return <form>{props.children}</form>;
  },
}));
vi.mock("./charge-rules-actions", () => ({
  saveChargeRulesAction: async () => ({}),
}));

const { ChargeRulesCard } = await import("./charge-rules-card");

function ask(firstSave: boolean) {
  asked.length = 0;
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <ChargeRulesCard
        slug="s"
        currency="THB"
        rules={DEFAULT_RULES}
        withoutHourly={0}
        history={[]}
        names={{}}
        firstSave={firstSave}
        disabled={false}
      />
    </NextIntlClientProvider>,
  );
  return asked[0].confirmIf?.(new FormData());
}

describe("Charge rules card first save", () => {
  it("asks the currency question before a first save, so declining sends nothing", () => {
    expect(ask(true)).toBe(
      "Saving fixes the shop's currency as THB, and it can't be changed after that. Save?",
    );
  });
  it("asks nothing once the shop's currency is fixed", () => {
    expect(ask(false)).toBeUndefined();
  });
});
