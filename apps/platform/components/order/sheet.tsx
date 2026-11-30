"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

/**
 * A modal dialog: a sheet rising from the bottom edge on a phone, a centred
 * box from 640 px (the same pattern as Products › Stock). Closes with its
 * button, Escape or a tap outside. What is inside is drawn only while it is
 * open, so a form starts fresh each time.
 */
export function OrderSheet({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const t = useTranslations("Common");
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={heading}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
      className="fixed inset-x-0 top-auto bottom-0 m-0 max-h-[92dvh] w-full max-w-full overflow-y-auto rounded-t-2xl border bg-card p-0 text-foreground shadow-xl backdrop:bg-black/50 sm:inset-0 sm:m-auto sm:h-fit sm:max-w-lg sm:rounded-xl"
    >
      {open && (
        <div className="p-4 pb-6 sm:p-6">
          <div className="mb-4 flex items-start justify-between gap-3 border-b pb-3">
            <h2 id={heading} className="text-lg font-semibold">
              {title}
            </h2>
            <Button
              type="button"
              variant="ghost"
              className="-mt-1 -mr-2 h-11 px-3"
              onClick={onClose}
            >
              {t("close")}
            </Button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}
