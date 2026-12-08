"use client";

import { useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import {
  ActionForm,
  CheckboxInput,
  Panel,
  TextInput,
  useFieldError,
} from "@/components/action-form";
import { describedBy } from "@/components/form";
import {
  chargeRulesExample,
  dayCountings,
  type ChargeRuleChange,
} from "@/lib/charge-rules-card";
import { formatMinor } from "@/lib/money";
import { cn } from "@/lib/utils";
import {
  chargeRulesOf,
  MAX_GRACE_MINUTES,
  type DayCounting,
  type FullChargeRules,
} from "@mango/core/rental-days";
import { saveChargeRulesAction } from "./charge-rules-actions";

/**
 * Settings › Pricing and tax, the Charge rules card (charge-rules-plan
 * §3.3, stage CR4): how the time a vehicle is out turns into days to pay
 * for. Day counting, the grace on returns (moved here from Settings ›
 * Orders) and hourly late charging, with its own Save through
 * save_order_settings() (these three keys only). The example line is
 * priced by the pricer itself as the boxes change (chargeRulesExample(),
 * lateReturnPrice()), never by sums of its own. A change applies to new
 * bookings only: each order keeps the rules it was made with.
 */
export function ChargeRulesCard({
  slug,
  currency,
  rules,
  withoutHourly,
  history,
  names,
  firstSave,
  disabled,
}: {
  slug: string;
  currency: string;
  rules: FullChargeRules;
  /** Products a late return still charges by the full day (countWithoutHourly()). */
  withoutHourly: number;
  history: ChargeRuleChange[];
  /** Members' names by user id, for the history. */
  names: Record<string, string>;
  /** No settings row yet and the currency not yet fixed: ask before saving. */
  firstSave: boolean;
  /** Not an owner or a manager: shown, not changed. */
  disabled: boolean;
}) {
  const t = useTranslations("Settings.pricing.chargeRules");
  const tPricing = useTranslations("Settings.pricing");
  const format = useFormatter();
  const locale = useLocale();
  const [counting, setCounting] = useState<DayCounting>(rules.dayCounting);
  const [grace, setGrace] = useState(String(rules.graceMinutes));
  const [hourly, setHourly] = useState(rules.lateHourly);

  // The example as the boxes stand; an unreadable grace leaves it as saved.
  const typedGrace = /^\d{1,4}$/.test(grace.trim()) ? Number(grace.trim()) : null;
  const example = chargeRulesExample(
    chargeRulesOf({
      dayCounting: counting,
      graceMinutes:
        typedGrace !== null && typedGrace <= MAX_GRACE_MINUTES
          ? typedGrace
          : rules.graceMinutes,
      lateHourly: hourly,
    }),
    currency,
  );
  const money = (minor: bigint) => formatMinor(minor, currency, locale);

  const errorText = (key: string) => {
    const known = key as "chargeRules.errors.saveFailed";
    return tPricing.has(known) ? tPricing(known) : undefined;
  };

  return (
    <section className="my-8 max-w-3xl" data-testid="charge-rules-card">
      <ActionForm
        action={saveChargeRulesAction}
        hidden={{ slug }}
        submitLabel={t("save")}
        showSubmit={!disabled}
        confirmIf={() =>
          firstSave ? tPricing("firstSaveConfirm", { currency }) : undefined
        }
        errorText={errorText}
      >
        <fieldset disabled={disabled} className="min-w-0">
          <Panel title={t("title")} intro={t("intro")}>
            <div className="mt-4 space-y-5">
              <DayCountingChoice
                legend={t("dayCounting")}
                value={counting}
                onChange={setCounting}
                options={dayCountings.map((value) => ({
                  value,
                  label: value === "periods_24h" ? t("periods24h") : t("calendarDays"),
                  help: value === "periods_24h" ? t("periods24hHelp") : t("calendarDaysHelp"),
                }))}
              />
              <div className="max-w-xs">
                <TextInput
                  name="late_return_grace_minutes"
                  label={t("grace")}
                  help={t("graceHelp")}
                  required
                  inputMode="numeric"
                  maxLength={4}
                  value={grace}
                  onChange={(e) => setGrace(e.target.value)}
                />
              </div>
              <CheckboxInput
                name="late_hourly"
                label={t("lateHourly")}
                help={t("lateHourlyHelp")}
                checked={hourly}
                onChange={(e) => setHourly(e.target.checked)}
              />
              {hourly && (
                <div
                  role="note"
                  data-testid="charge-rules-warning"
                  className="space-y-1 rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
                >
                  {withoutHourly > 0 && (
                    <p>{t("lateHourlyNoPrice", { count: withoutHourly })}</p>
                  )}
                  <p>{t("lateHourlyShortBookings")}</p>
                </div>
              )}
              <p
                className="rounded-md bg-muted p-3 text-sm tabular-nums"
                data-testid="charge-rules-example"
              >
                {t("example", {
                  day: money(example.day),
                  hour: money(example.hour),
                  total: money(example.total),
                })}
              </p>
              <p className="text-sm text-muted-foreground">{t("newOrdersOnly")}</p>
            </div>
          </Panel>
        </fieldset>
      </ActionForm>
      {history.length > 0 && (
        <div className="mt-4 rounded-md border p-3" data-testid="charge-rules-history">
          <h3 className="text-sm font-medium">{t("history.title")}</h3>
          <ol className="mt-2 space-y-1 text-sm">
            {history.map((h, i) => {
              const who =
                h.actor === null
                  ? t("history.system")
                  : (names[h.actor] ?? t("history.formerMember"));
              const line =
                h.kind === "dayCounting"
                  ? t("history.dayCounting", {
                      who,
                      value: h.value === "periods_24h" ? t("periods24h") : t("calendarDays"),
                    })
                  : h.kind === "grace"
                    ? t("history.grace", { who, minutes: h.minutes })
                    : h.on
                      ? t("history.lateHourlyOn", { who })
                      : t("history.lateHourlyOff", { who });
              return (
                <li key={`${h.at}-${i}`} className="flex flex-wrap justify-between gap-x-3">
                  <span>{line}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {format.dateTime(new Date(h.at), { dateStyle: "medium", timeStyle: "short" })}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}

/** The two ways of counting days, as radios each with what it means. */
function DayCountingChoice({
  legend,
  value,
  onChange,
  options,
}: {
  legend: string;
  value: DayCounting;
  onChange: (value: DayCounting) => void;
  options: { value: DayCounting; label: string; help: string }[];
}) {
  const name = "day_counting";
  const error = useFieldError(name);
  return (
    <fieldset
      role="radiogroup"
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy(name, { error })}
      className="space-y-2"
    >
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className={cn(
            "flex min-h-11 cursor-pointer items-start gap-3 rounded-md border p-3 has-checked:border-primary has-checked:bg-highlight",
          )}
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
            className="mt-0.5 size-5 accent-primary"
          />
          <span>
            <span className="block font-medium">{option.label}</span>
            <span className="block text-sm text-muted-foreground">{option.help}</span>
          </span>
        </label>
      ))}
      {error && (
        <p id={`${name}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
