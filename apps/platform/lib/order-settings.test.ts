import { describe, expect, it } from "vitest";
import {
  dayListText,
  defaultNoShowWaitMinutes,
  defaultOrderSettings,
  errorOfSetting,
  fieldOfSetting,
  orderField,
  parseDayList,
  readOrderSettingsForm,
  readStaffPermissionsForm,
  staffPermissions,
} from "./order-settings";
import {
  orderSettingsErrorKey,
  saveOrderSettings,
  saveStaffPermissions,
  type OrderSettingsDb,
} from "./order-settings-save";

/** A filled-in Settings › Orders form, with any box changed. */
function form(change: Record<string, string> = {}) {
  const base: Record<string, string> = {
    time_step_minutes: "15",
    overdue_alert_days: "1, 3, 15, 30",
    overdue_customer_days: "",
    end_of_rental_email: "on",
    archive_after_days: "7",
    no_show_wait_minutes: "60",
    [orderField.swapOption("remainder")]: "on",
    [orderField.swapOption("prorated")]: "on",
    [orderField.swapOption("no_charge")]: "on",
    [orderField.swapOption("manual")]: "on",
    swap_default: "remainder",
    swap_keep_discount: "on",
    [orderField.leftoverOption("credit")]: "on",
    [orderField.leftoverOption("refund")]: "on",
    [orderField.leftoverOption("no_charge")]: "on",
    leftover_default: "credit",
    ...change,
  };
  return (name: string) => base[name] ?? "";
}

describe("parseDayList", () => {
  it("reads days by commas, spaces or both, sorted, each once", () => {
    expect(parseDayList("1, 3, 15, 30")).toEqual([1, 3, 15, 30]);
    expect(parseDayList("30 15 3 1")).toEqual([1, 3, 15, 30]);
    expect(parseDayList(" 7,,2 ")).toEqual([2, 7]);
    expect(parseDayList("3, 3, 1")).toEqual([1, 3]);
  });
  it("blank is no days", () => {
    expect(parseDayList("")).toEqual([]);
    expect(parseDayList("  ")).toEqual([]);
  });
  it("refuses what the database would", () => {
    expect(parseDayList("0")).toBeNull();
    expect(parseDayList("366")).toBeNull();
    expect(parseDayList("1.5")).toBeNull();
    expect(parseDayList("-1")).toBeNull();
    expect(parseDayList("a")).toBeNull();
    expect(parseDayList("1,2,3,4,5,6,7,8,9,10,11")).toBeNull();
    expect(parseDayList("1,2,3,4,5,6,7,8,9,10")).toHaveLength(10);
  });
  it("writes a list back the way it reads", () => {
    expect(parseDayList(dayListText([1, 3, 15, 30]))).toEqual([1, 3, 15, 30]);
  });
});

describe("the fallbacks (charge rules CR2, plan §2.2)", () => {
  it("a shop with no row has grace 0 and a no-show wait of 60", () => {
    expect(defaultOrderSettings.late_return_grace_minutes).toBe(0);
    expect(defaultNoShowWaitMinutes).toBe(60);
  });
});

/**
 * The defaults the form sends: every setting but the grace, which lives on
 * Settings › Pricing and tax's Charge rules card from CR4 (charge-rules-plan
 * §3.3); the no-show wait takes its place here (Q3).
 */
const formDefaults = {
  time_step_minutes: defaultOrderSettings.time_step_minutes,
  overdue_alert_days: defaultOrderSettings.overdue_alert_days,
  overdue_customer_days: defaultOrderSettings.overdue_customer_days,
  end_of_rental_email: defaultOrderSettings.end_of_rental_email,
  archive_after_days: defaultOrderSettings.archive_after_days,
  no_show_wait_minutes: defaultNoShowWaitMinutes,
  swap_options: defaultOrderSettings.swap_options,
  swap_default: defaultOrderSettings.swap_default,
  swap_keep_discount: defaultOrderSettings.swap_keep_discount,
  leftover_options: defaultOrderSettings.leftover_options,
  leftover_default: defaultOrderSettings.leftover_default,
};

describe("readOrderSettingsForm", () => {
  it("reads a full form into what save_order_settings() takes", () => {
    const read = readOrderSettingsForm(form());
    expect(read).toEqual({ ok: true, payload: formDefaults });
  });

  it("reads the no-show wait, whole minutes from 0 to 1,440 (CR4)", () => {
    for (const [typed, minutes] of [["0", 0], ["90", 90], ["1440", 1440]] as const) {
      const read = readOrderSettingsForm(form({ no_show_wait_minutes: typed }));
      expect(read.ok && read.payload.no_show_wait_minutes).toBe(minutes);
    }
    for (const typed of ["-1", "1441", "1.5", "", "x"])
      expect(readOrderSettingsForm(form({ no_show_wait_minutes: typed }))).toEqual({
        ok: false,
        errors: { no_show_wait_minutes: "errors.noShowWait" },
      });
    expect(fieldOfSetting("no_show_wait_minutes")).toBe("no_show_wait_minutes");
    expect(errorOfSetting("no_show_wait_minutes")).toBe("errors.noShowWait");
  });

  it("never reads or sends a grace: it is on the Charge rules card (CR4)", () => {
    for (const grace of ["30", "0", "x", ""]) {
      const read = readOrderSettingsForm(
        form({ late_return_grace_minutes: grace }),
      );
      expect(read).toEqual({ ok: true, payload: formDefaults });
      expect(read.ok && "late_return_grace_minutes" in read.payload).toBe(
        false,
      );
    }
  });

  it("an unticked box is off, and every value is read", () => {
    const read = readOrderSettingsForm(
      form({
        time_step_minutes: "30",
        overdue_customer_days: "2",
        end_of_rental_email: "",
        archive_after_days: "365",
        swap_keep_discount: "",
        [orderField.swapOption("manual")]: "",
        [orderField.leftoverOption("refund")]: "",
        leftover_default: "no_charge",
      }),
    );
    expect(read.ok && read.payload).toMatchObject({
      time_step_minutes: 30,
      overdue_customer_days: [2],
      end_of_rental_email: false,
      archive_after_days: 365,
      swap_keep_discount: false,
      swap_options: ["remainder", "prorated", "no_charge"],
      leftover_options: ["credit", "no_charge"],
      leftover_default: "no_charge",
    });
  });

  it.each([
    ["time_step_minutes", "7", "errors.timeStep"],
    ["time_step_minutes", "", "errors.timeStep"],
    ["overdue_alert_days", "0, 3", "errors.dayList"],
    ["overdue_customer_days", "x", "errors.dayList"],
    ["archive_after_days", "0", "errors.archive"],
    ["archive_after_days", "366", "errors.archive"],
  ])("refuses %s = %j under its own box", (field, value, key) => {
    const read = readOrderSettingsForm(form({ [field]: value }));
    expect(read).toEqual({ ok: false, errors: { [field]: key } });
  });

  it("each list keeps one choice, and its default is one of them", () => {
    const none = Object.fromEntries(
      ["remainder", "prorated", "no_charge", "manual"].map((o) => [
        orderField.swapOption(o as never),
        "",
      ]),
    );
    expect(readOrderSettingsForm(form(none))).toEqual({
      ok: false,
      errors: { swap_options: "errors.swapNone" },
    });
    expect(
      readOrderSettingsForm(form({ [orderField.swapOption("remainder")]: "" })),
    ).toEqual({ ok: false, errors: { swap_default: "errors.swapDefault" } });
    expect(
      readOrderSettingsForm(
        form({
          [orderField.leftoverOption("credit")]: "",
          [orderField.leftoverOption("refund")]: "",
          [orderField.leftoverOption("no_charge")]: "",
        }),
      ),
    ).toEqual({
      ok: false,
      errors: { leftover_options: "errors.leftoverNone" },
    });
    expect(
      readOrderSettingsForm(
        form({
          leftover_default: "refund",
          [orderField.leftoverOption("refund")]: "",
        }),
      ),
    ).toEqual({
      ok: false,
      errors: { leftover_default: "errors.leftoverDefault" },
    });
  });

  it("names every problem at once", () => {
    const read = readOrderSettingsForm(
      form({ overdue_alert_days: "x", archive_after_days: "x" }),
    );
    expect(read.ok ? null : Object.keys(read.errors).sort()).toEqual([
      "archive_after_days",
      "overdue_alert_days",
    ]);
  });
});

describe("readStaffPermissionsForm", () => {
  it("each of the six is on only when ticked", () => {
    const read = readStaffPermissionsForm((name) =>
      name === "staff_can_refund" || name === "staff_can_revert" ? "on" : "",
    );
    expect(Object.keys(read)).toEqual([...staffPermissions]);
    expect(read).toEqual({
      staff_can_change_price: false,
      staff_can_waive_late_charge: false,
      staff_can_edit_return_time: false,
      staff_can_revert: true,
      staff_can_refund: true,
      staff_can_write_off_credit: false,
    });
  });
});

describe("the database's refusals, in words", () => {
  it("invalid_setting is shown under the box it names", () => {
    expect(fieldOfSetting("archive_after_days")).toBe("archive_after_days");
    expect(errorOfSetting("archive_after_days")).toBe("errors.archive");
    expect(fieldOfSetting("overdue_customer_days")).toBe(
      "overdue_customer_days",
    );
    expect(fieldOfSetting(null)).toBe("form");
    expect(fieldOfSetting("something_new")).toBe("form");
    expect(errorOfSetting("form")).toBe("errors.saveFailed");
  });
  it("by the error's code, never its message", () => {
    expect(orderSettingsErrorKey({ code: "42501" })).toBe(
      "errors.ownerOrManager",
    );
    expect(orderSettingsErrorKey({ code: "55P03" })).toBe("errors.tryAgain");
    expect(orderSettingsErrorKey({ code: "57014" })).toBe("errors.tryAgain");
    expect(orderSettingsErrorKey({ code: "XX000" })).toBe("errors.saveFailed");
  });
});

/** A database that records each call and answers as told. */
function fakeDb(answer: {
  data?: unknown;
  error?: { code?: string; message: string };
}) {
  const calls: { fn: string; args: unknown }[] = [];
  const db: OrderSettingsDb = {
    rpc(fn, args) {
      calls.push({ fn, args });
      return Promise.resolve({
        data: answer.data ?? null,
        error: answer.error ?? null,
      });
    },
  };
  return { db, calls };
}

describe("saveOrderSettings", () => {
  it("sends everything in one call to save_order_settings()", async () => {
    const { db, calls } = fakeDb({ data: { ok: true } });
    expect(await saveOrderSettings(db, "t1", form())).toEqual({ ok: true });
    expect(calls).toEqual([
      {
        fn: "save_order_settings",
        args: { p_tenant_id: "t1", p_settings: formDefaults },
      },
    ]);
  });
  it("sends no grace, so the card's grace stays as it is (CR4)", async () => {
    const { db, calls } = fakeDb({ data: { ok: true } });
    await saveOrderSettings(db, "t1", form({ late_return_grace_minutes: "30" }));
    const sent = (calls[0].args as { p_settings: Record<string, unknown> })
      .p_settings;
    expect("late_return_grace_minutes" in sent).toBe(false);
  });
  it("a form with a problem is not sent", async () => {
    const { db, calls } = fakeDb({ data: { ok: true } });
    const answer = await saveOrderSettings(
      db,
      "t1",
      form({ archive_after_days: "0" }),
    );
    expect(answer.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
  it("invalid_setting is answered under its box", async () => {
    const { db } = fakeDb({
      data: { ok: false, reason: "invalid_setting", setting: "swap_default" },
    });
    expect(await saveOrderSettings(db, "t1", form())).toEqual({
      ok: false,
      errors: { swap_default: "errors.swapDefault" },
    });
  });
  it("a refusal for the role is said in words", async () => {
    const { db } = fakeDb({
      error: { code: "42501", message: "only_owner_or_manager" },
    });
    expect(await saveOrderSettings(db, "t1", form())).toEqual({
      ok: false,
      errors: { form: "errors.ownerOrManager" },
    });
  });
});

describe("saveStaffPermissions", () => {
  it("sends the six to save_staff_permissions()", async () => {
    const { db, calls } = fakeDb({ data: { ok: true } });
    const get = (name: string) => (name === "staff_can_revert" ? "on" : "");
    expect(await saveStaffPermissions(db, "t1", get)).toEqual({ ok: true });
    expect(calls[0]).toEqual({
      fn: "save_staff_permissions",
      args: {
        p_tenant_id: "t1",
        p_permissions: { ...readStaffPermissionsForm(get) },
      },
    });
    expect(
      (calls[0].args as { p_permissions: Record<string, boolean> })
        .p_permissions.staff_can_revert,
    ).toBe(true);
  });
  it("a lock wait that ran out is try again", async () => {
    const { db } = fakeDb({ error: { code: "55P03", message: "lock" } });
    expect(await saveStaffPermissions(db, "t1", () => "")).toEqual({
      ok: false,
      errors: { form: "errors.tryAgain" },
    });
  });
});
