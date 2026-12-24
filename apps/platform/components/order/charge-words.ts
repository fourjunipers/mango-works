import { useTranslations } from "next-intl";
import type { ChargeView } from "@/lib/order-view";
import type { Tone } from "./bits";
import type { OrderFormat } from "./format";

/** A charge's name and status in words ("Month 2", "Due today"), shared by the lines and the Charges card. */
export function useChargeWords(f: OrderFormat) {
  const t = useTranslations("OrderPage");
  const tStaff = useTranslations("StaffCharges");

  const name = (c: ChargeView): string => {
    switch (c.name.kind) {
      case "month":
        return t("chargeName.month", { n: c.name.n });
      case "swap":
        return t("chargeName.swap", { date: f.date(c.name.at) });
      case "staff_charge":
        return c.staff ? tStaff(`reason.${c.staff.reason}`) : t("chargeName.staff_charge");
      default:
        return t(`chargeName.${c.name.kind}`);
    }
  };

  const status = (c: ChargeView): { text: string; tone: Tone } => {
    const s = c.status;
    switch (s.kind) {
      case "paid":
        return {
          tone: "ok",
          text: s.fromCredit
            ? t("chargeStatus.paidFromCredit")
            : s.at
              ? t("chargeStatus.paid", { date: f.date(s.at) })
              : t("chargeStatus.paidNoDate"),
        };
      case "due": {
        const base =
          s.when === "today"
            ? t("chargeStatus.dueToday")
            : s.when === "past"
              ? t("chargeStatus.dueSince", { date: f.date(s.dueAt) })
              : t("chargeStatus.dueOn", { date: f.date(s.dueAt) });
        return {
          tone: s.when === "future" ? "info" : "bad",
          text:
            s.left === null
              ? base
              : t("chargeStatus.left", {
                  status: base,
                  amount: f.money(s.left),
                }),
        };
      }
      case "credit":
        return { tone: "ok", text: t("chargeStatus.credit") };
      case "nothing":
        return { tone: "ok", text: t("chargeStatus.nothing") };
      case "void":
        return {
          tone: "neutral",
          text: c.staff?.removed ? tStaff("removed") : t("chargeStatus.void"),
        };
    }
  };

  return { name, status };
}
