"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * The form of the own dates: an ordinary one, that works without JavaScript.
 * A browser going Back can bring a page back as it was left, with dates in
 * the boxes that were typed and are not the ones shown. autoComplete stops
 * it filling them in again; a page kept whole is put right when it returns.
 */
export function OwnDatesForm({
  action,
  className,
  children,
}: {
  action: string;
  className?: string;
  children: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const back = (event: PageTransitionEvent) => {
      if (event.persisted) form.current?.reset();
    };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, []);
  return (
    <form ref={form} action={action} autoComplete="off" className={className}>
      {children}
    </form>
  );
}
