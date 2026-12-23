import { useLayoutEffect, useState } from "react";

/**
 * How long a form takes no press after its button came to mean something
 * else: the second tap of a double tap was meant for what stood there
 * before. As the choices on the customer screens do
 * (components/customer/use-existing.ts).
 */
export const SETTLE_MS = 500;

/** The pause apart from React, so that its time is tested. */
export function settler(now: () => number) {
  let last: string | null = null;
  let until = -Infinity;
  return {
    /** What is on screen now. The first time is no change. */
    show(meaning: string) {
      if (last !== null && meaning !== last) until = now() + SETTLE_MS;
      last = meaning;
    },
    settling: () => now() < until,
  };
}

/**
 * Whether a press is to be ignored, asked in the form's onSubmit: a tap and
 * the keyboard's Enter both come there. Nothing is drawn again for it, so
 * the button keeps its look, its words and the focus.
 */
export function useSettling(meaning: string): () => boolean {
  const [pause] = useState(() => settler(() => performance.now()));
  // Before the change is painted: no press can fall between.
  useLayoutEffect(() => pause.show(meaning), [pause, meaning]);
  return pause.settling;
}
