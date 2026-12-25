"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import type { OpenDay, PageRead, WallTimes } from "@mango/booking/booking-page";
import { inputClass } from "@/components/form";
import { dayWords, halfHours, monthWords, near } from "@/lib/booking-page-words";

const DAY = 86_400_000;
const plusDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/**
 * Pickup, return and how many bikes. Only the shop's open days and times are
 * there to be chosen. A change opens the page for it; the bikes below follow.
 */
export function When({
  shop,
  days,
  times,
  bikes,
  most,
}: {
  shop: string;
  days: OpenDay[];
  times: WallTimes;
  bikes: number;
  most: PageRead["limits"];
}) {
  const t = useTranslations("Book");
  const router = useRouter();
  const [shown, setShown] = useState({ ...times, bikes });
  const [pending, startTransition] = useTransition();
  const [fromDay, fromTime] = shown.from.split("T");
  const [toDay, toTime] = shown.to.split("T");
  const of = (date: string) => days.find((day) => day.date === date)!;
  const returns = (from: string) => days.filter((day) => day.date > from && day.date <= plusDays(from, most.days));

  function go(next: { from: string; to: string; bikes: number }) {
    setShown(next);
    startTransition(() =>
      router.replace(
        `/book/${shop}?${new URLSearchParams({ from: next.from, to: next.to, n: String(next.bikes) })}`,
        { scroll: false },
      ),
    );
  }
  function pickup(date: string, time: string) {
    const at = near(time, of(date).pickup!);
    // The return keeps its day while that still fits; its time follows the pickup's.
    const possible = returns(date);
    const back = possible.find((day) => day.date === toDay) ?? possible[0];
    if (back) go({ ...shown, from: `${date}T${at}`, to: `${back.date}T${near(at, back.back)}` });
  }

  const select = (id: string, label: string, value: string, onChange: (value: string) => void, options: React.ReactNode) => (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        className={`${inputClass} mt-1 text-base`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options}
      </select>
    </div>
  );
  const startDays = days.filter((day) => day.pickup && returns(day.date).length > 0);
  return (
    <div aria-busy={pending} className="space-y-3">
      <div className="grid grid-cols-[1fr_7rem] gap-3">
        {select("from-day", t("pickup"), fromDay, (d) => pickup(d, fromTime), <Days days={startDays} />)}
        {select("from-time", t("time"), fromTime, (time) => pickup(fromDay, time), <Times span={of(fromDay).pickup!} />)}
        {select("to-day", t("return"), toDay, (d) => go({ ...shown, to: `${d}T${near(toTime, of(d).back)}` }), <Days days={returns(fromDay)} />)}
        {select("to-time", t("time"), toTime, (time) => go({ ...shown, to: `${toDay}T${time}` }), <Times span={of(toDay).back} />)}
      </div>
      {most.bikes > 1 &&
        select(
          "bikes",
          t("howMany"),
          String(shown.bikes),
          (n) => go({ ...shown, bikes: Number(n) }),
          Array.from({ length: most.bikes }, (_, n) => (
            <option key={n} value={n + 1}>
              {n + 1}
            </option>
          )),
        )}
      <p className="text-xs text-muted-foreground" role="status">
        {pending ? t("looking") : t("shopTime")}
      </p>
    </div>
  );
}

function Days({ days }: { days: OpenDay[] }) {
  const locale = useLocale();
  const months = [...new Set(days.map((day) => day.date.slice(0, 7)))];
  return months.map((month) => (
    <optgroup key={month} label={monthWords(month, locale)}>
      {days
        .filter((day) => day.date.startsWith(month))
        .map(({ date }) => (
          <option key={date} value={date}>
            {dayWords(date, locale)}
          </option>
        ))}
    </optgroup>
  ));
}
const Times = ({ span }: { span: { first: string; last: string } }) =>
  halfHours(span).map((time) => (
    <option key={time} value={time}>
      {time}
    </option>
  ));
