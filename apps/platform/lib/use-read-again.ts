"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";

/**
 * Would this page be answered now? Next's router.refresh() without a
 * connection, or with an answer that is no page, makes the browser load the
 * whole page anew: what it remembers, the key of money whose answer got lost
 * among it, is gone. So it is asked first.
 */
export async function pageAnswers(ask: typeof fetch = fetch, url?: string): Promise<boolean> {
  try {
    const answer = await ask(url ?? window.location.href, {
      method: "HEAD",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    return answer.ok && !answer.redirected;
  } catch {
    return false;
  }
}

/** Reading the page again around an answer that may be lost. */
export function useReadAgain() {
  const router = useRouter();
  const unread = useRef(false);
  // Nobody answered when it was to be read: once more when the connection is back.
  const waiting = useRef(false);
  const read = useCallback(async () => {
    if (!unread.current) return;
    waiting.current = !(await pageAnswers());
    // Read meanwhile, after another answer: enough.
    if (waiting.current || !unread.current) return;
    unread.current = false;
    router.refresh();
  }, [router]);
  useEffect(() => {
    const back = () => {
      if (waiting.current) void read();
    };
    window.addEventListener("online", back);
    return () => window.removeEventListener("online", back);
  }, [read]);
  return useMemo(
    () => ({
      /** An answer has just come: the connection is there. */
      now: () => {
        unread.current = waiting.current = false;
        router.refresh();
      },
      /** The page may be old, and is left alone for now. */
      later: () => {
        unread.current = true;
      },
      /** The sheet is closed: read it if it may be old and there is an answer. */
      ifOld: () => void read(),
    }),
    [read, router],
  );
}
