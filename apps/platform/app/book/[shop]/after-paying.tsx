"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { PageRead } from "@mango/booking/booking-page";
import type { PageStanding } from "@mango/booking/page-pay";
import { forgetDraft, payingBefore, phoneStore, remember, stopPaying, tabStore } from "@/lib/booking-page-memory";
import { standingAction, stopAction } from "./actions";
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
  /** The page without the key in its address: screen 2, or screen 1. */
  back: string;
  currency: string;
  place: PageRead["place"];
}) {
  const router = useRouter();
  const [standing, setStanding] = useState<PageStanding>();
  const [slow, setSlow] = useState(false);
  const [, setUnpaid] = useUnpaid();
  const stopping = useRef(came === "stop");

  useEffect(() => {
    let over = false;
    let timer: ReturnType<typeof setTimeout>;
    const since = Date.now();
    async function ask() {
      let now: PageStanding | undefined;
      try {
        now = stopping.current ? await stopAction(shop, payKey) : await standingAction(shop, payKey);
        stopping.current = false;
      } catch {
        // The connection: the same question again. "Back" stays "Back".
      }
      if (over) return;
      if (now) {
        if (now.state === "not_paid" || now.state === "not_found") {
          stopPaying(phoneStore(), shop);
          if (came === "again") return;
          setUnpaid(now.state === "not_paid");
          router.replace(back);
          return;
        }
        if (now.state === "booked") {
          const { code, bike, bikes, from, to, total, deposit, bring, now: paid, rest } = now;
          remember(phoneStore(), shop, { code, bike, bikes, from, to, total, deposit, bring, now: paid, rest }, Date.now());
        }
        setStanding(now);
        if (now.state !== "waiting" && now.state !== "checking") {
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
  }, [shop, payKey, came, back, router, setUnpaid]);

  // Nothing is known yet: "checking" is true. A later visit says nothing until
  // it knows, and nothing of a page that is open and that nobody has paid.
  const shown = standing ?? { state: "checking" as const, code: "" };
  if (came === "again" && (!standing || standing.state === "waiting")) return null;
  return (
    <StandingFace standing={shown} slow={slow && standing !== undefined} currency={currency} place={place} again={came === "again"} />
  );
}

/** The key this phone keeps of a booking it went to pay for, or null. */
export const keptKey = (shop: string) => payingBefore(phoneStore(), shop, Date.now());
