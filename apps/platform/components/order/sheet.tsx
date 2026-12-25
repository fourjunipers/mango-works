"use client";

import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A modal dialog: a sheet rising from the bottom edge on a phone, a centred
 * box from 640 px (the same pattern as Products › Stock). Closes with its
 * button, Escape or a tap outside. What is inside is drawn only while it is
 * open, so a form starts fresh each time.
 *
 * `locked`: what is inside is sending, and its answer must be seen: neither
 * the button, Escape (a phone's Back) nor a tap outside closes it.
 */
export function OrderSheet({
  open,
  onClose,
  title,
  locked = false,
  tall = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  locked?: boolean;
  /**
   * For a list with a search on top: the window's top edge stands still
   * while the list gets shorter, so the search neither jumps nor lands
   * behind a phone's keyboard.
   */
  tall?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations("Common");
  const ref = useRef<HTMLDialogElement>(null);
  // What had the focus when it opened: the browser gives it back on closing.
  const opener = useRef<Element | null>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      opener.current = document.activeElement;
      dialog.showModal();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);
  // A press in a list sets something and takes the whole window away: closed
  // first, so that the browser gives the focus back to what opened it.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!tall || !dialog) return;
    return () => dialog.close();
  }, [tall]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={heading}
      aria-busy={locked || undefined}
      onKeyDown={(event) => {
        if (locked && event.key === "Escape") event.preventDefault();
      }}
      onCancel={(event) => {
        if (locked && event.target === ref.current) event.preventDefault();
      }}
      onClose={(event) => {
        if (event.target !== ref.current) return;
        // A browser may close it all the same (a second Back): open it again.
        // A tap in between lands on the page and takes the focus from the
        // button that opened it: given back first, so the browser goes on
        // remembering that button.
        if (locked) {
          if (opener.current instanceof HTMLElement) opener.current.focus();
          ref.current.showModal();
        } else onClose();
      }}
      onClick={(event) => {
        if (event.target === ref.current && !locked) onClose();
      }}
      className={cn(
        "fixed inset-x-0 top-auto bottom-0 m-0 max-h-[92dvh] w-full max-w-full overflow-y-auto rounded-t-2xl border bg-card p-0 text-foreground shadow-xl backdrop:bg-black/50 sm:inset-0 sm:m-auto sm:h-fit sm:max-w-lg sm:rounded-xl",
        tall && "max-sm:h-[92dvh] sm:mt-[8vh] sm:max-h-[84vh]",
      )}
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
              disabled={locked}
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
