"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Panel } from "@/components/action-form";
import { FocusedAlert } from "@/components/focused-alert";
import { OrderSheet } from "@/components/order/sheet";
import { paperHref } from "@/components/papers/paper-links";
import { Button } from "@/components/ui/button";
import { answered } from "@/lib/no-answer";
import { sampleDrawn, type SampleLook } from "@/lib/papers-sample";
import type { PaperSettings, SwitchAnswer } from "@/lib/papers-settings";
import { switchPapersOnAction } from "./actions";

/**
 * The switch nobody can undo: it says so first, shows one sample with the
 * shop's own saved details, and asks once more. The button waits until that
 * sample really came back drawn (lib/papers-sample.ts): a press isn't enough.
 */
export function SwitchPapers({ slug, settings }: { slug: string; settings: PaperSettings }) {
  const t = useTranslations("Settings.papers.switch");
  const router = useRouter();
  const [look, setLook] = useState<SampleLook | "drawing" | null>(null);
  const seen = look !== null && look !== "drawing" && look.ok;
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<SwitchAnswer | null>(null);
  const [pending, setPending] = useState(false);
  const first =
    settings.legalName === "" || settings.address === ""
      ? "first"
      : settings.vatRegistered && settings.taxId === ""
        ? "firstTaxId"
        : null;
  const sample = `${paperHref(slug, "sample")}?version=${encodeURIComponent(settings.version ?? "")}`;
  return (
    <Panel title={t("title")}>
      <div className="space-y-3 text-sm" data-testid="switch-papers">
        <p className="rounded-md border border-highlight-border bg-highlight p-3 font-medium text-highlight-foreground">
          {t("once")}
        </p>
        {first ? (
          <p>{t(first)}</p>
        ) : (
          <>
            <p>{t("look")}</p>
            <a
              href={sample}
              target="_blank"
              rel="noopener"
              onClick={async () => {
                setLook("drawing");
                setLook(await sampleDrawn(sample));
              }}
              className="inline-flex h-11 items-center rounded-lg border bg-background px-4 font-medium hover:bg-muted"
            >
              {t("sample")}
            </a>
            {look === "drawing" && <p role="status">{t("drawing")}</p>}
            {look !== null && look !== "drawing" && !look.ok && (
              <FocusedAlert answer={look} className="text-destructive">
                {look.why ?? t("notDrawn")}
              </FocusedAlert>
            )}
            <p>{t("then")}</p>
            <Button
              type="button"
              className="h-11 px-4"
              disabled={!seen || pending}
              onClick={() => {
                setAnswer(null);
                setAsking(true);
              }}
            >
              {t("button")}
            </Button>
          </>
        )}
        {answer && !answer.ok && (
          <FocusedAlert
            answer={answer}
            className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-destructive"
          >
            {t(`refused.${answer.reason}`)}
          </FocusedAlert>
        )}
      </div>
      <OrderSheet
        open={asking}
        onClose={() => setAsking(false)}
        title={t("askTitle")}
        locked={pending}
      >
        <p>{t("ask")}</p>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            className="h-11 px-4"
            disabled={pending}
            onClick={() => setAsking(false)}
          >
            {t("no")}
          </Button>
          <Button
            type="button"
            className="h-11 px-4"
            disabled={pending}
            onClick={async () => {
              setPending(true);
              const said = await answered<SwitchAnswer>(
                () => switchPapersOnAction(slug, settings.version),
                { ok: false, reason: "no_answer" },
              );
              // Together: a dialog that closes while still locked opens again.
              setPending(false);
              setAsking(false);
              setAnswer(said);
              router.refresh();
            }}
          >
            {t(pending ? "working" : "yes")}
          </Button>
        </div>
      </OrderSheet>
    </Panel>
  );
}
