/**
 * The Cash page's parts, rendered to HTML (no DOM test setup in
 * apps/platform: react-dom/server). The arithmetic itself is pinned in
 * lib/cash-close.test.ts and against the database in
 * tests/db/cash-screens.test.ts.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import {
  afterAnswer,
  openClose,
  typeInto,
  type CashPreview,
  type CashRow,
  type CloseState,
} from "@/lib/cash-close";
import type { Role } from "@/lib/roles";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, push() {} }),
}));
vi.mock("@/app/[tenant]/cash/actions", () => ({}));

const { CashToday } = await import("./cash-today");
const { CollectForm, ExpenseForm } = await import("./entry-forms");
const { CloseView } = await import("./close-form");
const { CloseDetail, CloseList } = await import("./past-closes");
const { CashCardView } = await import("./cash-card-view");

function text(node: ReactNode, locale: "en" | "th" = "en") {
  return html(node, locale)
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");
}
function html(node: ReactNode, locale: "en" | "th" = "en") {
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : th}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      {node}
    </NextIntlClientProvider>,
  );
}

const thb = (baht: number) => Math.round(baht * 100);
const row = (more: Partial<CashRow>): CashRow => ({
  source: "payment",
  id: "r1",
  business_date: "2027-01-08",
  bucket: "cash_in",
  amount: thb(9000),
  at: "2027-01-08T03:00:00Z",
  order_id: "o1",
  order_number: 1042,
  who: "nok",
  collected_by: null,
  late: false,
  ...more,
});
/** Float 2,000, cash in 9,000, collected 8,000, cash in 4,000: 7,000. */
const example: CashPreview = {
  ok: true,
  today: "2027-01-08",
  timezone: "Asia/Bangkok",
  currency: "THB",
  start_date: "2027-01-04",
  last_close: {
    id: "c1",
    business_date: "2027-01-07",
    at: "2027-01-07T13:02:00Z",
    closed_by: "nok",
    expected_cash: thb(2000),
    counted_cash: thb(2000),
    difference: 0,
    cash_removed: 0,
  },
  closed_today: false,
  float_carried: thb(2000),
  reopened_float: null,
  figures: {
    cash_in: thb(13000),
    cash_refunds: 0,
    cash_paid_out: 0,
    cash_collected: thb(8000),
    deposit_cash_in: 0,
    deposit_cash_out: 0,
    removed_before: 0,
  },
  drawer_now: thb(7000),
  rows: [
    row({}),
    row({
      id: "k1",
      source: "collection",
      bucket: "cash_collected",
      amount: -thb(8000),
      order_id: null,
      order_number: null,
      collected_by: "mark",
    }),
    row({ id: "r2", amount: thb(4000), at: "2027-01-08T08:00:00Z" }),
  ],
  dated_ahead: [],
  other_takings: [],
};
const people = [
  { id: "mark", name: "Mark" },
  { id: "nok", name: "Nok" },
];
const today = (
  more: Partial<CashPreview> = {},
  role: Role = "owner",
  rest: Partial<Parameters<typeof CashToday>[0]> = {},
) => (
  <CashToday
    slug="bsr"
    role={role}
    me="mark"
    people={people}
    place={{ id: "l1", name: "Patong" }}
    read={{ kind: "ready", preview: { ...example, ...more } }}
    details={{}}
    voided={[]}
    {...rest}
  />
);

describe("the Cash page", () => {
  it("shows the example: 2,000 + 9,000 − 8,000 + 4,000 = 7,000", () => {
    const page = text(today());
    expect(page).toContain("Should be in the drawer now ฿7,000");
    expect(page).toContain("Opening float ฿2,000");
    expect(page).toMatch(/Cash received 2 entries ฿13,000/);
    expect(page).toMatch(/Cash collected 1 entry −฿8,000/);
    expect(page).toContain("Order #1042");
    expect(page).toContain("Taken by Mark");
    expect(page).toContain("recorded by Nok");
    expect(page).toContain("10:00");
  });
  it("shows the drawer the database answered, not one worked out here", () => {
    expect(text(today({ drawer_now: thb(1) }))).toContain(
      "Should be in the drawer now ฿1 ",
    );
  });
  it("keeps deposits on their own lines and out of cash received", () => {
    const page = text(
      today({
        figures: {
          ...example.figures,
          deposit_cash_in: thb(3000),
          deposit_cash_out: thb(1000),
        },
      }),
    );
    expect(page).toMatch(/Cash received .*?฿13,000/);
    expect(page).toMatch(
      /Deposits \(not takings\).*Cash deposits taken ฿3,000.*Cash deposits given back −฿1,000/,
    );
  });
  it("says 'not available yet' before the migrations, with no way to record", () => {
    const page = html(today({}, "owner", { read: { kind: "unavailable" } }));
    expect(page).toContain("Not available yet");
    expect(page).not.toContain("<button");
    expect(page).not.toContain("/cash/close");
  });
  it("offers void to owners and managers only", () => {
    for (const role of ["owner", "manager"] as const)
      expect(text(today({}, role)), role).toContain(" Void ");
    expect(text(today({}, "staff"))).not.toContain(" Void ");
  });
  it("closed today: the owner may reopen, staff are told whom to ask", () => {
    const closed = {
      closed_today: true,
      last_close: {
        ...example.last_close!,
        business_date: "2027-01-08",
        at: "2027-01-08T13:02:00Z",
        difference: -thb(20),
      },
    };
    const owner = text(today(closed));
    expect(owner).toContain("Closed 20:02 by Nok: ฿20 short");
    expect(owner).toContain("Reopen today's close");
    expect(owner).toContain("After today's close");
    expect(owner).not.toContain(" Close the day ");
    const staff = text(today(closed, "staff"));
    expect(staff).not.toContain("Reopen today's close");
    expect(staff).toContain("Ask the owner or a manager to reopen it");
  });
  it("names earlier days the next close counts, and keeps tomorrow's apart", () => {
    const page = text(
      today({
        rows: [
          row({ id: "a", business_date: "2027-01-06" }),
          row({ id: "b", business_date: "2027-01-07", late: true }),
        ],
        dated_ahead: [row({ id: "c", business_date: "2027-01-09" })],
      }),
    );
    expect(page).toContain("The next close also counts:");
    expect(page).toMatch(/Wed, Jan 6, not closed/);
    expect(page).toMatch(/Thu, Jan 7, recorded after its close/);
    expect(page).toContain("Dated tomorrow, not in today's close");
  });
  it("shows a voided entry as voided, with who and why", () => {
    const page = text(
      today({}, "owner", {
        voided: [
          {
            id: "k9",
            source: "collection",
            amount: thb(5000),
            at: "2027-01-08T04:00:00Z",
            voided_at: "2027-01-08T05:00:00Z",
            voided_by: "nok",
            void_reason: "typed twice",
            collected_by: "mark",
          },
        ],
      }),
    );
    expect(page).toContain("Voided today");
    expect(page).toContain("Voided 12:00 by Nok: typed twice");
  });
  it("names every other method, a kept deposit too", () => {
    const page = text(
      today({
        other_takings: [
          {
            method: "transfer",
            received: thb(2000),
            refunded: thb(100),
            undone: 0,
          },
          {
            method: "terminal",
            received: thb(3600),
            refunded: 0,
            undone: thb(500),
          },
          { method: "deposit", received: thb(500), refunded: 0, undone: 0 },
        ],
      }),
    );
    expect(page).toContain("Transfer Received ฿2,000 · Refunded ฿100");
    expect(page).toContain("Credit card Received ฿3,600 · Undone ฿500");
    expect(page).toContain("Kept from deposits Received ฿500");
  });
  it("reads in Thai", () => {
    expect(text(today(), "th")).toContain("ตอนนี้ควรมีเงินในลิ้นชัก ฿7,000");
  });
});

describe("Collect cash", () => {
  const form = (more: Partial<CashPreview>, role: Role, amount = "") => (
    <CollectForm
      slug="bsr"
      locationId="l1"
      preview={{ ...example, ...more }}
      role={role}
      me="mark"
      people={people}
      onClose={() => {}}
      onDone={() => {}}
      initialAmount={amount}
    />
  );
  it("shows today's collections no close has counted: amount, taker, recorder, time", () => {
    const list = (page: string) =>
      page.slice(0, page.indexOf(" Who took the cash "));
    const page = list(text(form({}, "staff")));
    expect(page).toContain(
      "Already collected today, not counted by a close yet",
    );
    expect(page).toContain("฿8,000 taken by Mark 10:00, recorded by Nok");
    // Only the collection, once: no payment, nothing with a minus.
    expect(page.match(/recorded by/g)).toHaveLength(1);
    expect(page).not.toContain("−");
    // The one who took it recorded it: said all the same.
    const own = { ...example.rows[1], who: "mark" };
    expect(text(form({ rows: [own] }, "staff"))).toContain(
      "taken by Mark 10:00, recorded by Mark",
    );
    // After today's close: only what that close did not count is in rows.
    expect(text(form({ closed_today: true }, "staff"))).toContain(
      "฿8,000 taken by Mark",
    );
  });
  it("shows no list when nothing was collected today", () => {
    for (const rows of [
      [],
      [row({})],
      [{ ...example.rows[1], business_date: "2027-01-07" }],
    ])
      expect(text(form({ rows }, "staff"))).not.toContain("Already collected");
  });
  it("says money to pay for something is cash paid out, never a collection too", () => {
    expect(text(form({}, "staff"))).toContain(en.Cash.form.oneEntry);
    const page = renderToStaticMarkup(
      <NextIntlClientProvider locale="th" messages={th} timeZone="UTC">
        {form({}, "staff")}
      </NextIntlClientProvider>,
    ).replace(/&quot;/g, '"');
    expect(page).toContain(th.Cash.form.oneEntry);
    // Each names the two buttons by the words on them.
    for (const m of [en, th]) {
      expect(m.Cash.form.oneEntry).toContain(`"${m.Cash.actions.expense}"`);
      expect(m.Cash.form.oneEntry).toContain(`"${m.Cash.actions.collect}"`);
    }
  });
  it("warns above what should be in the drawer, and still records", () => {
    const more = { drawer_now: thb(2300) };
    expect(text(form(more, "owner", "2300"))).not.toContain("More than");
    const page = html(form(more, "owner", "2300.01"));
    expect(page).toContain("More than the ฿2,300 expected in the drawer.");
    expect(page).not.toMatch(/type="submit"[^>]* disabled=/);
  });
  it("asks after today's close whether it was entered already", () => {
    const more = { closed_today: true };
    const owner = text(form(more, "owner"));
    expect(owner).toContain("Was it already entered as taken out at closing?");
    expect(owner).toContain("Reopen today's close first.");
    expect(owner).toContain("Not entered yet: record it");
    const staff = text(form(more, "staff"));
    expect(staff).toContain(
      "Ask the owner or a manager to reopen today's close.",
    );
    expect(staff).not.toContain("Reopen today's close first.");
  });
  it("once the day has passed: record it now, explain it in the next note", () => {
    const page = text(form({}, "staff"));
    expect(page).toContain("explain it in the next close's note");
    expect(page).not.toContain("already entered as taken out");
  });
  it("asks staff who took it; an owner is the collector unless said otherwise", () => {
    expect(html(form({}, "staff"))).toMatch(/<option value="" selected/);
    expect(html(form({}, "owner"))).toMatch(/<option value="mark" selected/);
  });
});

describe("Cash paid out", () => {
  const form = (
    <ExpenseForm
      slug="bsr"
      locationId="l1"
      currency="THB"
      me="nok"
      people={people}
      onClose={() => {}}
      onDone={() => {}}
    />
  );
  it("says the same line about one entry as Collect cash", () => {
    expect(text(form)).toContain(en.Cash.form.oneEntry);
    expect(text(form, "th")).toContain(th.Cash.form.oneEntry);
  });
  it("has the six categories and is paid by me at first", () => {
    const page = html(form);
    for (const c of [
      "fuel",
      "parts",
      "supplies",
      "repair",
      "delivery",
      "other",
    ])
      expect(page).toContain(`value="${c}"`);
    expect(page).toMatch(/<option value="nok" selected/);
  });
});

describe("the close form", () => {
  const view = (state: CloseState, tried = false, locale: "en" | "th" = "en") =>
    text(
      <CloseView
        slug="bsr"
        timezone="Asia/Bangkok"
        state={state}
        tried={tried}
        pending={false}
        people={people}
        onType={() => {}}
        onSubmit={() => {}}
      />,
      locale,
    );
  const start = openClose(example, "k");
  const typed = (fields: Partial<CloseState["typed"]>, from = start) =>
    Object.entries(fields).reduce(
      (s, [f, v]) => typeInto(s, f as keyof CloseState["typed"], v!),
      from,
    );
  it("shows what is expected before the count, and no difference yet", () => {
    const page = view(start);
    expect(page).toContain("Expected in the drawer ฿7,000");
    expect(page).toContain("Type the count to see the difference.");
  });
  it("says the difference in words and asks for the note", () => {
    const page = view(typed({ drawer: "6980" }), true);
    expect(page).toContain("฿20 short");
    expect(page).toContain("A note is needed.");
    expect(view(typed({ drawer: "7050" }))).toContain("฿50 over");
    expect(view(typed({ drawer: "7000" }))).toContain("No difference");
    expect(view(typed({ drawer: "6980" }), true, "th")).toContain("ขาด ฿20");
  });
  it("shows the next float", () => {
    expect(view(typed({ drawer: "7000", takenNow: "5000" }))).toContain(
      "Left as the next float ฿2,000",
    );
  });
  it("asks whether 'taken out now' is the collected cash", () => {
    const page = view(typed({ drawer: "7000", takenNow: "5000" }));
    expect(page).toContain("฿8,000 of collected cash is already recorded.");
    expect(page).toContain("Not the same money: close the day");
    expect(view(typed({ drawer: "7000" }))).not.toContain("the same money");
  });
  it("flags a float that isn't what was left", () => {
    expect(view(typed({ float: "1970" }))).toContain(
      "The opening float is ฿30 less than the last close left. Add a note.",
    );
    expect(view(typed({ float: "2050" }))).toContain(
      "The opening float is ฿50 more than the last close left. Add a note.",
    );
    expect(view(typed({ float: "1970" }), false, "th")).toContain(
      "เงินทอนตั้งต้นน้อยกว่าที่เหลือจากการปิดยอดครั้งล่าสุดอยู่ ฿30 กรุณาใส่หมายเหตุ",
    );
    // No difference in the count, and the note is still asked for.
    const page = view(typed({ float: "1970", drawer: "6970" }), true);
    expect(page).toContain("No difference");
    expect(page).toContain("A note is needed.");
    expect(page).not.toContain("Note (optional)");
    const same = view(typed({ drawer: "7000" }), true);
    expect(same).not.toContain("Add a note");
    expect(same).toContain("Note (optional)");
  });
  it("after the only close was reopened, the float is compared with that close's", () => {
    const reopened = openClose(
      {
        ...example,
        last_close: null,
        float_carried: null,
        reopened_float: thb(1900),
      },
      "k",
    );
    const page = view(typed({ float: "1400" }, reopened));
    expect(page).toContain("The float of the close that was reopened.");
    expect(page).toContain(
      "The opening float is ฿500 less than the float of the close that was reopened. Add a note.",
    );
    expect(page).not.toContain("last close");
    expect(view(typed({ float: "2000" }, reopened))).toContain(
      "The opening float is ฿100 more than the float of the close that was reopened. Add a note.",
    );
    expect(view(typed({ float: "1400" }, reopened), false, "th")).toContain(
      "เงินทอนตั้งต้นน้อยกว่าเงินทอนตั้งต้นของการปิดยอดที่เปิดใหม่อยู่ ฿500 กรุณาใส่หมายเหตุ",
    );
    const first = openClose(
      { ...example, last_close: null, float_carried: null },
      "k",
    );
    const asked = view(typed({ float: "1400", drawer: "6400" }, first), true);
    expect(asked).toContain("First close:");
    expect(asked).not.toContain("Add a note");
    expect(asked).toContain("Note (optional)");
  });
  it("figures moved: new beside old, and the count still there", () => {
    const moved = afterAnswer(typed({ drawer: "7000" }), {
      ok: false,
      reason: "figures_changed",
      figures: { ...example.figures, cash_in: thb(13500) },
    });
    const page = view(moved);
    expect(page).toMatch(/Cash received .*฿13,000 .*฿13,500/);
    // True after a void or a reopen too: the figures changed.
    expect(view(moved, false, "th")).toContain(
      "ยอดเงินสดมีการเปลี่ยนแปลงระหว่างที่นับ",
    );
    expect(page).toContain("Expected in the drawer ฿7,500");
    expect(page).toContain("฿500 short");
    expect(moved.typed.drawer).toBe("7000");
  });
  it("'please try again' keeps everything typed", () => {
    const again = afterAnswer(typed({ drawer: "7000" }), {
      ok: false,
      reason: "try_again",
    });
    expect(view(again)).toContain("Please try again.");
    expect(again.typed.drawer).toBe("7000");
    expect(again.key).toBe("k");
  });
  it("after a reopen shows what was already taken out", () => {
    const reopened = openClose(
      {
        ...example,
        figures: { ...example.figures, removed_before: thb(6000) },
      },
      "k",
    );
    expect(view(reopened)).toContain("Already taken out");
    expect(view(start)).not.toContain("Already taken out");
  });
});

describe("past closes", () => {
  const close = {
    id: "c1",
    business_date: "2027-01-07",
    timezone: "Asia/Bangkok",
    currency: "THB",
    opening_float: thb(1970),
    float_carried: thb(2000),
    cash_in: thb(500),
    cash_refunds: 0,
    cash_paid_out: 0,
    cash_collected: 0,
    deposit_cash_in: 0,
    deposit_cash_out: 0,
    // Deliberately not what the lines add up to: the stored figure is shown.
    expected_cash: thb(1234),
    counted_cash: thb(1214),
    difference: -thb(20),
    cash_removed: thb(1000),
    cash_removed_before: 0,
    note: "gave too much change",
    closed_by: "nok",
    at: "2027-01-07T13:02:00Z",
    status: "closed",
    reopened_at: null,
    reopened_by: null,
    reopen_reason: null,
  };
  it("shows the stored figures, never worked out again", () => {
    const page = text(
      <CloseDetail
        slug="bsr"
        close={close}
        rows={[row({ business_date: "2027-01-07", amount: thb(500) })]}
        details={{}}
        people={people}
      />,
    );
    expect(page).toContain("Expected in the drawer ฿1,234");
    expect(page).toContain("Counted ฿1,214");
    expect(page).toContain("฿20 short");
    expect(page).toContain("Left as the next float ฿214");
    expect(page).toContain("gave too much change");
    expect(page).toContain("฿30 less");
    expect(page).toContain("Order #1042");
  });
  it("lists a reopened close as reopened, with its reason", () => {
    const page = text(
      <CloseList
        slug="bsr"
        placeId="l1"
        closes={[
          {
            ...close,
            status: "reopened",
            reopened_at: "2027-01-07T14:00:00Z",
            reopened_by: "mark",
            reopen_reason: "miscounted",
          },
        ]}
        older={null}
        paged={false}
        people={people}
      />,
    );
    expect(page).toContain("Reopened 21:00 by Mark: miscounted");
  });
  it("someone who left the team is not a blank", () => {
    expect(
      text(
        <CloseList
          slug="bsr"
          placeId="l1"
          closes={[{ ...close, closed_by: "gone" }]}
          older={null}
          paged={false}
          people={people}
        />,
      ),
    ).toContain("by Someone no longer in the team");
  });
});

describe("an entry typed wrong and undone", () => {
  // 300 refunded; 5,000 and a deposit of 2,000 undone.
  const figures = {
    ...example.figures,
    cash_in: thb(13000),
    cash_refunds: thb(5300),
    deposit_cash_in: thb(2000),
    deposit_cash_out: thb(2000),
  };
  const rows = [
    row({}),
    row({ id: "r5", bucket: "cash_refunds", amount: -thb(300) }),
    row({
      id: "u1",
      bucket: "cash_refunds",
      amount: -thb(5000),
      undone: true,
    }),
    row({ id: "r6", bucket: "deposit_cash_in", amount: thb(2000) }),
    row({
      id: "u2",
      bucket: "deposit_cash_out",
      amount: -thb(2000),
      undone: true,
    }),
  ];
  const named = (page: string, count: string) => {
    expect(page).toContain(`Cash refunds ${count && "1 entry "}−฿300`);
    expect(page).toContain(`Payment undone ${count && "1 entry "}−฿5,000`);
    expect(page).toContain("Cash deposits given back ฿0");
    expect(page).toContain(`Deposit undone ${count && "1 entry "}−฿2,000`);
  };
  it("has its own line on the Cash page", () => {
    named(text(today({ figures, rows })), "1");
  });
  it("in the close form, and in what changed while it was open", () => {
    const start = openClose({ ...example, figures, rows }, "k");
    const show = (state: CloseState) =>
      text(
        <CloseView
          slug="bsr"
          timezone="Asia/Bangkok"
          state={state}
          tried={false}
          pending={false}
          people={people}
          onType={() => {}}
          onSubmit={() => {}}
        />,
      );
    named(show(start), "");
    const page = show(
      afterAnswer(openClose(example, "k"), {
        ok: false,
        reason: "figures_changed",
        figures,
        undone: { cash_refunds: thb(5000), deposit_cash_out: thb(2000) },
      }),
    );
    expect(page).toContain("Payment undone ฿0 −฿5,000");
    expect(page).toContain("Cash refunds ฿0 −฿300");
    expect(page).toContain("Deposit undone ฿0 −฿2,000");
    expect(page).not.toContain("Cash deposits given back ฿0 −");
    named(page, "");
  });
  it("in a close as it was saved: the figures stored are as they were", () => {
    named(
      text(
        <CloseDetail
          slug="bsr"
          close={{
            id: "c1",
            business_date: "2027-01-08",
            timezone: "Asia/Bangkok",
            currency: "THB",
            opening_float: 0,
            float_carried: null,
            ...figures,
            expected_cash: 0,
            counted_cash: 0,
            difference: 0,
            cash_removed: 0,
            cash_removed_before: 0,
            note: null,
            closed_by: "nok",
            at: "2027-01-08T13:02:00Z",
            status: "closed",
            reopened_at: null,
            reopened_by: null,
            reopen_reason: null,
          }}
          rows={rows}
          details={{}}
          people={people}
        />,
      ),
      "1",
    );
  });
  it("with none, neither line is there", () => {
    expect(text(today())).not.toContain("undone");
  });
});

describe("the Dashboard's cash card", () => {
  const card = (more: Partial<CashPreview>, place: string | null = null) =>
    text(
      <CashCardView
        slug="bsr"
        placeId="l1"
        placeName={place}
        people={people}
        card={{ kind: "ready", preview: { ...example, ...more } }}
      />,
    );
  it("says what should be there, and whether the day is closed", () => {
    expect(card({})).toContain("฿7,000");
    expect(card({})).toContain("Not closed yet today");
    expect(card({})).not.toContain("Yesterday was not closed");
    expect(card({}, "Patong")).toContain("Patong");
  });
  it("says yesterday was not closed", () => {
    expect(
      card({
        last_close: { ...example.last_close!, business_date: "2027-01-06" },
      }),
    ).toContain("Yesterday was not closed");
  });
});
