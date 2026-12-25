"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type RefObject,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { TriangleAlert } from "lucide-react";
import { mergeCustomers } from "@/app/[tenant]/customers/actions";
import { FocusedAlert } from "@/components/focused-alert";
import { Chip, OrderCard } from "@/components/order/bits";
import { Button } from "@/components/ui/button";
import {
  afterLostAnswer,
  mergeDetails,
  mergePlan,
  tellApart,
  type MergeField,
  type MergeRead,
  type MergeRefusal,
  type MergeSide,
} from "@/lib/customer-merge";
import { answered } from "@/lib/no-answer";
import { cn } from "@/lib/utils";
import { useLive } from "./use-live";

const lostAnswer: MergeRefusal = { ok: false, reason: "no_answer" };
/** It may have been merged: true whatever is chosen or ticked afterwards. */
const mayBeMerged = (refusal: MergeRefusal) => refusal.reason === "no_answer" || !!refusal.unsure;

/** The two by name; two with the same name also by what tells them apart. */
function useNames(first?: MergeSide, second?: MergeSide) {
  const t = useTranslations("Customers.merge");
  const by = first && second ? tellApart(first, second) : null;
  return (side: MergeSide) => {
    const name = side.shown.full_name ?? "";
    if (by === null) return name;
    const known = {
      phone: () => side.shown.phone ?? t("noPhone"),
      email: () => side.shown.email ?? t("noEmail"),
      orders: () => t("has", { count: side.orders }),
      place: () => t("place", { place: side === first ? "first" : "second" }),
    };
    return t("who", { name, by: known[by]() });
  };
}

/**
 * Merging two customers: which one stays, and everything that follows from
 * it, said before the button. The page is drawn again after a merge (the
 * two are one by then), so this holds every state it can be in.
 */
export function MergeScreen({ slug, read }: { slug: string; read: MergeRead }) {
  const t = useTranslations("Customers.merge");
  const tC = useTranslations("Customers");
  const router = useRouter();
  const [keepId, setKeepId] = useState(read.ok ? read.sides[0].id : null);
  const [doneFor, setDoneFor] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<MergeRefusal | null>(null);
  /** The list that was ticked, whole: any change to it takes the tick away. */
  const [ticked, setTicked] = useState<string | null>(null);
  const [unticked, setUnticked] = useState(false);
  /** Details the database named, and for which two copies. */
  const [named, setNamed] = useState<{ pair: string; fields: MergeField[] } | null>(null);
  /** Whose passport number stays, chosen for these two copies. Nothing is chosen for them. */
  const [chosen, setChosen] = useState<{ copies: string; id: string } | null>(null);
  const [unchosen, setUnchosen] = useState(false);
  const numbers = useRef<HTMLInputElement>(null);
  /** Whose number was replaced and not put back. It stays on the page, after Reload too. */
  const [changed, setChanged] = useState<{ id: string; name: string } | null>(null);
  /** A press for these two got no answer: they may be one already. */
  const [lost, setLost] = useState(false);
  const [merging, startMerging] = useTransition();
  const [reading, startReading] = useTransition();
  const tick = useRef<HTMLInputElement>(null);
  const choice = useRef<HTMLInputElement>(null);
  const toChoice = useRef(false);
  const ids = useId();
  const live = useLive();
  const busy = !live || merging || reading;
  const nameOf = useNames(...(read.ok ? read.sides : []));

  // After Reload the button is gone: the focus goes to the choice, which can
  // take it once the page is read. A refusal instead takes it itself.
  useEffect(() => {
    if (reading || !toChoice.current) return;
    toChoice.current = false;
    choice.current?.focus();
  }, [reading]);
  const reload = () => {
    setRefusal(null);
    toChoice.current = true;
    startReading(() => router.refresh());
  };
  const keepWarning = () => setRefusal((said) => (said && mayBeMerged(said) ? said : null));

  if (doneFor)
    return (
      <div role="status" data-testid="merge-done" className="rounded-lg border bg-card p-4 text-sm">
        <p>{t("done")}</p>
        <Link
          href={doneFor}
          className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
        >
          {t("openKept")}
        </Link>
      </div>
    );
  if (!read.ok)
    return merging ? (
      <p role="status" className="text-sm text-muted-foreground">
        {t("merging")}
      </p>
    ) : (
      <div className="space-y-4">
        {changed && <NumberChanged slug={slug} {...changed} />}
        <MergeRefusalMessage refusal={read} slug={slug} onReload={reload} busy={busy} />
      </div>
    );

  const [first, second] = read.sides;
  const keep = second.id === keepId ? second : first;
  const merge = keep === first ? second : first;
  const pair = [keep.id, keep.updatedAt, merge.id, merge.updatedAt].join(" ");
  const plan = mergePlan(keep, merge, named?.pair === pair ? named.fields : []);
  const list = JSON.stringify([pair, plan.lost]);
  const accepted = plan.lost.length === 0 || ticked === list;
  // The same choice whichever customer stays.
  const copies = [first, second].map((side) => `${side.id} ${side.updatedAt}`).join(" ");
  const numberOf = chosen?.copies === copies ? chosen.id : undefined;
  const numberKnown = !plan.askNumber || numberOf !== undefined;

  const send = () => {
    setUnticked(!accepted);
    setUnchosen(!numberKnown);
    if (!accepted || !numberKnown) {
      keepWarning();
      // The first on the page of what is still missing.
      (numberKnown ? tick : numbers).current?.focus();
      return;
    }
    setRefusal(null);
    startMerging(async () => {
      const answer = await answered(
        () =>
          mergeCustomers(slug, {
            keepId: keep.id,
            mergeId: merge.id,
            keepUpdatedAt: keep.updatedAt,
            mergeUpdatedAt: merge.updatedAt,
            accepted: plan.lost.map((l) => l.field),
            ...(plan.askNumber ? { numberOf } : {}),
          }),
        lostAnswer,
      );
      if (answer.ok) {
        const kept = `/${slug}/customers/${keep.id}?merged=${merge.id}`;
        setDoneFor(kept);
        // Not push: Back must not lead to a merge that is done.
        router.replace(kept);
        return;
      }
      if (answer.reason === "no_answer") setLost(true);
      if (answer.numberChanged) setChanged({ id: keep.id, name: nameOf(keep) });
      setRefusal(afterLostAnswer(answer, lost));
      if (answer.reason === "details_lost") {
        // More would be lost than was shown: both are read and asked about again.
        setNamed({ pair, fields: answer.fields ?? [] });
        setTicked(null);
        startReading(() => router.refresh());
      }
    });
  };

  return (
    <form
      noValidate
      // A browser that fills in what was chosen before a reload would show
      // one customer while the other is kept.
      autoComplete="off"
      className="max-w-2xl space-y-4"
      // Enter in a choice or a tick submits a form. Only the button merges.
      onSubmit={(event) => event.preventDefault()}
    >
      <fieldset disabled={busy} className="space-y-2">
        <legend className="mb-2 font-semibold">{t("which")}</legend>
        {[first, second].map((side) => (
          <SideChoice
            key={side.id}
            side={side}
            group={`${ids}-keep`}
            chosen={side === keep}
            input={side === keep ? choice : undefined}
            onChoose={() => {
              setKeepId(side.id);
              keepWarning();
              setUnticked(false);
            }}
          />
        ))}
      </fieldset>

      <OrderCard title={t("what")}>
        <div className="space-y-3 text-sm" data-testid="merge-plan">
          <p data-testid="merge-becomes" className="break-words">
            {t("becomes", { merged: nameOf(merge), kept: nameOf(keep) })}
          </p>
          <p data-testid="merge-orders" className="font-medium">
            {t("orders", { count: plan.orders })}
          </p>
          {plan.doNotRent !== null && (
            <p
              data-testid="merge-flag"
              className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-destructive"
            >
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 break-words whitespace-pre-line">
                {t("doNotRent", { reason: plan.doNotRent })}
              </span>
            </p>
          )}
          {plan.photos > 0 && <p data-testid="merge-photos">{t("photos", { count: plan.photos })}</p>}
          {plan.filled.length > 0 && (
            <p>
              {t("filled", { fields: plan.filled.map((field) => tC(`field.${field}`)).join(", ") })}
            </p>
          )}
          {plan.notes && <p>{t("notes")}</p>}
          {plan.tags && <p>{t("tags")}</p>}
          {plan.comesBack && <p>{t("comesBack")}</p>}
          {plan.account && <p>{t("account")}</p>}
          {plan.askNumber && (
            <fieldset
              disabled={busy}
              data-testid="merge-number"
              aria-describedby={cn(`${ids}-other`, unchosen && `${ids}-unchosen`)}
              className="min-w-0 rounded-lg border border-highlight-border bg-highlight p-3 text-highlight-foreground"
            >
              <legend className="float-left w-full font-semibold">{t("whichNumber")}</legend>
              <div className="clear-left">
                {[first, second].map((side) => (
                  <label key={side.id} className="flex min-h-11 cursor-pointer items-center gap-3 font-medium">
                    <input
                      ref={side === first ? numbers : undefined}
                      type="radio"
                      name={`${ids}-number`}
                      checked={numberOf === side.id}
                      className="size-5 shrink-0 accent-primary"
                      onChange={() => {
                        setChosen({ copies, id: side.id });
                        setUnchosen(false);
                      }}
                    />
                    <span className="min-w-0 break-words">
                      {side.number?.state === "read"
                        ? t("numberOf", { number: side.number.number, name: nameOf(side) })
                        : t("numberUnreadable", { name: nameOf(side) })}
                    </span>
                  </label>
                ))}
              </div>
              <p id={`${ids}-other`}>{t("numberOther")}</p>
              {unchosen && (
                <p id={`${ids}-unchosen`} role="alert" className="mt-1 text-destructive">
                  {t("numberNeeded")}
                </p>
              )}
            </fieldset>
          )}
          {plan.lost.length > 0 && (
            <div className="rounded-lg border border-highlight-border bg-highlight p-3 text-highlight-foreground">
              <div data-testid="merge-lost" id={`${ids}-lost`}>
                <ul>
                  {plan.lost.map(({ field, value }) => (
                    <li key={field} className="break-words whitespace-pre-line">
                      {t("lost", { field: tC(`field.${field}`), value: value === null ? t("notShown") : value || t("empty") })}
                    </li>
                  ))}
                </ul>{" "}
                <p className="mt-1 font-semibold">{t("willBeLost")}</p>
              </div>{" "}
              <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-3 font-medium">
                <input
                  ref={tick}
                  type="checkbox"
                  checked={accepted}
                  disabled={busy}
                  aria-invalid={unticked || undefined}
                  aria-describedby={cn(`${ids}-lost`, unticked && `${ids}-tick`)}
                  className="size-5 shrink-0 accent-primary"
                  onChange={(event) => {
                    setTicked(event.target.checked ? list : null);
                    setUnticked(false);
                  }}
                />
                <span>{t("tick")}</span>
              </label>
              {unticked && (
                <p id={`${ids}-tick`} role="alert" className="text-destructive">
                  {t("tickNeeded")}
                </p>
              )}
            </div>
          )}
        </div>
      </OrderCard>

      {changed && <NumberChanged slug={slug} {...changed} />}
      {refusal && (
        <MergeRefusalMessage
          refusal={refusal}
          slug={slug}
          keep={keep}
          merge={merge}
          nameOf={nameOf}
          onReload={reload}
          busy={busy}
        />
      )}
      <p className="text-sm font-medium">{t("noUndo")}</p>{" "}
      <Button type="button" className="h-11 w-full sm:w-auto sm:px-8" disabled={busy} onClick={send}>
        {t(merging ? "merging" : "button")}
      </Button>
    </form>
  );
}

/** One of the two, with everything the page has of them, as a choice. */
function SideChoice({
  side,
  group,
  chosen,
  input,
  onChoose,
}: {
  side: MergeSide;
  group: string;
  chosen: boolean;
  input?: RefObject<HTMLInputElement | null>;
  onChoose: () => void;
}) {
  const t = useTranslations("Customers.merge");
  const tC = useTranslations("Customers");
  const id = useId();
  return (
    <label
      data-testid="merge-side"
      className={cn(
        "flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border bg-card p-3 text-sm has-focus-visible:ring-2 has-focus-visible:ring-ring",
        chosen && "border-primary ring-1 ring-primary",
      )}
    >
      <input
        ref={input}
        type="radio"
        name={group}
        checked={chosen}
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-details`}
        className="mt-0.5 size-5 shrink-0 accent-primary"
        onChange={onChoose}
      />
      <span className="min-w-0 flex-1">
        <span id={`${id}-name`} className="block font-medium break-words">
          {side.shown.full_name}
        </span>
        <span id={`${id}-details`} className="block space-y-0.5 text-muted-foreground">
          <span className={cn("block font-medium", chosen ? "text-primary" : "text-foreground")}>
            {t(chosen ? "stays" : "goes")}
          </span>
          {mergeDetails.map(
            (field) =>
              field !== "full_name" &&
              side.shown[field] && (
                <span key={field} className="block break-words whitespace-pre-line">
                  {t("detail", { field: tC(`field.${field}`), value: side.shown[field] })}
                </span>
              ),
          )}
          {side.number && side.number.state !== "none" && (
            <span className="block break-words">
              {t("detail", {
                field: tC("field.passport_number"),
                value: side.number.state === "read" ? side.number.number : tC("number.unreadable"),
              })}
            </span>
          )}
          <span className="block">{t("has", { count: side.orders })}</span>
          {(side.doNotRent || side.archived) && (
            <span className="flex flex-wrap gap-1.5 pt-1">
              {side.doNotRent && <Chip tone="bad">{tC("doNotRent")}</Chip>}
              {side.archived && <Chip>{tC("archived")}</Chip>}
            </span>
          )}
        </span>
      </span>
    </label>
  );
}

/** A merge that failed half way left the other number on this customer. */
function NumberChanged({ slug, id, name }: { slug: string; id: string; name: string }) {
  const t = useTranslations("Customers.merge");
  const tC = useTranslations("Customers");
  return (
    <div
      role="alert"
      data-testid="number-changed"
      className="max-w-2xl rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <p className="break-words">{t("numberChanged", { name })}</p>
      <Link
        href={`/${slug}/customers/${id}`}
        target="_blank"
        rel="noopener"
        className="flex min-h-11 items-center font-medium underline underline-offset-4"
      >
        <span className="min-w-0 break-words">
          {t("openProfile", { name })}
          <span className="sr-only"> ({tC("duplicates.newTab")})</span>
        </span>
      </Link>
    </div>
  );
}

/**
 * Why the two were not merged, in plain words, with the one thing to do
 * next. A profile opens in a new tab, so what was chosen here stays.
 */
export function MergeRefusalMessage({
  refusal,
  slug,
  keep,
  merge,
  nameOf,
  onReload,
  busy = false,
}: {
  refusal: MergeRefusal;
  slug: string;
  /** The two as they are shown; without them the page has no customers. */
  keep?: MergeSide;
  merge?: MergeSide;
  /** How the page calls each, the same as in its sentence. */
  nameOf?: (side: MergeSide) => string;
  onReload?: () => void;
  busy?: boolean;
}) {
  const t = useTranslations("Customers.merge");
  const tC = useTranslations("Customers");
  const own = useNames(keep, merge);
  const { reason, mergedInto, unsure } = refusal;
  const look =
    mayBeMerged(refusal)
      ? [keep]
      : reason === "notes_too_long" || reason === "reason_too_long" || reason === "too_many_tags"
        ? [keep, merge]
        : [];
  return (
    <FocusedAlert
      answer={refusal}
      as="div"
      className="max-w-2xl space-y-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <p data-testid="merge-refusal" data-reason={reason}>
        {/* Why this press failed is true of this press only; of what a lost
            one did, only that it isn't known. */}
        {(!unsure || reason === "no_answer" || reason === "not_allowed") && t(`refusal.${reason}`)}
        {unsure && reason === "not_allowed" && " "}
        {unsure && reason !== "no_answer" && t("unsure")}
      </p>
      {look.map(
        (side) =>
          side && (
            <Link
              key={side.id}
              href={`/${slug}/customers/${side.id}`}
              target="_blank"
              rel="noopener"
              className="flex min-h-11 items-center font-medium underline underline-offset-4"
            >
              <span className="min-w-0 break-words">
                {t("openProfile", { name: (nameOf ?? own)(side) })}
                <span className="sr-only"> ({tC("duplicates.newTab")})</span>
              </span>
            </Link>
          ),
      )}
      {(reason === "stale" || reason === "read_failed") && onReload && (
        <Button
          type="button"
          variant="outline"
          className="h-11 text-foreground"
          disabled={busy}
          onClick={onReload}
        >
          {tC("reload")}
        </Button>
      )}
      {(reason === "merged" || reason === "merged_here") && mergedInto && (
        <Link
          href={`/${slug}/customers/${mergedInto}`}
          className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
        >
          {tC("openMerged")}
        </Link>
      )}
    </FocusedAlert>
  );
}
