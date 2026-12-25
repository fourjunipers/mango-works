"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import type { Typed } from "@/lib/booking-page-form";

const empty: Typed = { name: "", phone: "", email: "", hotel: "" };
const TypedContext = createContext<[Typed, (next: Typed) => void]>([empty, () => undefined]);

/** What the customer has typed, kept while the page is open and nowhere else. */
export function Typing({ children }: { children: ReactNode }) {
  const state = useState(empty);
  return <TypedContext value={state}>{children}</TypedContext>;
}
export const useTyped = () => useContext(TypedContext);
