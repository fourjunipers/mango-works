"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { PageRead } from "@mango/booking/booking-page";
import type { PageStanding, PayAnswer } from "@mango/booking/page-pay";
import { bookedBefore, forgetBooked, forgetDraft, phoneStore, remember, stopPaying, tabStore } from "@/lib/booking-page-memory";
import { payAgainAction, standingAction, stopAction } from "./actions";
import { StandingFace } from "./standing-face";
import { useUnpaid } from "./typing";

const ASK_EVERY = 3_000;
const SLOW_AFTER = 120_000;
/** After two minutes the bank is slow: no need to ask that often. */
const ASK_SLOWLY = 15_000;

/**
 * How a booking stands that was sent to the payment page. `paid` and `stop`:
 * back from there, by the way out or by "Back". `again`: any later visit from
 * this phone, where only what there is to say is said.
 *
 * Held and nothing paid yet: "Go to payment", or "Start again", which lets it go.
 *
 * It asks our books every 3 seconds while they don't know yet; whether the
 * provider is asked too is the database's to say (once in 10 seconds).
 */
export function AfterPaying({
  shop,
  payKey,
  came,
  back,
  currency,
  place,
}: {
  shop: string;
  payKey: string;
  came: "paid" | "stop" | "again";
  /** The page without the key in its address: screen 2, or screen 1. Null: the shop has switched its page off. */
  back: string | null;
  currency: string;
  place: PageRead["place"];
}) {
  const router = useRouter();
  const [standing, setStanding] = useState<PageStanding>();
  const [slow, setSlow] = useState(false);
  const [, setUnpaid] = useUnpaid();
  const stopping = useRef(came === "stop");
  /** "Start again" was pressed: then its end is said, also on a later visit. */
  const pressed = useRef(false);
  /** Asked anew at once, not in 3 seconds. */
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [noPage, setNoPage] = useState(false);

  useEffect(() => {
    let over = false;
    let timer: ReturnType<typeof setTimeout>;
    const since = Date.now();
    async function ask() {
      let now: PageStanding | undefined;
      const stop = stopping.current;
      try {
        now = stop ? await stopAction(shop, payKey) : await standingAction(shop, payKey);
        // Only what was asked is answered: a press meanwhile still counts.
        if (stop) stopping.current = false;
      } catch {
        // The connection: the same question again. "Back" stays "Back".
      }
      if (over) return;
      if (now) {
        if (now.state === "not_paid" || now.state === "not_found") {
          stopPaying(phoneStore(), shop);
          if (bookedBefore(phoneStore(), shop, Date.now()) === payKey) forgetBooked(phoneStore(), shop);
          if (came !== "again" || pressed.current) setUnpaid(now.state === "not_paid");
          if (came === "again") return setStanding(undefined);
          if (back === null) return setStanding(now);
          router.replace(back);
          return;
        }
        if (now.state === "booked" && bookedBefore(phoneStore(), shop, Date.now()) !== payKey)
          remember(phoneStore(), shop, payKey, Date.now());
        setBusy(false);
        setStanding(now);
        if (now.state !== "waiting" && now.state !== "checking" && now.state !== "asking") {
          forgetDraft(tabStore(), shop);
          return;
        }
      }
      const late = Date.now() - since > SLOW_AFTER;
      setSlow(late);
      timer = setTimeout(ask, late ? ASK_SLOWLY : ASK_EVERY);
    }
    void ask();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [shop, payKey, came, back, router, setUnpaid, round]);

  // The browser's own Back brings this very page back as it was left.
  useEffect(() => {
    const shown = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setBusy(false);
      setRound((n) => n + 1);
    };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);

  async function goPay() {
    setBusy(true);
    setNoPage(false);
    let answer: PayAnswer;
    try {
      answer = await payAgainAction(shop, payKey);
    } catch {
      answer = { ok: false, reason: "no_page" };
    }
    if (answer.ok && "pay" in answer) return window.location.assign(answer.pay);
    setBusy(false);
    if (!answer.ok && answer.reason === "no_page") return setNoPage(true);
    setRound((n) => n + 1);
  }
  function startAgain() {
    setBusy(true);
    setNoPage(false);
    stopping.current = true;
    pressed.current = true;
    setRound((n) => n + 1);
  }

  // A later visit says nothing until it knows.
  if (came === "again" && !standing) return null;
  return (
    <StandingFace
      standing={standing ?? { state: "asking", code: "" }}
      slow={slow && standing !== undefined}
      currency={currency}
      place={place}
      again={came === "again"}
      onPay={goPay}
      onAgain={startAgain}
      busy={busy}
      noPage={noPage}
    />
  );
}
