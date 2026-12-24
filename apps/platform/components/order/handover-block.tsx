"use client";

import { useTranslations } from "next-intl";
import { usePersonName } from "@/components/person-name";
import { Button } from "@/components/ui/button";
import {
  drivenBetween,
  totalDriven,
  type CheckRecord,
  type HandoverLine,
} from "@/lib/handover-checks";
import { Plate } from "./bits";
import { useOrderFormat } from "./format";
import { useHandoverWords } from "./handover-words";

/** The record "Correct reading" was pressed under. */
export type Correcting = { inspectionId: string; kind: "out" | "in" };

/**
 * A vehicle rental's Check-out / Check-in block on the order page (check-out
 * PR 2, plan 1.4): one line per vehicle (two after a swap), and the total
 * driven when there is more than one. A record that is not there reads "No
 * reading", as one with nothing in it does. `onCorrect`: an owner or a
 * manager gets "Correct reading" under each record there is (check-out PR 3).
 */
export function HandoverBlock({
  lines,
  currency,
  timeZone,
  onCorrect,
}: {
  lines: HandoverLine[];
  currency: string;
  timeZone: string;
  onCorrect?: (record: Correcting) => void;
}) {
  const t = useTranslations("HandoverChecks");
  const words = useHandoverWords();
  if (lines.length === 0) return null;
  return (
    <section
      data-testid="handover-block"
      aria-label={t("block")}
      className="mx-1 mb-3 rounded-lg border p-3 text-sm"
    >
      <h3 className="text-xs font-medium text-muted-foreground">{t("block")}</h3>
      <ul className="mt-1 flex flex-col gap-3">
        {lines.map((l) => (
          <li key={l.reservationId} data-testid={`handover-${l.reservationId}`}>
            {l.plate && lines.length > 1 && (
              <p className="mb-1">
                <Plate>{l.plate}</Plate>
              </p>
            )}
            <div className="grid gap-x-6 gap-y-2 sm:grid-cols-3">
              <Side
                label={t("checkOut")}
                record={l.out}
                plate={l.plate}
                currency={currency}
                timeZone={timeZone}
                onCorrect={onCorrect && ((inspectionId) => onCorrect({ inspectionId, kind: "out" }))}
              />
              {l.returned && (
                <>
                  <Side
                    label={t("checkIn")}
                    record={l.in}
                    plate={l.plate}
                    currency={currency}
                    timeZone={timeZone}
                    onCorrect={onCorrect && ((inspectionId) => onCorrect({ inspectionId, kind: "in" }))}
                  />
                  <p data-testid="driven">
                    <span className="block text-xs text-muted-foreground">{t("driven")}</span>
                    <span className="font-medium tabular-nums">
                      {words.driven(drivenBetween(l.out, l.in))}
                    </span>
                  </p>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
      {lines.length > 1 && lines.every((l) => l.returned) && (
        <p className="mt-3 border-t pt-2" data-testid="driven-total">
          {t("drivenTotal")}{" "}
          <span className="font-medium tabular-nums">{words.driven(totalDriven(lines))}</span>
        </p>
      )}
    </section>
  );
}

function Side({
  label,
  record: r,
  plate,
  currency,
  timeZone,
  onCorrect,
}: {
  label: string;
  record: CheckRecord | null;
  plate: string | null;
  currency: string;
  timeZone: string;
  onCorrect?: (inspectionId: string) => void;
}) {
  const t = useTranslations("HandoverChecks");
  const words = useHandoverWords();
  const person = usePersonName();
  const f = useOrderFormat(currency, timeZone);
  // Nothing was entered (or there is no record): plain "No reading".
  const entered = r !== null && (r.km !== null || r.reason !== null || r.fuel !== null);
  return (
    <div className="min-w-0">
      <span className="block text-xs text-muted-foreground">{label}</span>
      <span className="block font-medium break-words tabular-nums">{words.reading(r)}</span>
      {entered && (
        <span className="block">
          {r.fuel === null ? t("fuelNotRecorded") : t("fuelLevel", { level: words.fuel(r.fuel) })}
        </span>
      )}
      {r && (
        <span className="block text-xs break-words text-muted-foreground">
          {t(r.corrected ? "correctedWhoWhen" : "whoWhen", {
            who: r.by === null ? t("formerMember") : (person(r.by) ?? ""),
            when: f.short(r.at),
          })}
        </span>
      )}
      {r?.id && onCorrect && (
        <Button
          type="button"
          variant="outline"
          className="mt-1 h-11 sm:h-8"
          data-testid="correct-reading"
          aria-label={[t("correct"), label, plate].filter(Boolean).join(", ")}
          onClick={() => onCorrect(r.id!)}
        >
          {t("correct")}
        </Button>
      )}
    </div>
  );
}
