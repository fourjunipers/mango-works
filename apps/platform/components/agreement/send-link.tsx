"use client";

import { unstable_rethrow, useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  eraseSigned,
  makeAgreementLink,
  withdrawAgreementLink,
  type LinkDone,
  type LinkProblem,
  type MadeAgreementLink,
} from "@/app/[tenant]/orders/[id]/agreement-link-actions";
import { inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { Language } from "@/lib/agreement/form";
import { moment } from "@/lib/agreement/show";
import type { SentLink } from "@/lib/agreement/signed";

/**
 * The agreement's link on the order: make one and share it, how the last one
 * stands, and take back what was signed with one. The link itself is only in
 * SendLink's memory, from the one answer that brought it.
 */
type About = { slug: string; orderId: string };
type Problem = LinkProblem | "unknown";
const button = "h-11 sm:h-9";
const form = ({ slug, orderId }: About, more: Record<string, string> = {}) => {
  const data = new FormData();
  for (const [key, value] of Object.entries({ slug, order: orderId, ...more })) data.set(key, value);
  return data;
};

function Told({ problem }: { problem: Problem }) {
  const t = useTranslations("Agreements.link.problem");
  return (
    <p role="alert" className="mt-2 text-sm text-destructive">
      {t(problem)}
    </p>
  );
}

/** Makes a link as it appears, once, and offers it to the device's own share list. `current`: the order's open link. */
export function SendLink({ slug, orderId, timeZone, current }: About & { timeZone: string; current: string | null }) {
  const t = useTranslations("Agreements.link");
  const [answer, setAnswer] = useState<{ made: MadeAgreementLink } | { problem: Problem } | null>(null);
  const asked = useRef(false);
  const router = useRouter();
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    makeAgreementLink(form({ slug, orderId })).then(setAnswer, (error) => {
      unstable_rethrow(error);
      // Whether one was made, the order says when it is read again.
      setAnswer({ problem: "unknown" });
      router.refresh();
    });
  }, [slug, orderId, router]);

  if (!answer)
    return (
      <p role="status" className="mt-2 text-sm text-muted-foreground">
        {t("making")}
      </p>
    );
  if ("problem" in answer) return <Told problem={answer.problem} />;
  return <Made made={answer.made} timeZone={timeZone} current={current} />;
}

export function Made({ made, timeZone, current }: { made: MadeAgreementLink; timeZone: string; current: string | null }) {
  const t = useTranslations("Agreements.link");
  const locale = useLocale() as Language;
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const sharing = useRef(false);
  // Once the order was read with this link open on it, anything else there means that this one is over.
  const [seen, setSeen] = useState(false);
  if (!seen && current === made.id) setSeen(true);
  useEffect(() => top.current?.focus(), []);
  if (seen && current !== made.id) return null;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(made.link);
      setCopied("yes");
    } catch {
      setCopied("failed");
      box.current?.select();
    }
  };
  const share = async () => {
    // One share list at a time: a second press waits for the first.
    if (sharing.current) return;
    sharing.current = true;
    try {
      await navigator.share({ text: made.link });
    } catch (error) {
      // Closed without choosing: nothing went wrong.
      if ((error as { name?: string } | null)?.name !== "AbortError") setCopied("failed");
    } finally {
      sharing.current = false;
    }
  };
  return (
    <div data-testid="agreement-link-made" className="mt-3 space-y-2">
      <div ref={top} role="status" tabIndex={-1} className="text-sm outline-none">
        <p>{t("ready", { time: moment(made.until, timeZone, locale) })}</p>
        <p className="text-muted-foreground">{t("onlyNow")}</p>
      </div>
      <input
        ref={box}
        readOnly
        // The browser must not keep it with the tab.
        autoComplete="off"
        aria-label={t("label")}
        value={made.link}
        onFocus={(event) => event.target.select()}
        className={inputClass}
      />
      <div className="flex flex-wrap gap-2">
        {canShare && (
          <Button type="button" className={button} onClick={share}>
            {t("share")}
          </Button>
        )}
        <Button type="button" variant={canShare ? "outline" : "default"} className={button} onClick={copy}>
          {t(copied === "yes" ? "copied" : "copy")}
        </Button>
      </div>
      {copied === "failed" && (
        <p role="alert" className="text-sm">
          {t("copyFailed")}
        </p>
      )}
    </div>
  );
}

/** One press that takes something back. */
function useTaking(take: () => Promise<LinkDone>) {
  const router = useRouter();
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, start] = useTransition();
  const press = () =>
    start(async () => {
      setProblem(null);
      let done: LinkDone | { problem: Problem };
      try {
        done = await take();
      } catch (error) {
        unstable_rethrow(error);
        done = { problem: "unknown" };
        router.refresh();
      }
      start(() => setProblem("problem" in done ? done.problem : null));
    });
  return { press, busy, problem };
}

const ended: Partial<Record<SentLink["state"], "withdrawn" | "over" | "refused" | "customer" | "maker">> = {
  withdrawn: "withdrawn",
  expired: "over",
  pickup: "over",
  refused: "refused",
  customer: "customer",
  maker: "maker",
};

/** How the last link stands. Signed, or the order canceled: the card says that already. */
export function LinkStanding({ slug, orderId, link, timeZone }: About & { link: SentLink; timeZone: string }) {
  const t = useTranslations("Agreements.link");
  const locale = useLocale() as Language;
  const { press, busy, problem } = useTaking(() => withdrawAgreementLink(form({ slug, orderId }, { link: link.id })));
  const why = ended[link.state];
  if (link.state !== "open" && !why) return null;
  return (
    <div data-testid="agreement-link-standing" data-state={link.state} className="mt-3 text-sm">
      {link.state === "open" ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p>{t("open", { time: moment(link.until, timeZone, locale) })}</p>
          <Button type="button" variant="outline" className={button} disabled={busy} onClick={press}>
            {t("withdraw")}
          </Button>
        </div>
      ) : (
        <p className="text-muted-foreground">{t(`ended.${why!}`)}</p>
      )}
      {problem && <Told problem={problem} />}
    </div>
  );
}

/** "Withdraw and erase", asked once more: it can't be undone. And a second time while a bike is out. */
export function EraseSigned({ slug, orderId, agreementId }: About & { agreementId: string }) {
  const t = useTranslations("Agreements");
  const [asks, setAsks] = useState<"erase" | "bikeOut" | null>(null);
  const { press, busy, problem } = useTaking(async () => {
    const more: Record<string, string> = asks === "bikeOut" ? { out: "yes" } : {};
    const done = await eraseSigned(form({ slug, orderId }, { agreement: agreementId, ...more }));
    if (!("bikeOut" in done)) return done;
    setAsks("bikeOut");
    return { ok: true };
  });
  const back = (
    <Button key="back" type="button" variant="outline" className={button} disabled={busy} onClick={() => setAsks(null)}>
      {t("back")}
    </Button>
  );
  const erase = (
    <Button key="erase" type="button" variant="destructive" className={button} disabled={busy} onClick={press}>
      {t("link.eraseYes")}
    </Button>
  );
  return (
    <div className="mt-2">
      {asks ? (
        // The second question is a new one, with Back where Erase was: a double press doesn't answer both.
        <div key={asks} role="alert" data-asks={asks} className="rounded-lg border border-destructive/40 p-3 text-sm">
          <p className={asks === "bikeOut" ? "font-medium text-destructive" : undefined}>
            {t(asks === "bikeOut" ? "link.eraseOutAsk" : "link.eraseAsk")}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">{asks === "bikeOut" ? [back, erase] : [erase, back]}</div>
        </div>
      ) : (
        <Button type="button" variant="outline" className={button} onClick={() => setAsks("erase")}>
          {t("link.erase")}
        </Button>
      )}
      {problem && <Told problem={problem} />}
    </div>
  );
}
