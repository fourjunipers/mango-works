"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { BookRequest, Typed } from "@/lib/booking-page-form";
import { dropOldDrafts, tabStore, type Booked } from "@/lib/booking-page-memory";

const empty: Typed = { name: "", phone: "", email: "", hotel: "" };
const TypedContext = createContext<[Typed, (next: Typed) => void]>([empty, () => undefined]);

/** A booking that was sent and never answered: it goes again exactly as it was. */
export type Unanswered = { request: BookRequest; done: Omit<Booked, "code"> } | null;
const UnansweredContext = createContext<[Unanswered, (next: Unanswered) => void]>([null, () => undefined]);

/** The customer came back from the payment page and had paid nothing: said once. */
const UnpaidContext = createContext<[boolean, (next: boolean) => void]>([false, () => undefined]);

/** What the customer has typed and sent, kept while the page is open and nowhere else. */
export function Typing({ children }: { children: ReactNode }) {
  const typed = useState(empty);
  const unanswered = useState<Unanswered>(null);
  const unpaid = useState(false);
  // What waits in this tab for a way back that never came.
  useEffect(() => {
    const sweep = () => dropOldDrafts(tabStore(), Date.now());
    sweep();
    const timer = setInterval(sweep, 30_000);
    window.addEventListener("pageshow", sweep);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pageshow", sweep);
    };
  }, []);
  return (
    <TypedContext value={typed}>
      <UnansweredContext value={unanswered}>
        <UnpaidContext value={unpaid}>{children}</UnpaidContext>
      </UnansweredContext>
    </TypedContext>
  );
}
export const useTyped = () => useContext(TypedContext);
export const useUnanswered = () => useContext(UnansweredContext);
export const useUnpaid = () => useContext(UnpaidContext);
