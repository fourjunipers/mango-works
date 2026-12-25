"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { addPoint, FIELD, startStroke, strokePath, strokesProblem, type Strokes } from "@/lib/agreement/strokes";
import { cn } from "@/lib/utils";

/** The strokes as they were drawn, in the field's own shape. */
export function SignatureImage({ strokes, label, className }: { strokes: Strokes; label: string; className?: string }) {
  return (
    <svg
      viewBox={`0 0 ${FIELD.width} ${FIELD.height}`}
      role="img"
      aria-label={label}
      className={cn("block w-full", className)}
      fill="none"
      stroke="currentColor"
      strokeWidth={6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {strokes.map((stroke, i) => (
        <path key={i} d={strokePath(stroke)} />
      ))}
    </svg>
  );
}

/**
 * The field to sign in, over the whole width: lying open in the page, a
 * scroll would draw a line in it. Clear and Done; Escape leaves what was
 * there. Drawn only while it is open.
 */
export function SignatureDialog({
  strokes: before,
  onDone,
  onClose,
}: {
  strokes: Strokes;
  onDone: (strokes: Strokes) => void;
  onClose: () => void;
}) {
  const t = useTranslations("AgreementPage");
  const dialog = useRef<HTMLDialogElement>(null);
  const [strokes, setStrokes] = useState(before);
  const [small, setSmall] = useState(false);
  /** The one finger that draws: a second one, or a palm, draws nothing. */
  const finger = useRef<number | null>(null);
  useEffect(() => {
    const open = dialog.current;
    if (open && !open.open) open.showModal();
  }, []);

  const place = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return [
      ((event.clientX - box.left) / box.width) * FIELD.width,
      ((event.clientY - box.top) / box.height) * FIELD.height,
    ] as const;
  };
  const lift = (event: PointerEvent<HTMLDivElement>) => {
    if (finger.current === event.pointerId) finger.current = null;
  };
  return (
    <dialog
      ref={dialog}
      aria-label={t("dialog")}
      data-testid="signature-dialog"
      onClose={onClose}
      className="m-auto w-full max-w-none border-y bg-card p-3 text-foreground backdrop:bg-black/50"
    >
      <p className="mb-2 text-base font-medium">{t("dialog")}</p>
      <div
        data-testid="signature-field"
        style={{ aspectRatio: `${FIELD.width} / ${FIELD.height}`, maxWidth: `calc((100dvh - 9rem) * ${FIELD.width / FIELD.height})` }}
        className="mx-auto w-full touch-none rounded-lg border-2 border-dashed border-input bg-background select-none"
        onPointerDown={(event) => {
          if (finger.current !== null || event.button !== 0) return;
          const next = startStroke(strokes, ...place(event));
          if (next === strokes) return;
          finger.current = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
          setSmall(false);
          setStrokes(next);
        }}
        onPointerMove={(event) => {
          if (finger.current !== event.pointerId) return;
          const at = place(event);
          setStrokes((now) => addPoint(now, ...at));
        }}
        onPointerUp={lift}
        onPointerCancel={lift}
      >
        <SignatureImage strokes={strokes} label={t("dialog")} className="pointer-events-none" />
      </div>
      <div className="mx-auto mt-3 flex max-w-3xl items-center gap-3">
        <Button
          type="button"
          variant="outline"
          className="h-12 flex-1 text-base"
          onClick={() => {
            setSmall(false);
            setStrokes([]);
          }}
        >
          {t("clear")}
        </Button>
        <Button
          type="button"
          className="h-12 flex-1 text-base"
          onClick={() => {
            if (strokesProblem(strokes) === "too_small") return setSmall(true);
            if (strokes !== before) onDone(strokes);
            dialog.current?.close();
          }}
        >
          {t("done")}
        </Button>
      </div>
      <p role="alert" className="mt-2 min-h-6 text-center text-sm text-destructive">
        {small && t("problem.tooSmall")}
      </p>
    </dialog>
  );
}
