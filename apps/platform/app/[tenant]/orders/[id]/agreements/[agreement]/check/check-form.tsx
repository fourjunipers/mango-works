"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { FocusedAlert } from "@/components/focused-alert";
import { Button } from "@/components/ui/button";
import type { CheckAnswer, CheckRow } from "@/lib/agreement/check";
import type { DetailField } from "@/lib/agreement/details";
import { answered } from "@/lib/no-answer";
import { saveChecked } from "./actions";

type Refusal = Extract<CheckAnswer, { ok: false }>["reason"] | "no_answer";
const noAnswer = { ok: false as const, reason: "no_answer" as const };

/** The record and the signed detail side by side, a tick for each that the record takes over. */
export function CheckForm({
  slug,
  agreementId,
  rows,
  seen,
  back,
}: {
  slug: string;
  agreementId: string;
  /** Nationalities by name already, in the staff's language. */
  rows: (CheckRow & { nowShown: string; signedShown: string })[];
  /** The copy of the record these rows show; empty when there is none to save into. */
  seen: string;
  back: string;
}) {
  const t = useTranslations("Agreements.checkPage");
  const tA = useTranslations("Agreements");
  const router = useRouter();
  const [ticked, setTicked] = useState(() => rows.filter((row) => row.ticked).map((row) => row.field));
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<{ reason: Refusal } | null>(null);
  const toggle = (field: DetailField, on: boolean) =>
    setTicked((now) => (on ? [...now, field] : now.filter((one) => one !== field)));
  const done = async () => {
    setSending(true);
    setRefused(null);
    const answer = await answered<CheckAnswer | typeof noAnswer>(
      () => saveChecked(slug, agreementId, { save: ticked, seen }),
      noAnswer,
      30_000,
    );
    if (answer.ok) return window.location.replace(back);
    setSending(false);
    setRefused({ reason: answer.reason });
    // The record as it is now, beside what was signed.
    if (answer.reason === "stale") router.refresh();
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!sending) void done();
      }}
    >
      <ul className="space-y-3">
        {rows.map((row) => (
          <li key={row.field} data-testid={`check-${row.field}`} className="rounded-lg border bg-card p-4">
            <h2 className="font-semibold">{t(`field.${row.field}`)}</h2>
            <dl className="mt-2 grid grid-cols-2 gap-4">
              {(["now", "signed"] as const).map((side) => (
                <div key={side} data-side={side} className="min-w-0">
                  <dt className="text-sm text-muted-foreground">{t(side === "now" ? "now" : "typed")}</dt>
                  <dd className="wrap-anywhere whitespace-pre-line">
                    {row[side] === "" ? (
                      <span className="text-muted-foreground">{tA("empty")}</span>
                    ) : side === "now" ? (
                      row.nowShown
                    ) : (
                      row.signedShown
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            {(row.field === "name" || row.signed === "") && (
              <p className="mt-2 text-sm">{t(row.field === "name" ? "name" : "emptied")}</p>
            )}
            <label className="mt-1 flex min-h-11 items-center gap-3">
              <input
                type="checkbox"
                className="size-5 accent-primary"
                checked={ticked.includes(row.field)}
                disabled={sending || seen === ""}
                onChange={(event) => toggle(row.field, event.target.checked)}
              />
              {t("save", { field: t(`field.${row.field}`) })}
            </label>
          </li>
        ))}
      </ul>
      {refused && (
        <FocusedAlert answer={refused} className="mt-4 rounded-lg bg-destructive/10 px-3 py-2.5 text-destructive">
          {t(`refusal.${refused.reason}`)}
        </FocusedAlert>
      )}
      {/* A record that can't be read: only a fresh page helps. */}
      {refused?.reason !== "unread" && (
        <Button type="submit" data-testid="check-done" disabled={sending} className="mt-4 h-12 w-full text-base sm:w-auto sm:px-8">
          {t(sending ? "working" : "done")}
        </Button>
      )}
    </form>
  );
}
