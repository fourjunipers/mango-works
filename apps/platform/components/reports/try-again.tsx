"use client";

import { useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

/**
 * Reads the page again. While it reads the button keeps the focus. When the
 * figures come, the button goes away with the message, and the focus moves
 * to the heading they stand under.
 */
export function TryAgain({ heading }: { heading: string }) {
  const t = useTranslations("Reports");
  const router = useRouter();
  const [pending, start] = useTransition();
  const pressed = useRef(false);
  useEffect(
    () => () => {
      if (!pressed.current) return;
      requestAnimationFrame(() => {
        // Only a focus that was lost with this button is moved.
        if (document.activeElement === document.body)
          document.getElementById(heading)?.focus();
      });
    },
    [heading],
  );
  return (
    <Button
      type="button"
      variant="outline"
      className="h-11 px-4 text-foreground"
      disabled={pending}
      focusableWhenDisabled
      onClick={() => {
        pressed.current = true;
        start(() => router.refresh());
      }}
    >
      {t(pending ? "trying" : "tryAgain")}
    </Button>
  );
}
