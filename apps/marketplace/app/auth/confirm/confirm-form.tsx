"use client";

import { useRef, type ReactNode } from "react";

/**
 * The page's ordinary form, sent once: a second press within ten seconds
 * would cancel the first request and send a link that is already used up.
 * With scripts off it is a form like any other.
 */
export function ConfirmForm({ children }: { children: ReactNode }) {
  const sent = useRef(-Infinity);
  return (
    <form
      action="/auth/confirm/finish"
      method="post"
      onSubmit={(event) => {
        if (event.timeStamp - sent.current < 10_000) event.preventDefault();
        else sent.current = event.timeStamp;
      }}
    >
      {children}
    </form>
  );
}
