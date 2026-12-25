"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { makePaperAction } from "@/app/[tenant]/papers/actions";
import { FocusedAlert } from "@/components/focused-alert";
import { Button } from "@/components/ui/button";
import { answered } from "@/lib/no-answer";
import type { MakeAnswer } from "@/lib/papers-data";
import { PaperLinks } from "./paper-links";

/**
 * "Make paper", for a payment whose paper is missing. The new number stands
 * where the button was, with Show and Print; a refusal says what to do.
 */
export function MakePaper({ slug, paymentId }: { slug: string; paymentId: string }) {
  const t = useTranslations("Papers.make");
  const router = useRouter();
  const [answer, setAnswer] = useState<MakeAnswer | null>(null);
  const [pending, start] = useTransition();
  const made = answer?.ok ? answer.papers.find((p) => p.paymentId === paymentId) : undefined;
  if (made)
    return (
      <span className="flex flex-wrap items-center gap-x-2">
        <span role="status">{t("done", { code: made.code })}</span>
        <PaperLinks slug={slug} id={made.id} code={made.code} />
      </span>
    );
  return (
    <span className="block">
      <Button
        type="button"
        variant="outline"
        className="h-11 px-3"
        disabled={pending}
        focusableWhenDisabled
        onClick={() => {
          if (pending) return;
          start(async () => {
            setAnswer(
              await answered<MakeAnswer>(() => makePaperAction(slug, paymentId), {
                ok: false,
                reason: "no_answer",
              }),
            );
            router.refresh();
          });
        }}
      >
        {t(pending ? "working" : "button")}
      </Button>
      {answer && !answer.ok && !pending && (
        <FocusedAlert answer={answer} className="mt-1 text-sm text-destructive">
          {t(`refused.${answer.reason}`)}
        </FocusedAlert>
      )}
    </span>
  );
}
