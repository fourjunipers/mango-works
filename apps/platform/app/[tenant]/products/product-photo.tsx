"use client";

import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { browserPicture } from "@/lib/files/shrink";
import { shrinkProductPhoto } from "@/lib/files/product-photo";
import { removeProductPhotoAction, saveProductPhotoAction } from "./photo-actions";

/**
 * The one photo of a product, on its Details tab: add, change, take away. It
 * stands outside the product's form and is saved by itself, at once, so a
 * photo that can't be saved never takes typed text with it. It is made small
 * and drawn anew here (lib/files/product-photo.ts) before anything is sent.
 */
export function ProductPhoto({
  slug,
  id,
  name,
  photo,
}: {
  slug: string;
  id: string;
  name: string;
  /** The small picture as a data address; null: none yet. */
  photo: string | null;
}) {
  const t = useTranslations("Products.photo");
  const field = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function run(work: (form: FormData) => Promise<string | null>, done: string) {
    setBusy(true);
    setProblem(null);
    setNote(null);
    const form = new FormData();
    form.set("slug", slug);
    form.set("id", id);
    try {
      const wrong = await work(form);
      if (wrong) setProblem(t(`refused.${wrong}` as "refused.failed"));
      else setNote(done);
    } catch {
      setProblem(t("refused.failed"));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  const add = (file: File) =>
    run(async (form) => {
      const made = await shrinkProductPhoto(new Uint8Array(await file.arrayBuffer()), browserPicture);
      if (!made.ok) return made.reason;
      for (const size of ["small", "large"] as const)
        form.set(size, new Blob([made[size] as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
      return saveProductPhotoAction(form);
    }, t("saved"));

  return (
    <div className="space-y-3">
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element -- made small already; nothing for the optimiser to do
        <img src={photo} alt={t("alt", { name })} className="max-h-40 max-w-60 rounded-md object-contain" />
      ) : (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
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
      <div className="flex flex-wrap gap-2">
        <input
          ref={input}
          id={field}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="peer sr-only"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void add(file);
          }}
        />
        <label
          htmlFor={field}
          aria-disabled={busy}
          className="inline-flex h-11 cursor-pointer items-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground peer-focus-visible:ring-2 hover:bg-primary/80 aria-disabled:pointer-events-none aria-disabled:opacity-50"
        >
          {busy ? t("busy") : t(photo ? "change" : "add")}
        </label>
        {photo && (
          <Button
            type="button"
            variant="destructive"
            className="h-11 px-4"
            disabled={busy}
            onClick={() => {
              if (window.confirm(t("removeQuestion"))) void run(removeProductPhotoAction, t("removed"));
            }}
          >
            {t("remove")}
          </Button>
        )}
      </div>
    </div>
  );
}
