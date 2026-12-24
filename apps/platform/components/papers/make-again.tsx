"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { makeAgainAction } from "@/app/[tenant]/papers/to/[order]/actions";
import { Panel } from "@/components/action-form";
import { FocusedAlert } from "@/components/focused-alert";
import { inputClass } from "@/components/form";
import { OrderSheet } from "@/components/order/sheet";
import { Button } from "@/components/ui/button";
import { answered } from "@/lib/no-answer";
import type { PaperKindCode } from "@/lib/papers-kinds";
import type { AgainAnswer, PaperTo } from "@/lib/papers-buyer";
import { PaperToLines } from "./buyer-form";
import { oneTab, PaperLinks, paperHref } from "./paper-links";

type Paper = { id: string; code: string; kind: PaperKindCode; canceled: boolean };

/**
 * "Make the paper again", owner and manager: it shows who the new one will
 * be made out to and sends exactly that. An invoice or a receipt only; the
 * others follow theirs. "Print the original again" is there for every kind,
 * and nothing at all for a canceled one. NOT YET TRIED ON THE DATABASE: see
 * lib/papers-buyer.ts.
 */
export function MakeAgain({ slug, papers, to }: { slug: string; papers: Paper[]; to: PaperTo }) {
  const t = useTranslations("Papers.again");
  const router = useRouter();
  const [paper, setPaper] = useState<Paper | null>(null);
  const [reason, setReason] = useState("");
  const [answer, setAnswer] = useState<AgainAnswer | null>(null);
  const [pending, setPending] = useState(false);
  const close = () => setPaper(null);
  const good = papers.filter((p) => !p.canceled);
  if (good.length === 0 && !answer) return null;
  return (
    <Panel title={t("title")} intro={t("help")}>
      <div className="space-y-3 text-sm">
        {answer?.ok && (
          <ul role="status" className="rounded-md bg-leaf-soft p-3">
            {answer.papers.map((p) => (
              <li key={p.id}>
                {t("done", { code: p.code, replaces: p.replaces })}{" "}
                <PaperLinks slug={slug} id={p.id} code={p.code} />
              </li>
            ))}
          </ul>
        )}
        {answer && !answer.ok && (
          <FocusedAlert answer={answer} className="text-destructive">
            {t(`refused.${answer.reason}`, { code: answer.code ?? "" })}
          </FocusedAlert>
        )}
        <ul className="divide-y">
          {good.map((p) => (
            <li key={p.id} data-testid="again-paper" className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className="font-medium tabular-nums">{p.code}</span>
              <a
                href={`${paperHref(slug, p.id)}?print=original`}
                target="_blank"
                rel="noopener"
                onClick={oneTab}
                className="inline-flex min-h-11 items-center underline underline-offset-4"
              >
                {t("original")}
              </a>
              {(p.kind === "TI" || p.kind === "RC") && (
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 px-3"
                  onClick={() => {
                    setAnswer(null);
                    setReason("");
                    setPaper(p);
                  }}
                >
                  {t("button")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </div>
      <OrderSheet
        open={paper !== null}
        onClose={close}
        title={t("askTitle", { code: paper?.code ?? "" })}
        locked={pending}
      >
        <p>{t("ask")}</p>
        <div className="my-3 rounded-md border p-3">
          <PaperToLines to={to} />
        </div>
        <p className="text-sm text-muted-foreground">{t("amounts", { code: paper?.code ?? "" })}</p>
        <label className="mt-3 block space-y-1.5 text-sm font-medium">
          <span className="block">{t("reason")}</span>
          <input
            className={inputClass}
            maxLength={500}
            autoComplete="off"
            value={reason}
            readOnly={pending}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" className="h-11 px-4" disabled={pending} onClick={close}>
            {t("no")}
          </Button>
          <Button
            type="button"
            className="h-11 px-4"
            disabled={pending}
            onClick={async () => {
              if (!paper) return;
              setPending(true);
              const said = await answered<AgainAnswer>(
                () => makeAgainAction(slug, paper.id, to, reason),
                { ok: false, reason: "no_answer" },
              );
              // Together: a dialog that closes while still locked opens again.
              setPending(false);
              close();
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
