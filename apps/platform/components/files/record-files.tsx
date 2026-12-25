"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { RecordKind } from "@/lib/files/upload";
import { NoDrive, PhotoButtons, usePhotoProblem } from "./photo-buttons";
import { readyPhoto, sendPhoto, typeOf, type FileType } from "./send-photo";

/**
 * The files of one record, a customer's documents: the list, "Take photo"
 * and "Choose from phone". On the customer's page, and on an order for a
 * customer who was just added. It stands on its own, outside any form: a
 * photo is sent by itself, so a photo that does not arrive never takes typed
 * text with it.
 *
 * - A photo is shrunk and redrawn in the browser before it is sent
 *   (lib/files/shrink.ts); a PDF goes as it is.
 * - "Open" is a plain link, never Next's own, which may load a page in
 *   advance and so log an opening that never happened.
 * - When a photo does not arrive the page says so in words, with no button:
 *   "This photo didn't arrive. Refresh the page and add it again."
 * - The page opens first and asks Drive afterwards: while a photo is "still
 *   being checked", our server is asked to finish it, at once and then every
 *   minute (the database lets a file rest for 5 minutes after a try).
 */
const ASK_AGAIN_MS = 60_000;

export type RecordFileRow = {
  id: string;
  fileType: string;
  state: "uploading" | "ready" | "failed";
  problem: string | null;
  /** When it was added, in words. */
  added: string;
  /** Who added it; null: no longer in the team. */
  by: string | null;
};

export function RecordFiles({
  slug,
  recordKind,
  recordId,
  files,
  connected,
  mayConnect,
  onChanged,
}: {
  slug: string;
  recordKind: RecordKind;
  recordId: string;
  files: RecordFileRow[];
  /** The shop's Drive is connected: photos can be added and opened. */
  connected: boolean;
  /** The owner: "Connect Google Drive in Settings". Anybody else: "Ask the owner". */
  mayConnect: boolean;
  /** Where the list isn't the page's own: reads it again. Else the page is read again. */
  onChanged?: () => void;
}) {
  const t = useTranslations("Files.photos");
  const typeWords = useTranslations("Files.type");
  const words = usePhotoProblem();
  const { refresh } = useRouter();
  const readAgain = onChanged ?? refresh;
  const [busy, setBusy] = useState<"sending" | "deleting" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** The list as it was when a send's time was up: until a new list comes, that photo is counted here. */
  const [unlisted, setUnlisted] = useState<RecordFileRow[] | null>(null);
  const listed = files.filter((file) => file.state === "uploading").length;
  const checking = listed + (unlisted === files ? 1 : 0);

  // Once on screen: ask our server to finish what is still being checked.
  const unfinished = listed > 0 && connected;
  useEffect(() => {
    if (!unfinished) return;
    let left = false;
    const ask = () =>
      void fetch("/api/files/settle", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ shop: slug, recordKind, recordId }),
      })
        .then((response) => (response.ok && !left ? readAgain() : undefined))
        .catch(() => undefined);
    ask();
    // Not from a tab nobody looks at.
    const again = setInterval(() => (document.hidden ? undefined : ask()), ASK_AGAIN_MS);
    return () => {
      left = true;
      clearInterval(again);
    };
  }, [unfinished, slug, recordKind, recordId, readAgain]);

  async function add(file: File, fileType: FileType) {
    setBusy("sending");
    setProblem(null);
    setNote(null);
    const photo = await readyPhoto(file);
    if (!photo.ok) setProblem(words(photo.problem));
    else {
      const sent = await sendPhoto({ slug, recordKind, recordId }, fileType, photo);
      // The time was up and the photo may have arrived: the one line "still being checked" says it.
      if (!sent.ok && sent.checking) setUnlisted(files);
      else if (!sent.ok) setProblem(words(sent.problem));
      // A row may have been written: the list shows it as "being checked".
      if (sent.ok || sent.checking || sent.answered) readAgain();
    }
    setBusy(null);
  }

  async function remove(id: string) {
    if (!window.confirm(t("deleteQuestion"))) return;
    setBusy("deleting");
    setProblem(null);
    setNote(null);
    try {
      const response = await fetch(`/api/files/${id}/delete`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ shop: slug }),
      });
      const answer = (await response.json().catch(() => null)) as { ok?: boolean; state?: string } | null;
      if (answer?.ok === true) {
        setNote(t(answer.state === "deleted" ? "deleted" : "toDelete"));
        readAgain();
      } else setProblem(t("refused.not_allowed"));
    } catch {
      setProblem(t("failed"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      {files.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : (
        <ul className="divide-y">
          {files.map((file) => (
            <li key={file.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0 space-y-1">
                <p className="text-sm">
                  {file.by
                    ? t("row", { type: typeWords(typeOf(file.fileType)), date: file.added, name: file.by })
                    : t("rowNoName", { type: typeWords(typeOf(file.fileType)), date: file.added })}
                </p>
                {file.state === "failed" && (
                  <p role="alert" className="text-sm text-destructive">
                    {t("failed")}
                  </p>
                )}
                {file.state === "ready" && file.problem === "not_in_drive" && <p className="text-sm text-destructive">{t("notInDrive")}</p>}
                {file.state === "ready" && file.problem === "in_bin" && <p className="text-sm text-destructive">{t("inBin")}</p>}
              </div>
              <div className="flex gap-2">
                {file.state === "ready" && connected && (
                  <a
                    href={`/api/files/${file.id}?shop=${slug}`}
                    target="_blank"
                    rel="noopener"
                    className="inline-flex h-11 items-center rounded-lg border px-4 text-sm font-medium hover:bg-muted"
                  >
                    {t("open")}
                  </a>
                )}
                {file.state !== "failed" && (
                  <Button type="button" variant="destructive" className="h-11 px-4" disabled={busy !== null} onClick={() => remove(file.id)}>
                    {t("delete")}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {checking > 0 && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("checking", { count: checking })}
        </p>
      )}
      {note && (
        <p role="status" className="text-sm">
          {note}
        </p>
      )}
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      {busy === "sending" && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("adding")}
        </p>
      )}
      {connected ? (
        <PhotoButtons busy={busy !== null} onChosen={(file, type) => void add(file, type)} />
      ) : (
        <NoDrive slug={slug} mayConnect={mayConnect} />
      )}
    </div>
  );
}
