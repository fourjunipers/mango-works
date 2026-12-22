"use client";

import { useEffect, useRef, useState } from "react";
import { checkExisting, findExisting } from "@/app/[tenant]/customers/actions";
import { sameContact, type CustomerRefusal, type ExistingCustomer } from "@/lib/customers";
import { answered } from "@/lib/no-answer";

type Typed = { full_name: string; phone: string; email: string };

/** How long Save waits for the check before it says to try again. */
const CHECK_WITHIN_MS = 10_000;

/**
 * Who may be the customer being typed already (New order's quick add, and
 * adding a customer): asked while typing, as a hint, and before Save. Only
 * the answer for what is typed now is given: a tap acts on that customer.
 */
export function useExisting(slug: string, typed: Typed | null) {
  const [found, setFound] = useState<{ asked: string; rows: ExistingCustomer[] } | null>(null);
  const [round, setRound] = useState(0);
  const [stopped, setStopped] = useState<object | null>(null);
  const [checking, setChecking] = useState(false);
  const asked =
    typed && (typed.full_name.trim() || typed.phone.trim() || typed.email.trim())
      ? JSON.stringify([typed.full_name, typed.phone, typed.email])
      : null;
  // What is typed now, for a check that began earlier; none once the form is gone.
  const now = useRef<string | null>(null);
  useEffect(() => {
    now.current = asked;
    return () => {
      now.current = null;
    };
  }, [asked]);
  useEffect(() => {
    if (!asked) return;
    let live = true;
    const timer = setTimeout(() => {
      void answered(() => findExisting(slug, typedIn(asked)), [] as ExistingCustomer[]).then(
        (rows) => live && setFound({ asked, rows }),
      );
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [slug, asked, round]);
  // Save pressed before the choices were on screen: the keyboard goes to them.
  useEffect(() => {
    if (stopped) document.getElementById("existing-customers")?.focus();
  }, [stopped]);
  const rows = asked !== null && found?.asked === asked ? found.rows : [];
  return {
    rows,
    /** The check before Save is on its way. */
    checking,
    /**
     * Before Save adds a customer: "save" when the phone and email are
     * nobody's, or the choices were on screen already; "choose" when they are
     * now; "failed" when it isn't known (no answer, too long, or typed over
     * meanwhile); "gone" when the form was closed meanwhile. Not for inside
     * a transition: that stays pending as long as a hung request does, and
     * Save could not be pressed again.
     */
    beforeSave: async (): Promise<"save" | "choose" | "failed" | "gone"> => {
      if (!asked || !typed || !(typed.phone.trim() || typed.email.trim())) return "save";
      if (rows.some(sameContact)) return "save";
      setChecking(true);
      const answer = await answered<{ ok: true; rows: ExistingCustomer[] } | CustomerRefusal>(
        () => checkExisting(slug, typedIn(asked)),
        { ok: false, reason: "no_answer" },
        CHECK_WITHIN_MS,
      );
      setChecking(false);
      if (now.current === null) return "gone";
      if (!answer.ok || now.current !== asked) return "failed";
      setFound({ asked, rows: answer.rows });
      if (!answer.rows.some(sameContact)) return "save";
      setStopped({});
      return "choose";
    },
    /** Asks again: one of them was changed meanwhile. */
    again: () => setRound((n) => n + 1),
  };
}

function typedIn(asked: string): Typed {
  const [full_name, phone, email] = JSON.parse(asked) as string[];
  return { full_name, phone, email };
}
