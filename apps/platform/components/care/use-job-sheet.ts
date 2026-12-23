"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { JobRefusal } from "@/lib/job-save";
import { useCardSaved, type SavedPlace } from "./card-saved";
import { useCareSave } from "./use-care-save";

/**
 * A sheet with a job's form in it. It stays open while a save is on its way,
 * so its answer is always seen: nobody goes on believing that a vehicle is
 * blocked when it isn't. Closed after an answer was lost, it reads the page
 * again: the job may be there. On the bike card what it saves is confirmed
 * at `place`, and the focus is kept when the button that opened it goes.
 */
export function useJobSheet(place: SavedPlace) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const card = useCardSaved();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const savingRef = useRef(false);
  const lostRef = useRef(false);
  const leave = () => {
    setOpen(false);
    if (lostRef.current) {
      card?.left(buttonRef.current);
      router.refresh();
    }
    lostRef.current = false;
  };
  return {
    open,
    show: () => {
      card?.opened();
      setOpen(true);
    },
    /** Saved: the action has refreshed the page. */
    done: () => {
      // An answer lost before this one is no longer in doubt.
      lostRef.current = false;
      setOpen(false);
      card?.saved(place, buttonRef.current);
    },
    /** The cross, a tap outside, and the dialog closed by Escape. */
    close: () => {
      if (!savingRef.current) return leave();
      // Escape has closed it already: back it comes, as it was.
      const dialog = formRef.current?.closest("dialog");
      if (dialog && !dialog.open) dialog.showModal();
    },
    buttonRef,
    formRef,
    savingRef,
    lostRef,
  };
}
export type JobSheet = ReturnType<typeof useJobSheet>;

/** useCareSave() for a form in such a sheet. */
export function useJobSave({ formRef, savingRef, lostRef }: JobSheet) {
  const save = useCareSave<JobRefusal>();
  const { pending, refusal } = save;
  useLayoutEffect(() => {
    savingRef.current = pending;
    if (!pending) return;
    // Escape: stopped before it closes the dialog, where the browser lets us.
    const dialog = formRef.current?.closest("dialog");
    const stay = (event: Event) => event.preventDefault();
    dialog?.addEventListener("cancel", stay);
    return () => {
      savingRef.current = false;
      dialog?.removeEventListener("cancel", stay);
    };
  }, [pending, formRef, savingRef]);
  useLayoutEffect(() => {
    if (refusal?.reason === "no_answer") lostRef.current = true;
  }, [refusal, lostRef]);
  return save;
}
