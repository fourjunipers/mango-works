"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  makePaymentLinkAction,
  openPaymentLinkAction,
  readPaymentLinkAction,
  withdrawPaymentLinkAction,
} from "@/app/[tenant]/payments/link-actions";
import { FocusedAlert } from "@/components/focused-alert";
import { field } from "@/components/order/dialog-bits";
import { useOrderFormat } from "@/components/order/format";
import { OrderSheet } from "@/components/order/sheet";
import { Button } from "@/components/ui/button";
import { answered } from "@/lib/no-answer";
import {
  askOf,
  type Choice,
  type LinkMade,
  type LinkOffer,
  type LinkRefusal,
  type LinkStands,
  type OfferAnswer,
  type Refusal,
  type ShownLink,
} from "@/lib/payments/link-shown";

/** Our own books every 3 seconds; the provider itself every 20. */
const BOOKS_MS = 3_000;
const PROVIDER_MS = 20_000;
/** A read that takes longer counts as lost: the next one comes. */
const READ_WITHIN_MS = 15_000;
const LOST: Refusal = { ok: false, reason: "no_answer" };

type Common = { slug: string; orderId: string; shop: string; currency: string; timeZone: string };

export function PaymentLinkButton(props: Common) {
  const t = useTranslations("PaymentLink");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const paid = useRef(false);
  /**
   * The order's page behind the window shows the money too, once this closes:
   * read again before that, it has nothing open any more, takes this button
   * away and the window with it, and nobody sees "Paid".
   */
  function close() {
    setOpen(false);
    if (!paid.current) return;
    paid.current = false;
    router.refresh();
  }
  return (
    <>
      <Button type="button" variant="outline" className="mb-2 h-11 w-full sm:h-9" onClick={() => setOpen(true)}>
        {t("title")}
      </Button>
      <OrderSheet open={open} onClose={close} title={t("title")}>
        <PaymentLinkWindow {...props} onPaid={() => (paid.current = true)} onDone={close} />
      </OrderSheet>
    </>
  );
}

export type Face =
  | { face: "opening" }
  | { face: "choose"; offer: LinkOffer }
  | { face: "link"; link: ShownLink }
  | { face: "refused"; reason: LinkRefusal };

function PaymentLinkWindow({ slug, orderId, shop, currency, timeZone, onPaid, onDone }: Common & { onPaid: () => void; onDone: () => void }) {
  const [face, setFace] = useState<Face>({ face: "opening" });
  const [busy, setBusy] = useState<"make" | "withdraw" | null>(null);
  const [trouble, setTrouble] = useState<{ reason: LinkRefusal } | null>(null);
  const here = useRef(true);
  const asked = useRef(false);

  /** `choose`: to the choice, though a link lives. */
  const look = useCallback(
    async (choose: boolean) => {
      setTrouble(null);
      const answer = await answered<OfferAnswer>(() => openPaymentLinkAction(slug, orderId), LOST, READ_WITHIN_MS);
      if (!here.current) return;
      if (!answer.ok) return setFace({ face: "refused", reason: answer.reason });
      setFace(answer.link && !choose ? { face: "link", link: answer.link } : { face: "choose", offer: answer });
    },
    [slug, orderId],
  );
  useEffect(() => {
    here.current = true;
    if (!asked.current) {
      asked.current = true;
      void look(false);
    }
    return () => {
      here.current = false;
    };
  }, [look]);

  const linkId = face.face === "link" ? face.link.id : null;
  const settled = face.face === "link" && (face.link.state === "paid" || face.link.state === "over");
  useEffect(() => {
    if (!linkId || settled) return;
    let timer: ReturnType<typeof setTimeout>;
    let over = false;
    let provider = Date.now();
    const next = () => {
      timer = setTimeout(async () => {
        const due = Date.now() - provider >= PROVIDER_MS;
        if (due) provider = Date.now();
        const now = await answered<LinkStands>(() => readPaymentLinkAction(slug, orderId, linkId, due), LOST, READ_WITHIN_MS);
        if (over) return;
        if (now.ok) setFace((old) => standsNow(old, linkId, now));
        next();
      }, BOOKS_MS);
    };
    next();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [linkId, settled, slug, orderId]);

  const paid = face.face === "link" && face.link.state === "paid";
  useEffect(() => {
    if (paid) onPaid();
  }, [paid, onPaid]);

  async function make(choice: Choice) {
    if (face.face !== "choose" || busy) return;
    const wanted = askOf(choice, face.offer);
    if (!wanted) return;
    setBusy("make");
    setTrouble(null);
    const made = await answered<LinkMade>(() => makePaymentLinkAction(slug, orderId, wanted.ask), LOST);
    if (!here.current) return;
    setBusy(null);
    if (made.ok) setFace({ face: "link", link: made.link });
    else setTrouble({ reason: made.reason });
  }

  async function withdraw() {
    if (!linkId || busy) return;
    setBusy("withdraw");
    setTrouble(null);
    const done = await answered<LinkStands>(() => withdrawPaymentLinkAction(slug, linkId), LOST);
    if (!here.current) return;
    setBusy(null);
    if (done.ok) setFace((old) => standsNow(old, linkId, done));
    else setTrouble({ reason: done.reason });
  }

  return (
    <PaymentLinkFace
      face={face}
      shop={shop}
      currency={currency}
      timeZone={timeZone}
      busy={busy}
      trouble={trouble}
      onMake={(choice) => void make(choice)}
      onWithdraw={() => void withdraw()}
      onChoose={() => void look(true)}
      onLook={() => void look(false)}
      onDone={onDone}
    />
  );
}

/** Paid stays paid, and over stays over unless it turns out to be paid: an older read changes neither. */
export function standsNow(old: Face, linkId: string, now: Extract<LinkStands, { ok: true }>): Face {
  if (old.face !== "link" || old.link.id !== linkId || old.link.state === "paid") return old;
  const { state, amount, endsAt } = now;
  if (old.link.state === "over" && state !== "paid") return old;
  return { face: "link", link: { ...old.link, state, amount, endsAt } };
}

const wide = "h-12 w-full sm:w-auto";
const never = () => () => {};

export function PaymentLinkFace({
  face,
  shop,
  currency,
  timeZone,
  busy,
  trouble,
  onMake,
  onWithdraw,
  onChoose,
  onLook,
  onDone,
}: {
  face: Face;
  shop: string;
  currency: string;
  timeZone: string;
  busy: "make" | "withdraw" | null;
  trouble: { reason: LinkRefusal } | null;
  onMake: (choice: Choice) => void;
  onWithdraw: () => void;
  onChoose: () => void;
  onLook: () => void;
  onDone: () => void;
}) {
  const t = useTranslations("PaymentLink");
  const alert = trouble && (
    <FocusedAlert answer={trouble} className="text-sm text-destructive">
      {t(`refused.${trouble.reason}`)}
    </FocusedAlert>
  );
  const box = (name: string, children: ReactNode) => (
    <div className="flex flex-col gap-4" data-testid="payment-link" data-face={name}>
      {children}
    </div>
  );
  if (face.face === "opening") return <p role="status">{t("opening")}</p>;
  if (face.face === "refused")
    return box(
      "refused",
      <>
        <FocusedAlert answer={face} className="text-destructive">
          {t(`refused.${face.reason}`)}
        </FocusedAlert>
        {(face.reason === "no_answer" || face.reason === "try_again") && (
          <Button type="button" className={wide} onClick={onLook}>
            {t("again")}
          </Button>
        )}
      </>,
    );
  if (face.face === "choose")
    return box("choose", <Choose offer={face.offer} timeZone={timeZone} busy={busy === "make"} alert={alert} onMake={onMake} />);
  const { link } = face;
  if (link.state === "paid")
    return box(
      "paid",
      <>
        <p role="status" className="rounded-lg bg-leaf-soft px-3 py-4 text-center text-lg font-semibold text-leaf">
          {t("paid")}
        </p>
        <Button type="button" className="h-12" onClick={onDone}>
          {t("done")}
        </Button>
      </>,
    );
  if (link.state === "over")
    return box(
      "over",
      <>
        <p role="status" className="font-medium">
          {t("over")}
        </p>
        <Button type="button" className={wide} onClick={onLook}>
          {t("newLink")}
        </Button>
      </>,
    );
  return box(
    link.state,
    <TheLink
      link={link}
      shop={shop}
      currency={currency}
      timeZone={timeZone}
      busy={busy !== null}
      alert={alert}
      onWithdraw={onWithdraw}
      onChoose={onChoose}
    />,
  );
}

function Choose({
  offer,
  timeZone,
  busy,
  alert,
  onMake,
}: {
  offer: LinkOffer;
  timeZone: string;
  busy: boolean;
  alert: ReactNode;
  onMake: (choice: Choice) => void;
}) {
  const t = useTranslations("PaymentLink");
  const f = useOrderFormat(offer.currency, timeZone);
  const [choice, setChoice] = useState<Choice>({ part: "open", percent: "", amount: "" });
  const wanted = askOf(choice, offer);
  const typed = choice.part === "share" ? choice.percent : choice.part === "amount" ? choice.amount : "";
  if (offer.open < 1) return <p role="status">{t("refused.nothing_to_pay")}</p>;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (wanted && !busy) onMake(choice);
      }}
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t("howMuch")}</legend>
        {(["open", "share", "amount"] as const).map((part) => (
          <label
            key={part}
            className="flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm has-checked:border-primary"
          >
            <input
              type="radio"
              name="link-part"
              value={part}
              checked={choice.part === part}
              onChange={() => setChoice({ ...choice, part })}
            />
            <span className="flex-1">{t(`part.${part}`)}</span>
            {part === "open" && <span className="tabular-nums">{f.money(offer.open)}</span>}
          </label>
        ))}
      </fieldset>
      {choice.part !== "open" && (
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t(choice.part === "share" ? "percent" : "amount", { currency: offer.currency })}</span>
          <input
            key={choice.part}
            className={field}
            inputMode="decimal"
            autoComplete="off"
            autoFocus
            value={typed}
            aria-invalid={typed !== "" && !wanted ? true : undefined}
            aria-describedby="link-comes-to"
            onChange={(event) =>
              setChoice({ ...choice, [choice.part === "share" ? "percent" : "amount"]: event.target.value })
            }
          />
          <span id="link-comes-to" role="status" className="min-h-5 text-muted-foreground">
            {typed === ""
              ? ""
              : wanted
                ? choice.part === "share" && t("comesTo", { amount: f.money(wanted.amount) })
                : t("tooMuch", { amount: f.money(offer.open) })}
          </span>
        </label>
      )}
      {offer.link && <p className="text-sm text-muted-foreground">{t("endsOld")}</p>}
      {alert}
      <Button type="submit" className="h-12" disabled={!wanted || busy} focusableWhenDisabled>
        {t(busy ? "making" : "make")}
      </Button>
    </form>
  );
}

function TheLink({
  link,
  shop,
  currency,
  timeZone,
  busy,
  alert,
  onWithdraw,
  onChoose,
}: {
  link: ShownLink;
  shop: string;
  currency: string;
  timeZone: string;
  busy: boolean;
  alert: ReactNode;
  onWithdraw: () => void;
  onChoose: () => void;
}) {
  const t = useTranslations("PaymentLink");
  const f = useOrderFormat(currency, timeZone);
  const [said, setSaid] = useState<"copied" | "notCopied" | null>(null);
  const [sure, setSure] = useState(false);
  const sharing = useRef(false);
  const canShare = useSyncExternalStore(
    never,
    () => typeof navigator.share === "function",
    () => false,
  );
  async function copy() {
    try {
      await navigator.clipboard.writeText(link.address);
      setSaid("copied");
    } catch {
      setSaid("notCopied");
    }
  }
  async function send() {
    // One share list at a time: a second press waits for the first.
    if (sharing.current) return;
    sharing.current = true;
    try {
      await navigator.share({ title: shop, text: shop, url: link.address });
    } catch (error) {
      // Closed without choosing: nothing went wrong. Anything else: the address itself.
      if ((error as { name?: string } | null)?.name !== "AbortError") setSaid("notCopied");
    } finally {
      sharing.current = false;
    }
  }
  const pays = link.state === "pay";
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      {pays ? (
        <>
          <p className="text-2xl font-bold tabular-nums" data-testid="link-amount">
            {f.money(link.amount)}
          </p>
          <div
            role="img"
            aria-label={t("qr")}
            className="w-full max-w-60 rounded-lg bg-white p-2 [&_svg]:h-auto [&_svg]:w-full"
            dangerouslySetInnerHTML={{ __html: link.qr }}
          />
        </>
      ) : (
        <p role="status" className="font-medium">
          {t(link.state === "checking" ? "checking" : "nothing")}
        </p>
      )}
      <p className="text-sm text-muted-foreground">{t("until", { date: f.date(link.endsAt) })}</p>
      {said === "notCopied" && (
        <input readOnly className={field} aria-label={t("title")} value={link.address} onFocus={(e) => e.target.select()} />
      )}
      {alert}
      {sure ? (
        <div className="flex w-full flex-col gap-2" role="group" aria-label={t("withdraw")}>
          <p className="text-sm">{t("sure")}</p>
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
            <Button type="button" variant="outline" className={wide} disabled={busy} onClick={() => setSure(false)}>
              {t("keep")}
            </Button>
            <Button type="button" variant="destructive" className={wide} disabled={busy} focusableWhenDisabled onClick={onWithdraw}>
              {t(busy ? "withdrawing" : "withdraw")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-center">
          {canShare && (
            <Button type="button" className={wide} onClick={() => void send()}>
              {t("send")}
            </Button>
          )}
          <Button type="button" variant={canShare ? "outline" : "default"} className={wide} onClick={() => void copy()}>
            <span role="status">{t(said === "copied" ? "copied" : "copy")}</span>
          </Button>
          <Button type="button" variant="outline" className={wide} onClick={onChoose}>
            {t("other")}
          </Button>
          <Button type="button" variant="ghost" className={`${wide} text-destructive`} onClick={() => setSure(true)}>
            {t("withdraw")}
          </Button>
        </div>
      )}
    </div>
  );
}
