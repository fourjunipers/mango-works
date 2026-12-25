"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { NoDrive, PhotoButtons, usePhotoProblem } from "./photo-buttons";
import { readyPhoto, sendPhoto, type FileType, type PhotoProblem, type ReadyPhoto } from "./send-photo";

/** What a page is told about the shop's Drive: photos can be added, and who may connect it. */
export type PhotoField = { connected: boolean; mayConnect: boolean };

export type WaitingPhoto = ReadyPhoto & { key: string; fileType: FileType; name: string };
export type NotArrived = { key: string; fileType: FileType; problem: PhotoProblem };

/**
 * Photos chosen before there is a customer to hang them on: a list on the
 * page, with the same two buttons as everywhere. Each is made ready as soon
 * as it is chosen, so what can't be sent is said before anything is saved.
 */
export function WaitingPhotos({
  slug,
  field,
  photos,
  disabled,
  onChange,
  onBusy,
}: {
  slug: string;
  field: PhotoField;
  photos: WaitingPhoto[];
  disabled: boolean;
  onChange: (change: (now: WaitingPhoto[]) => WaitingPhoto[]) => void;
  /** A photo is being made ready: saving now would leave it behind. */
  onBusy: (busy: boolean) => void;
}) {
  const t = useTranslations("Files.photos");
  const typeWords = useTranslations("Files.type");
  const words = usePhotoProblem();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<PhotoProblem | null>(null);
  const choose = async (file: File, fileType: FileType) => {
    setProblem(null);
    setBusy(true);
    onBusy(true);
    const ready = await readyPhoto(file);
    if (ready.ok) {
      const { bytes, fingerprint } = ready;
      onChange((now) => [...now, { key: crypto.randomUUID(), fileType, name: file.name, bytes, fingerprint }]);
    } else setProblem(ready.problem);
    setBusy(false);
    onBusy(false);
  };
  return (
    <section aria-label={t("title")} className="space-y-3">
      <h2 className="text-sm font-medium">{t("title")}</h2>
      {photos.length > 0 && (
        <>
          <ul className="divide-y rounded-md border bg-card px-3">
            {photos.map((photo) => (
              <li key={photo.key} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0 text-sm">
                  <p>{typeWords(photo.fileType)}</p>
                  <p className="truncate text-xs text-muted-foreground">{photo.name}</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 shrink-0 px-4"
                  disabled={disabled}
                  aria-label={t("removeOne", { type: typeWords(photo.fileType) })}
                  onClick={() => onChange((now) => now.filter((other) => other.key !== photo.key))}
                >
                  {t("remove")}
                </Button>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{t("waiting")}</p>
        </>
      )}
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {words(problem)}
        </p>
      )}
      {field.connected ? (
        <PhotoButtons busy={busy || disabled} onChosen={(file, type) => void choose(file, type)} />
      ) : (
        <NoDrive slug={slug} mayConnect={field.mayConnect} />
      )}
    </section>
  );
}

/** Sends them one after the other; the answer is what did not arrive. One "still being checked" may have. */
export async function sendWaiting(
  slug: string,
  customerId: string,
  photos: readonly WaitingPhoto[],
  onEach: (number: number) => void,
): Promise<NotArrived[]> {
  const left: NotArrived[] = [];
  for (const [at, photo] of photos.entries()) {
    onEach(at + 1);
    const sent = await sendPhoto({ slug, recordKind: "customer", recordId: customerId }, photo.fileType, photo);
    if (!sent.ok && !sent.checking) left.push({ key: photo.key, fileType: photo.fileType, problem: sent.problem });
  }
  return left;
}

/** The customer is saved and a photo isn't there: which, why, and the way to their page. */
export function PhotosNotArrived({ href, photos }: { href: string; photos: readonly NotArrived[] }) {
  const t = useTranslations("Files.photos");
  const typeWords = useTranslations("Files.type");
  return (
    <div className="max-w-2xl space-y-4">
      <div role="alert" className="space-y-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
        <p>{t("notArrived", { count: photos.length })}</p>
        <ul className="list-disc pl-5">
          {photos.map((photo) => (
            <li key={photo.key}>
              {photo.problem === "failed"
                ? typeWords(photo.fileType)
                : t("notArrivedOne", { type: typeWords(photo.fileType), why: t(`refused.${photo.problem}`) })}
            </li>
          ))}
        </ul>
      </div>
      <a
        href={href}
        className="inline-flex h-11 items-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/80"
      >
        {t("openCustomer")}
      </a>
    </div>
  );
}
