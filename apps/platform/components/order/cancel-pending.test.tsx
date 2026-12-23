/** Check-out PR 2, after its check: a cancel waits while another call runs. */
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import { CancelForm } from "./cancel-dialog";

const confirm = (pending: boolean) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <CancelForm
        target={{ kind: "rental", name: "Honda Click 125i" }}
        channel="walk_in"
        pickupAt="2026-12-23T03:00:00Z"
        noShowWaitMinutes={60}
        now={new Date("2026-12-23T02:00:00Z")}
        currency="THB"
        timeZone="Asia/Bangkok"
        paidStaysAsCredit={0}
        releasesHold={false}
        pending={pending}
        onConfirm={vi.fn()}
        onBack={vi.fn()}
      />
    </NextIntlClientProvider>,
  ).match(/<button[^>]*type="submit"[^>]*>/)![0];

describe("the cancel dialog's button", () => {
  it("waits while another call is on its way", () => {
    expect(confirm(true)).toMatch(/\sdisabled(=|\s|>)/);
    expect(confirm(false)).not.toMatch(/\sdisabled(=|\s|>)/);
  });
});
