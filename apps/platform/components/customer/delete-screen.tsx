"use client";

import { useEffect, useId, useRef, useState, useTransition, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { TriangleAlert } from "lucide-react";
import { deleteCustomer } from "@/app/[tenant]/customers/actions";
import { FocusedAlert } from "@/components/focused-alert";
import { Chip, OrderCard } from "@/components/order/bits";
import { statusTone } from "@/components/order/order-header";
import { Button } from "@/components/ui/button";
import {
  afterLostDelete,
  moneyKey,
  type DeleteAnswer,
  type DeleteRead,
  type DeleteRefusal,
  type Listed,
  type MoneyOrder,
} from "@/lib/customer-delete";
import { formatMoney } from "@/lib/money";
import { answered } from "@/lib/no-answer";
import { MissingPapersWarning, PapersStay } from "@/components/papers/delete-papers";
import type { MissingTaxPapers, PapersRead } from "@/lib/papers-data";
import { ArchiveButton } from "./archive-button";
import { useLive } from "./use-live";

const lostAnswer: DeleteAnswer = { ok: false, reason: "no_answer" };
/** It may have been done: true whatever is ticked afterwards. */
const mayBeDeleted = (refusal: DeleteRefusal) => refusal.reason === "no_answer" || !!refusal.unsure;

/**
 * Deleting a customer: what goes and what stays, said before the button. The
 * page is drawn again after a delete (there is no customer by then), so this
 * holds every state it can be in.
 */
export function DeleteScreen({
  slug,
  read,
  papers = null,
}: {
  slug: string;
  read: DeleteRead;
  /** The tax papers still missing on this customer's orders. */
  papers?: PapersRead<MissingTaxPapers> | null;
}) {
  const t = useTranslations("Customers.delete");
  const router = useRouter();
  const [done, setDone] = useState<{ list: string; left: number | null } | null>(null);
  const [refusal, setRefusal] = useState<DeleteRefusal | null>(null);
  /** The copy (updated_at) "I understand" was ticked for: another copy is to be looked at first. */
  const [understoodFor, setUnderstoodFor] = useState<string | null>(null);
  const [unticked, setUnticked] = useState(false);
  /** The money the database named last. It stays on the page while other refusals come and go. */
  const [money, setMoney] = useState<Listed<MoneyOrder> | null>(null);
  /** moneyKey() of what "Delete anyway" was ticked for: any change takes the tick away. */
  const [accepted, setAccepted] = useState<string | null>(null);
  /** A press got no answer: the customer may be deleted already. */
  const [lost, setLost] = useState(false);
  const [deleting, startDeleting] = useTransition();
  const [reading, startReading] = useTransition();
  const archive = useTransition();
  const [archiving, startArchiving] = archive;
  const tick = useRef<HTMLInputElement>(null);
  const who = useRef<HTMLDivElement>(null);
  const toWho = useRef(false);
  const ids = useId();
  const live = useLive();
  const busy = !live || deleting || reading || archiving;

  // After Reload everything is asked again, as on a page just opened: a
  // second Enter or click must not delete a customer nobody has looked at.
  // The focus goes to the customer, to be read. A refusal takes it itself.
  useEffect(() => {
    if (reading || !toWho.current) return;
    toWho.current = false;
    who.current?.focus();
  }, [reading]);
  const reload = () => {
    setRefusal(null);
    setUnderstoodFor(null);
    setUnticked(false);
    setMoney(null);
    setAccepted(null);
    toWho.current = true;
    startReading(() => router.refresh());
  };

  if (done)
    return (
      <div role="status" data-testid="delete-done" className="rounded-lg border bg-card p-4 text-sm">
        <p>{t("done")}</p>
        <FilesLeft slug={slug} count={done.left} />
        <Link
          href={done.list}
          className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
        >
          {t("toList")}
        </Link>
      </div>
    );
  if (!read.ok)
    return deleting ? (
      <p role="status" className="text-sm text-muted-foreground">
        {t("deleting")}
      </p>
    ) : (
      <DeleteRefusalMessage refusal={read} slug={slug} onReload={reload} busy={busy} />
    );

  const { customer } = read;
  const profile = `/${slug}/customers/${customer.id}`;
  const understood = understoodFor === customer.updatedAt;
  const shown = money && moneyKey(money);
  const anyway = shown !== null && accepted === shown;

  const send = () => {
    setUnticked(!understood);
    if (!understood) {
      setRefusal((said) => (said && mayBeDeleted(said) ? said : null));
      tick.current?.focus();
      return;
    }
    setRefusal(null);
    startDeleting(async () => {
      const said = await answered(
        () =>
          deleteCustomer(slug, {
            customerId: customer.id,
            expectedUpdatedAt: customer.updatedAt,
            accepted: anyway ? shown : null,
          }),
        lostAnswer,
      );
      const answer = said.ok ? said : afterLostDelete(said, lost);
      if (answer.ok) {
        const list = `/${slug}/customers?deleted=${customer.id}`;
        // Done by an earlier press whose answer was lost: what is left isn't known.
        const unknown = !said.ok && !!customer.photos;
        setDone({ list, left: unknown ? null : answer.filesLeft === undefined ? 0 : answer.filesLeft });
        // Not push: Back must not lead to a delete that is done.
        router.replace(list);
        return;
      }
      if (answer.reason === "no_answer") setLost(true);
      if (answer.money) {
        const other = moneyKey(answer.money) !== shown;
        const changed = shown !== null && other;
        // Not only hidden by the comparison: the same amounts may come back.
        if (other) setAccepted(null);
        setMoney(answer.money);
        setRefusal(changed ? { ...answer, changed } : answer);
      } else setRefusal(answer);
    });
  };

  return (
    <form
      noValidate
      // A browser that fills in a tick from before a reload would show one
      // that was never given.
      autoComplete="off"
      className="max-w-2xl space-y-4"
      // Enter in a tick submits a form. Only the button deletes.
      onSubmit={(event) => event.preventDefault()}
    >
      <div
        ref={who}
        data-testid="delete-who"
        role="group"
        tabIndex={-1}
        aria-labelledby={`${ids}-who`}
        aria-describedby={customer.doNotRent ? `${ids}-flag` : undefined}
        className="scroll-mt-24 space-y-3 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4"
      >
        <div id={`${ids}-who`}>
          <p className="text-lg font-semibold break-words">{customer.name}</p>{" "}
          <p className="text-sm text-muted-foreground">{t("orders", { count: customer.orders })}</p>{" "}
        </div>
        {customer.doNotRent && (
          <p
            id={`${ids}-flag`}
            data-testid="delete-flag"
            className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          >
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0">{t("flagged")}</span>
          </p>
        )}
      </div>
      <MissingPapersWarning slug={slug} papers={papers} />
      <OrderCard title={t("erased.title")}>
        <Lines>
          <li>{t("erased.details")}</li>
          {customer.photos !== undefined && <li>{t("erased.number")}</li>}
          {!!customer.photos && <li>{t("erased.photos", { count: customer.photos })}</li>}
          <li>{t("erased.account")}</li>
          <li>{t("erased.flag")}</li>
          <li>{t("erased.history")}</li>
        </Lines>
      </OrderCard>
      <OrderCard title={t("stays.title")}>
        <Lines>
          <li>{t("stays.name")}</li>
          <li>{t("stays.orders")}</li>
          <PapersStay papers={papers} />
          <li>{t("stays.typed")}</li>
          <li>{t("stays.history")}</li>
        </Lines>
      </OrderCard>
      {!customer.archived && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">{t("archiveHelp")}</p>
          <ArchiveButton
            slug={slug}
            customerId={customer.id}
            updatedAt={customer.updatedAt}
            archived={false}
            label={t("archive")}
            disabled={busy}
            transition={archive}
            // Still archiving until the profile is there.
            onDone={() => startArchiving(() => router.replace(profile))}
            onReload={reload}
          />
        </div>
      )}

      {refusal && (
        <DeleteRefusalMessage
          refusal={refusal}
          slug={slug}
          customerId={customer.id}
          onReload={reload}
          busy={busy}
        />
      )}
      {money && (
        <div
          data-testid="delete-money"
          className="rounded-lg border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
        >
          <div id={`${ids}-money`}>
            <p className="font-semibold">{t("money")}</p>
            <MoneyList slug={slug} list={money} />
          </div>
          <Tick checked={anyway} disabled={busy} describedBy={`${ids}-money`} onChange={(on) => setAccepted(on ? shown : null)}>
            {t("anyway")}
          </Tick>
        </div>
      )}

      <div>
        <p className="text-sm font-semibold">{t("noUndo")}</p>
        <Tick
          input={tick}
          checked={understood}
          disabled={busy}
          invalid={unticked}
          describedBy={unticked ? `${ids}-tick` : undefined}
          onChange={(on) => {
            setUnderstoodFor(on ? customer.updatedAt : null);
            setUnticked(false);
          }}
        >
          {t("tick")}
        </Tick>
        {unticked && (
          <p id={`${ids}-tick`} role="alert" className="text-sm text-destructive">
            {t("tickNeeded")}
          </p>
        )}
      </div>
      <Button
        type="button"
        variant="destructive"
        className="h-11 w-full sm:w-auto sm:px-8"
        disabled={busy}
        onClick={send}
      >
        {t(deleting ? "deleting" : "button")}
      </Button>
    </form>
  );
}

/** After a delete: photos still on their way out of the shop's Google Drive (null: not known), and the list of them. */
export function FilesLeft({ slug, count }: { slug: string; count: number | null }) {
  const t = useTranslations("Customers.delete");
  if (count === 0) return null;
  return (
    <div data-testid="files-left">
      <p>{count === null ? t("filesLeftUnknown") : t("filesLeft", { count })}</p>
      <a
        href={`/${slug}/settings/files`}
        className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
      >
        {t("filesLeftLink")}
      </a>
    </div>
  );
}

const Lines = ({ children }: { children: ReactNode }) => (
  <ul className="list-disc space-y-1 pl-5 text-sm">{children}</ul>
);

function Tick({
  input,
  checked,
  disabled,
  invalid = false,
  describedBy,
  onChange,
  children,
}: {
  input?: RefObject<HTMLInputElement | null>;
  checked: boolean;
  disabled: boolean;
  invalid?: boolean;
  describedBy?: string;
  onChange: (on: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium">
      <input
        ref={input}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className="size-5 shrink-0 accent-primary"
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{children}</span>
    </label>
  );
}

/** Orders as links, in a new tab so that what is ticked here stays, and how many more there are. */
function OrderLinks<T extends { id: string; number: number }>({
  slug,
  list,
  children,
}: {
  slug: string;
  list: Listed<T>;
  children: (order: T) => ReactNode;
}) {
  const t = useTranslations("Customers.delete");
  const tC = useTranslations("Customers");
  const more = list.count - list.orders.length;
  return (
    <div>
      <ul>
        {list.orders.map((order) => (
          <li key={order.id}>
            <Link
              href={`/${slug}/orders/${order.id}`}
              target="_blank"
              rel="noopener"
              className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-0.5 py-1"
            >
              <span className="font-medium underline underline-offset-4">
                {t("order", { number: String(order.number) })}
                <span className="sr-only"> ({tC("duplicates.newTab")})</span>
              </span>{" "}
              {children(order)}
            </Link>
          </li>
        ))}
      </ul>
      {more > 0 && <p>{t("more", { count: more })}</p>}
    </div>
  );
}

function MoneyList({ slug, list }: { slug: string; list: Listed<MoneyOrder> }) {
  const t = useTranslations("Customers.delete");
  const locale = useLocale();
  return (
    <OrderLinks slug={slug} list={list}>
      {({ currency, owed, credit }) => (
        <>
          {owed !== 0 && <span>{t("owed", { amount: formatMoney(owed, currency, locale) })}</span>}{" "}
          {credit !== 0 && <span>{t("credit", { amount: formatMoney(credit, currency, locale) })}</span>}
        </>
      )}
    </OrderLinks>
  );
}

/**
 * Why the customer was not deleted, in plain words, with what to do next.
 * Everything opens in a new tab, so what was ticked here stays.
 */
export function DeleteRefusalMessage({
  refusal,
  slug,
  customerId,
  onReload,
  busy = false,
}: {
  refusal: DeleteRefusal;
  slug: string;
  /** Without it the page has no customer. */
  customerId?: string;
  onReload?: () => void;
  busy?: boolean;
}) {
  const t = useTranslations("Customers.delete");
  const tC = useTranslations("Customers");
  const tOrders = useTranslations("Orders");
  const tOrder = useTranslations("OrderPage");
  const locale = useLocale();
  const { reason, mergedInto, unsure, open, deposits, money, changed } = refusal;
  const count = (open ?? deposits ?? money)?.count ?? 1;
  return (
    <FocusedAlert
      answer={refusal}
      as="div"
      className="max-w-2xl space-y-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <p data-testid="delete-refusal" data-reason={reason}>
        {/* Why this press failed is true of this press only; of what a lost
            one did, only that it isn't known. */}
        {(!unsure || reason === "no_answer" || reason === "not_allowed") &&
          t(changed ? "refusal.money_changed" : `refusal.${reason}`, { count })}
        {unsure && reason === "not_allowed" && " "}
        {unsure && reason !== "no_answer" && t("unsure")}
      </p>
      {open && (
        <OrderLinks slug={slug} list={open}>
          {({ status }) =>
            status && (
              <Chip tone={statusTone[status]}>
                {status === "mixed" ? tOrders("mixed") : tOrder(`status.${status}`)}
              </Chip>
            )
          }
        </OrderLinks>
      )}
      {deposits && (
        <OrderLinks slug={slug} list={deposits}>
          {({ currency, deposit, hold }) => (
            <>
              {deposit !== 0 && (
                <span>{t("deposit", { amount: formatMoney(deposit, currency, locale) })}</span>
              )}{" "}
              {hold !== 0 && <span>{t("hold", { amount: formatMoney(hold, currency, locale) })}</span>}
            </>
          )}
        </OrderLinks>
      )}
      {mayBeDeleted(refusal) && customerId && (
        <Link
          href={`/${slug}/customers/${customerId}`}
          target="_blank"
          rel="noopener"
          className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
        >
          {t("openCustomer")}
          <span className="sr-only"> ({tC("duplicates.newTab")})</span>
        </Link>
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
      {reason === "merged" && mergedInto && (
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
