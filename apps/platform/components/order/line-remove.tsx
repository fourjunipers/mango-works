"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { OrderView, RemoveTarget } from "@/lib/order-view";

/** What the lines need for their X; without it they show none. */
export type LineRemoval = {
  onRemove: (target: RemoveTarget) => void;
  /** The rental on its way off the order: its line is grey. */
  leaving: string | null;
  /** A call of the page is on its way: every X waits. */
  pending: boolean;
};

/**
 * The X at the end of a line. It waits by aria-disabled, not disabled, so
 * the keyboard's place isn't lost when the answer is a refusal.
 */
export function RemoveButton({ target, removal }: { target: RemoveTarget; removal: LineRemoval }) {
  const t = useTranslations("OrderPage.lines");
  const waits = removal.pending || removal.leaving === target.rentalId;
  return (
    <Button
      type="button"
      variant="ghost"
      className="size-11 shrink-0 text-muted-foreground hover:text-foreground aria-disabled:pointer-events-none aria-disabled:opacity-50"
      aria-label={t("remove", { name: [target.name, target.plate].filter(Boolean).join(" ") })}
      aria-disabled={waits || undefined}
      data-testid={`line-remove-${target.rentalId}`}
      onClick={() => {
        if (!waits) removal.onRemove(target);
      }}
    >
      <X aria-hidden />
    </Button>
  );
}

const ID = "line-removed";

/** Under the lines for a few seconds: "Honda Click removed." Read out, and the keyboard goes on from here. */
export function RemovedNote({ name }: { name: string | null }) {
  const t = useTranslations("OrderPage.lines");
  const note = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // The X that was pressed is gone, and the focus with it.
    if (name !== null && (document.activeElement ?? document.body) === document.body) note.current?.focus({ preventScroll: true });
  }, [name]);
  return (
    <p
      ref={note}
      id={ID}
      tabIndex={-1}
      aria-live="polite"
      data-testid={ID}
      className="px-1 text-sm text-muted-foreground outline-none not-empty:pt-2"
    >
      {name !== null && t("removed", { name })}
    </p>
  );
}

/** Is this rental, or the extra of one, still on the page? */
const onPage = (order: OrderView, rentalId: string) =>
  order.rentals.some(
    (r) => r.remove?.rentalId === rentalId || r.lines.some((l) => l.remove?.rentalId === rentalId),
  );

/**
 * The line on its way off, and the note once it is gone. `sent` when the X
 * is pressed; `gone` or `stays` when the answer came. The line stays grey
 * until the order read again is without it.
 */
export function useLineRemoval(order: OrderView, seconds = 6) {
  const [leaving, setLeaving] = useState<RemoveTarget | null>(null);
  const [answered, setAnswered] = useState(false);
  const [removed, setRemoved] = useState<string | null>(null);
  if (leaving && answered && !onPage(order, leaving.rentalId)) {
    setLeaving(null);
    setAnswered(false);
    setRemoved(leaving.name);
  }
  useEffect(() => {
    if (removed === null) return;
    const id = setTimeout(() => setRemoved(null), seconds * 1000);
    return () => clearTimeout(id);
  }, [removed, seconds]);
  return {
    leaving: leaving?.rentalId ?? null,
    removed,
    sent: (target: RemoveTarget) => {
      setRemoved(null);
      setAnswered(false);
      setLeaving(target);
    },
    gone: () => setAnswered(true),
    stays: () => {
      setLeaving(null);
      setAnswered(false);
    },
  };
}
