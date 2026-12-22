"use client";

import { useEffect, useState } from "react";
import { findExisting } from "@/app/[tenant]/customers/actions";
import type { ExistingCustomer } from "@/lib/customers";
import { answered } from "@/lib/no-answer";

/**
 * Who may be the customer being typed already, asked while typing (New
 * order's quick add, and adding a customer). Only the answer for what is
 * typed now is given: a tap acts on that customer. No answer is no hint.
 */
export function useExisting(
  slug: string,
  typed: { full_name: string; phone: string; email: string } | null,
) {
  const [found, setFound] = useState<{ asked: string; rows: ExistingCustomer[] } | null>(null);
  const [round, setRound] = useState(0);
  const asked =
    typed && (typed.full_name.trim() || typed.phone.trim() || typed.email.trim())
      ? JSON.stringify([typed.full_name, typed.phone, typed.email])
      : null;
  useEffect(() => {
    if (!asked) return;
    let live = true;
    const timer = setTimeout(() => {
      void ask(slug, asked).then((rows) => live && setFound({ asked, rows }));
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [slug, asked, round]);
  const known = asked !== null && found?.asked === asked;
  return {
    rows: known ? found.rows : [],
    /** Whether the answer for what is typed now is on screen. */
    known,
    /** Asks at once, for a Save pressed before the answer came. */
    look: async () => {
      if (!asked) return [];
      const rows = await ask(slug, asked);
      setFound({ asked, rows });
      return rows;
    },
    /** Asks again: one of them was changed meanwhile. */
    again: () => setRound((n) => n + 1),
  };
}

function ask(slug: string, asked: string) {
  const [full_name, phone, email] = JSON.parse(asked) as string[];
  return answered(
    () => findExisting(slug, { full_name, phone, email }),
    [] as ExistingCustomer[],
  );
}
