"use client";

import { useTranslations } from "next-intl";
import { defaultTimeStep, timeOptions } from "@/lib/order-view";
import { fromLocalInput, toLocalInput } from "@/lib/shop-time";
import { cn } from "@/lib/utils";

const field =
  "h-11 rounded-md border border-input bg-card px-2 text-base font-semibold tabular-nums outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 sm:h-10";

/**
 * A date and a time in the shop's time zone, the time stepped by the shop's
 * setting (`tenants.time_step_minutes`, §9.1: 1, 5, 10, 15, 30 or 60 minutes,
 * default 15). A 1-minute step uses the browser's time field; the others a
 * list. A stored time off the step stays in the list, so nothing is lost.
 * Controlled: `value` and `onChange` are ISO instants.
 */
export function DateTimePicker({
  id,
  label,
  value,
  timeZone,
  stepMinutes = defaultTimeStep,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  timeZone: string;
  stepMinutes?: number;
  disabled?: boolean;
  onChange?: (iso: string) => void;
}) {
  const t = useTranslations("OrderPage.picker");
  const local = toLocalInput(new Date(value), timeZone);
  const [date, time] = local.split("T");
  const emit = (nextDate: string, nextTime: string) => {
    const instant = fromLocalInput(`${nextDate}T${nextTime}`, timeZone);
    if (instant) onChange?.(instant.toISOString());
  };
  const options = timeOptions(stepMinutes);
  if (!options.includes(time)) options.push(time);
  options.sort();

  return (
    <fieldset className="min-w-0" disabled={disabled}>
      <legend className="mb-0.5 text-[0.7rem] font-semibold tracking-wider text-muted-foreground uppercase">
        {label}
      </legend>
      <div className="flex gap-1">
        <input
          id={`${id}-date`}
          type="date"
          aria-label={`${label}: ${t("date")}`}
          value={date}
          onChange={(e) => e.target.value && emit(e.target.value, time)}
          className={cn(field, "w-[9.5rem]")}
        />
        {stepMinutes === 1 ? (
          <input
            id={`${id}-time`}
            type="time"
            step={60}
            aria-label={`${label}: ${t("time")}`}
            value={time}
            onChange={(e) => e.target.value && emit(date, e.target.value)}
            className={cn(field, "w-[6.5rem]")}
          />
        ) : (
          <select
            id={`${id}-time`}
            aria-label={`${label}: ${t("time")}`}
            value={time}
            onChange={(e) => emit(date, e.target.value)}
            className={cn(field, "w-[5.75rem]")}
            data-step={stepMinutes}
          >
            {options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        )}
      </div>
    </fieldset>
  );
}
