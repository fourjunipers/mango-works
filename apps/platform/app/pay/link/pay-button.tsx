"use client";

import { useFormStatus } from "react-dom";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

export function PayButton() {
  const t = useTranslations("PayLink");
  const { pending } = useFormStatus();
  return (
    <Button type="submit" className="h-14 w-full text-lg" disabled={pending} focusableWhenDisabled>
      {t(pending ? "opening" : "pay")}
    </Button>
  );
}
