"use client";

import { useId, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { inputClass } from "@/components/form";
import { cn } from "@/lib/utils";
import { FILE_TYPES, typeOf, type FileType, type PhotoProblem } from "./send-photo";

/** A finger, not a mouse: a phone or a tablet, which has a camera to open. */
const COARSE = "(pointer: coarse)";
const watch = (changed: () => void) => {
  const query = window.matchMedia(COARSE);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
};
const usePhone = () => useSyncExternalStore(watch, () => window.matchMedia(COARSE).matches, () => false);

/** Why a photo was refused, in words. */
export function usePhotoProblem() {
  const t = useTranslations("Files.photos");
  return (problem: PhotoProblem) => (problem === "failed" ? t("failed") : t(`refused.${problem}`));
}

/**
 * The kind of document, then "Take photo" and "Choose from phone" (which
 * also takes a picture saved from LINE); on a computer one button, "Choose a
 * file". A photo is handed on as soon as it is chosen.
 */
export function PhotoButtons({
  busy,
  onChosen,
}: {
  busy: boolean;
  onChosen: (file: File, fileType: FileType) => void;
}) {
  const t = useTranslations("Files.photos");
  const typeWords = useTranslations("Files.type");
  const id = useId();
  const phone = usePhone();
  const [fileType, setFileType] = useState<FileType>(FILE_TYPES[0]);
  const button = (words: string, first: boolean, input: React.ComponentProps<"input">) => (
    <label
      aria-disabled={busy}
      className={cn(
        "relative inline-flex h-11 cursor-pointer items-center rounded-lg border px-4 text-sm font-medium has-focus-visible:ring-2 has-focus-visible:ring-ring aria-disabled:pointer-events-none aria-disabled:opacity-50",
        first ? "border-transparent bg-primary text-primary-foreground hover:bg-primary/80" : "bg-card hover:bg-muted",
      )}
    >
      {words}
      <input
        type="file"
        className="sr-only"
        disabled={busy}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onChosen(file, fileType);
          // The same photo can be chosen again.
          event.target.value = "";
        }}
        {...input}
      />
    </label>
  );
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <p id={`${id}-kind`} className="text-sm font-medium">
          {t("kind")}
        </p>
        <select
          aria-labelledby={`${id}-kind`}
          className={inputClass}
          value={fileType}
          disabled={busy}
          onChange={(event) => setFileType(typeOf(event.target.value))}
        >
          {FILE_TYPES.map((type) => (
            <option key={type} value={type}>
              {typeWords(type)}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap gap-2">
        {phone && button(t("take"), true, { accept: "image/*", capture: "environment" })}
        {button(t(phone ? "choose" : "chooseFile"), !phone, { accept: "image/jpeg,image/png,image/webp,application/pdf" })}
      </div>
    </div>
  );
}

/** No Drive: the way to Settings for the owner, who to ask for anybody else. */
export function NoDrive({ slug, mayConnect }: { slug: string; mayConnect: boolean }) {
  const t = useTranslations("Files.photos");
  return mayConnect ? (
    <p className="text-sm">
      <a href={`/${slug}/settings/files`} className="inline-flex min-h-11 items-center font-medium underline underline-offset-4">
        {t("notConnectedOwner")}
      </a>
    </p>
  ) : (
    <p className="text-sm text-muted-foreground">{t("notConnected")}</p>
  );
}
