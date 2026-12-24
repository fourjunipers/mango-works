"use client";

import { useState, useTransition } from "react";
import { answered } from "@/lib/no-answer";
import { LOST, type CareRefusal } from "@/lib/care-save";

/**
 * Sends one fleet care save at a time and keeps its answer: a refusal, or
 * "no answer came back". What was typed is the screen's own and is not
 * touched. `saved` is the last save that went through. A job's save has more
 * to refuse with than the others: it names its own refusal.
 */
export function useCareSave<
  R extends { ok: false; reason: string } = CareRefusal,
>() {
  const [pending, start] = useTransition();
  const [refusal, setRefusal] = useState<R | null>(null);
  const [saved, setSaved] = useState(false);
  const send = (
    call: () => Promise<{ ok: true } | R>,
    onOk?: () => void,
    onRefused?: (refusal: R) => void,
  ) => {
    setRefusal(null);
    setSaved(false);
    start(async () => {
      const answer = await answered<{ ok: true } | R>(
        call,
        LOST as { ok: false; reason: string } as R,
      );
      // After an await, a change belongs to the transition only when it is
      // started again: the new page and the cleared form arrive together.
      start(() => {
        if (answer.ok) {
          setSaved(true);
          onOk?.();
        } else {
          setRefusal(answer);
          onRefused?.(answer);
        }
      });
    });
  };
  const clear = () => {
    setRefusal(null);
    setSaved(false);
  };
  return { pending, refusal, saved, send, clear };
}
