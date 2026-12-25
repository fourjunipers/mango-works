"use client";

import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Plate } from "./bits";

/** A line's plate, pressed to choose another bike; without one, "Assign a bike". */
export function ChooseBike({ plate, onPress }: { plate: string | null; onPress: () => void }) {
  const t = useTranslations("BikeList");
  return (
    <Button
      type="button"
      variant={plate ? "link" : "outline"}
      className={cn("h-11 sm:h-8", plate && "px-0")}
      data-testid="choose-bike"
      aria-haspopup="dialog"
      aria-label={plate ? t("change", { plate }) : undefined}
      onClick={onPress}
    >
      {plate ? (
        <>
          <Plate>{plate}</Plate>
          <ChevronDown aria-hidden />
        </>
      ) : (
        t("assign")
      )}
    </Button>
  );
}
