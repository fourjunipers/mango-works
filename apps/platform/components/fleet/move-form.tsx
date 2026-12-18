"use client";

import { useTranslations } from "next-intl";
import { useActionState, type ReactNode } from "react";
import { moveProduct } from "@/app/[tenant]/products/actions";
import type { FormState } from "@/components/action-form";

/**
 * One of a line's two move forms ("Move up", "Move down": order-controls
 * MoveForms), bound to moveProduct() through useActionState, so it still
 * works without JavaScript. A move that fails says so under the line rather
 * than leave the order as it was without a word (issue 251).
 */
export function MoveForm({ id, children }: { id: string; children: ReactNode }) {
  const [state, action] = useActionState(moveProduct, {});
  return (
    <>
      <form id={id} action={action} hidden>
        {children}
      </form>
      <MoveError state={state} />
    </>
  );
}

/** What went wrong with a move, if anything: words of "FormErrors". */
export function MoveError({ state }: { state: FormState }) {
  const t = useTranslations("FormErrors");
  const key = state.errors?.form;
  if (!key) return null;
  // Keys come from the server, so they are checked at run time.
  const known = key as "moveFailed";
  return (
    <p role="alert" className="px-3 py-2 text-sm text-destructive">
      {t.has(known) ? t(known) : t("moveFailed")}
    </p>
  );
}
