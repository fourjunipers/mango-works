"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/form";
import { browserPicture, shrinkPhoto } from "@/lib/files/shrink";
import type { RecordKind } from "@/lib/files/upload";

/**
 * The files of one record, a customer's documents: the list and "Add a
 * photo". The customer's page will show it (file storage part 4b). It stands
 * on its own, outside any form: a photo is sent by itself, so a photo that
 * does not arrive never takes typed text with it.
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

/** The kinds of document of a customer, in the order they are asked for. */
const TYPES = ["passport", "driving_licence", "idp", "visa", "other"] as const;
type FileType = (typeof TYPES)[number];
const typeOf = (value: string): FileType => TYPES.find((type) => type === value) ?? "other";

const REFUSED = ["not_a_photo", "too_big", "cant_redraw", "drive_full", "not_connected", "not_allowed", "not_found"] as const;

export function RecordFiles({
  slug,
  recordKind,
  recordId,
  files,
  connected,
  mayConnect,
}: {
  slug: string;
  recordKind: RecordKind;
  recordId: string;
  files: RecordFileRow[];
  /** The shop's Drive is connected: photos can be added and opened. */
  connected: boolean;
  /** The owner: "Connect Google Drive in Settings". Anybody else: "Ask the owner". */
  mayConnect: boolean;
}) {
  const t = useTranslations("Files.photos");
  const typeWords = useTranslations("Files.type");
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [fileType, setFileType] = useState<FileType>(TYPES[0]);
  const [busy, setBusy] = useState(false);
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
        .then((response) => (response.ok && !left ? router.refresh() : undefined))
        .catch(() => undefined);
    ask();
    // Not from a tab nobody looks at.
    const again = setInterval(() => (document.hidden ? undefined : ask()), ASK_AGAIN_MS);
    return () => {
      left = true;
      clearInterval(again);
    };
  }, [unfinished, slug, recordKind, recordId, router]);

  async function add(file: File) {
    setBusy(true);
    setProblem(null);
    setNote(null);
    const refused = (reason: string | undefined) =>
      setProblem(REFUSED.some((word) => word === reason) ? t(`refused.${reason as (typeof REFUSED)[number]}`) : t("failed"));
    try {
      const shrunk = await shrinkPhoto(new Uint8Array(await file.arrayBuffer()), browserPicture);
      if (!shrunk.ok) return refused(shrunk.reason);
      const form = new FormData();
      form.set("shop", slug);
      form.set("recordKind", recordKind);
      form.set("recordId", recordId);
      form.set("fileType", fileType);
      form.set("fingerprint", shrunk.fingerprint);
      form.set("file", new Blob([shrunk.bytes as Uint8Array<ArrayBuffer>]));
      const response = await fetch("/api/files", { method: "POST", body: form });
      const answer = (await response.json().catch(() => null)) as { ok?: boolean; reason?: string; checking?: boolean } | null;
      if (answer?.ok === true) return router.refresh();
      // The time was up and the photo may have arrived: the one line "still being checked" says it.
      if (answer?.checking === true) setUnlisted(files);
      else refused(answer?.reason);
      // A row may have been written: the list shows it as "being checked".
      router.refresh();
    } catch {
      setProblem(t("failed"));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function remove(id: string) {
    if (!window.confirm(t("deleteQuestion"))) return;
    setBusy(true);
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
        router.refresh();
      } else setProblem(t("refused.not_allowed"));
    } catch {
      setProblem(t("failed"));
    } finally {
      setBusy(false);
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
                  <Button type="button" variant="destructive" className="h-11 px-4" disabled={busy} onClick={() => remove(file.id)}>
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
      {connected ? (
        <div className="space-y-3">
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
            {TYPES.map((type) => (
              <option key={type} value={type}>
                {typeWords(type)}
              </option>
            ))}
          </select>
          <input
            ref={input}
            id={`${id}-photo`}
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            className="sr-only"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void add(file);
            }}
          />
          <label
            htmlFor={`${id}-photo`}
            aria-disabled={busy}
            className="inline-flex h-11 cursor-pointer items-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground focus-within:ring-2 hover:bg-primary/80 aria-disabled:pointer-events-none aria-disabled:opacity-50"
          >
            {busy ? t("adding") : t("add")}
          </label>
        </div>
      ) : mayConnect ? (
        <p className="text-sm">
          <a href={`/${slug}/settings/files`} className="font-medium underline underline-offset-4">
            {t("notConnectedOwner")}
          </a>
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">{t("notConnected")}</p>
      )}
    </div>
  );
}
