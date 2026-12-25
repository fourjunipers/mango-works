"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { X } from "lucide-react";
import { addCustomerDetails, findDuplicates, saveCustomer } from "@/app/[tenant]/customers/actions";
import { describedBy, Field, inputClass } from "@/components/form";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  addTag,
  changedFields,
  customerProblems,
  savedElsewhere,
  shownValues,
  type CustomerDuplicate,
  type CustomerField,
  type CustomerRefusal,
  type CustomerValues,
  type ExistingCustomer,
  type FieldProblem,
  type TextField,
} from "@/lib/customers";
import { answered } from "@/lib/no-answer";
import { cn } from "@/lib/utils";
import { FocusedAlert } from "@/components/focused-alert";
import { DuplicateList, ExistingCustomers } from "./duplicates";
import { PhotosNotArrived, sendWaiting, WaitingPhotos, type NotArrived, type PhotoField, type WaitingPhoto } from "@/components/files/waiting-photos";
import { CustomerRefusalMessage } from "./refusal";
import { useExisting } from "./use-existing";

export type Choice = { value: string; label: string };

const helps: Partial<Record<TextField, "nameHelp" | "phoneHelp" | "addressHelp" | "notesHelp">> = {
  full_name: "nameHelp",
  phone: "phoneHelp",
  local_address: "addressHelp",
  notes: "notesHelp",
};

/**
 * Adding a customer, or editing one (customer profiles, plan 1.4). What was
 * typed is kept apart from the saved copy: only fields that changed are
 * sent, with the copy's updated_at exactly as it came; and when someone else
 * saved first, Reload brings in their copy under what was typed here.
 */
export function CustomerForm({
  slug,
  customer,
  initial,
  countries,
  languages,
  photos,
  numberUnreadable = false,
  numberFailed = false,
}: {
  slug: string;
  /** The customer edited; none when adding one. */
  customer?: { id: string; updatedAt: string };
  initial: CustomerValues;
  countries: Choice[];
  languages: Choice[];
  /** Adding one: photos can be chosen before saving. None: nothing of it shows. */
  photos?: PhotoField | null;
  /** A passport number is stored and can't be read any more: typed again it is replaced, left empty it stays. */
  numberUnreadable?: boolean;
  /** It couldn't be read from the database: said, with no field to type over it. */
  numberFailed?: boolean;
}) {
  const t = useTranslations("Customers");
  const tPhotos = useTranslations("Files.photos");
  const router = useRouter();
  const [opened] = useState(initial);
  const [edits, setEdits] = useState<Partial<CustomerValues>>({});
  const [typedTag, setTypedTag] = useState("");
  const [problems, setProblems] = useState<Partial<Record<CustomerField, FieldProblem>>>({});
  const [refusal, setRefusal] = useState<CustomerRefusal | null>(null);
  const [reloaded, setReloaded] = useState(false);
  const [hits, setHits] = useState<{ asked: string; rows: CustomerDuplicate[] } | null>(null);
  const [pending, start] = useTransition();
  const [waiting, setWaiting] = useState<WaitingPhoto[]>([]);
  const [readying, setReadying] = useState(false);
  const [sending, setSending] = useState<number | null>(null);
  const [notArrived, setNotArrived] = useState<{ id: string; photos: NotArrived[] } | null>(null);

  const values = shownValues(initial, edits);
  const elsewhere = savedElsewhere(opened, initial, edits);
  const set = (change: Partial<CustomerValues>) => {
    setEdits((now) => ({ ...now, ...change }));
    // A field put right loses its message.
    setProblems((now) =>
      Object.fromEntries(Object.entries(now).filter(([field]) => !(field in change))),
    );
  };

  // Adding: who they may be already, with the choices. Editing: a hint, asked
  // while typing once the name, phone or email differs from the saved copy.
  const { full_name, phone, email } = values;
  const existing = useExisting(slug, customer ? null : { full_name, phone, email });
  const busy = pending || readying || existing.checking;
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const [checkFailed, setCheckFailed] = useState<object | null>(null);
  const [detailsRefusal, setDetailsRefusal] = useState<CustomerRefusal | null>(null);
  const id = customer?.id;
  const asked =
    customer &&
    (full_name !== initial.full_name || phone !== initial.phone || email !== initial.email)
      ? JSON.stringify([full_name, phone, email])
      : null;
  useEffect(() => {
    if (!asked) return;
    let live = true;
    const [askedName, askedPhone, askedEmail] = JSON.parse(asked) as string[];
    const timer = setTimeout(() => {
      void answered(
        () =>
          findDuplicates(slug, {
            id,
            full_name: askedName,
            phone: askedPhone,
            email: askedEmail,
          }),
        { ok: false, reason: "no_answer" } as CustomerRefusal,
      ).then((answer) => {
        if (live) setHits({ asked, rows: answer.ok ? answer.rows : [] });
      });
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [slug, id, asked]);
  const duplicates = asked && hits ? hits.rows : [];

  const addTyped = (): string[] | null => {
    const added = addTag(values.tags, typedTag);
    if ("problem" in added) {
      setProblems((now) => ({ ...now, tags: added.problem }));
      return null;
    }
    if (typedTag.trim()) set({ tags: added.tags });
    setTypedTag("");
    return added.tags;
  };

  /** Saved: the photos go after the customer, also when the page was left meanwhile. */
  const saved = async (customerId: string) => {
    const left = waiting.length > 0 ? await sendWaiting(slug, customerId, waiting, setSending) : [];
    // Left by the menu meanwhile: the late answer opens nothing.
    if (!here.current) return;
    if (left.length > 0) setNotArrived({ id: customerId, photos: left });
    else router.push(`/${slug}/customers/${customerId}`);
  };

  const submit = async (asNew = false) => {
    setRefusal(null);
    setCheckFailed(null);
    setDetailsRefusal(null);
    // A tag typed and not yet added is saved too.
    const tags = addTyped();
    if (!tags) {
      document.getElementById("tags")?.focus();
      return;
    }
    const wrong = customerProblems({ ...values, tags });
    setProblems(wrong);
    const first = Object.keys(wrong)[0];
    if (first) {
      document.getElementById(first)?.focus();
      return;
    }
    const changes = changedFields(initial, { ...edits, tags });
    if (customer && Object.keys(changes).length === 0) {
      router.push(`/${slug}/customers/${customer.id}`);
      return;
    }
    if (!customer && !asNew) {
      const next = await existing.beforeSave();
      if (next === "failed") setCheckFailed({});
      if (next !== "save") return;
    }
    start(async () => {
      const answer = await answered(
        () =>
          saveCustomer(slug, {
            ...(customer ? { id: customer.id, expectedUpdatedAt: customer.updatedAt } : {}),
            changes,
          }),
        { ok: false, reason: "no_answer" } as CustomerRefusal,
      );
      if (answer.ok) await saved(answer.id);
      else if (here.current) setRefusal(answer);
    });
  };

  // What was typed, with a tag not added yet: what would go to someone there.
  const withTag = addTag(values.tags, typedTag);
  const typedNow = "tags" in withTag ? { ...values, tags: withTag.tags } : values;
  const addDetails = (row: ExistingCustomer, details: Partial<CustomerValues>) => {
    setRefusal(null);
    setDetailsRefusal(null);
    setCheckFailed(null);
    const wrong = Object.fromEntries(
      Object.entries(customerProblems(typedNow)).filter(([field]) => field in details),
    );
    setProblems(wrong);
    const first = Object.keys(wrong)[0];
    if (first) {
      document.getElementById(first)?.focus();
      return;
    }
    start(async () => {
      const answer = await answered(
        async () =>
          // Only photos to add: nothing of the customer is saved.
          Object.keys(details).length === 0
            ? { ok: true as const }
            : addCustomerDetails(slug, { id: row.id, expectedUpdatedAt: row.updatedAt, details }),
        { ok: false, reason: "no_answer" } as CustomerRefusal,
      );
      if (answer.ok) await saved(row.id);
      else if (here.current) {
        setDetailsRefusal(answer);
        existing.again();
      }
    });
  };

  const wrap = (field: CustomerField, help: string | undefined, control: React.ReactNode) => {
    const other = elsewhere[field];
    return (
      <div key={field}>
        <Field
          id={field}
          label={t(`field.${field}`)}
          help={help}
          error={problems[field] && t(`form.problem.${problems[field]}`)}
        >
          {control}
        </Field>
        {other !== undefined && (
          <p className="mt-1 text-sm break-words" data-testid={`elsewhere-${field}`}>
            {other ? t("form.savedElsewhere", { value: other }) : t("form.savedEmpty")}
          </p>
        )}
      </div>
    );
  };
  const props = (field: CustomerField, help: string | undefined) => ({
    id: field,
    "aria-invalid": problems[field] ? true : undefined,
    "aria-describedby": describedBy(field, { help, error: problems[field] }),
  });
  const input = (field: TextField, more: React.ComponentProps<"input"> = {}) => {
    const help = helps[field] && t(`form.${helps[field]}`);
    return wrap(
      field,
      help,
      <input
        {...props(field, help)}
        value={values[field]}
        autoComplete="off"
        className={inputClass}
        onChange={(event) => set({ [field]: event.target.value })}
        {...more}
      />,
    );
  };
  const area = (field: TextField, rows: number) => {
    const help = helps[field] && t(`form.${helps[field]}`);
    return wrap(
      field,
      help,
      <textarea
        {...props(field, help)}
        rows={rows}
        value={values[field]}
        className={cn(inputClass, "h-auto py-2")}
        onChange={(event) => set({ [field]: event.target.value })}
      />,
    );
  };
  const select = (field: TextField, choices: Choice[]) =>
    wrap(
      field,
      undefined,
      <select
        {...props(field, undefined)}
        value={values[field]}
        className={inputClass}
        onChange={(event) => set({ [field]: event.target.value })}
      >
        <option value="">{t("form.notSet")}</option>
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>,
    );

  if (notArrived)
    return <PhotosNotArrived href={`/${slug}/customers/${notArrived.id}`} photos={notArrived.photos} />;

  return (
    <form
      noValidate
      className="max-w-2xl space-y-5"
      data-testid="customer-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {input("full_name", { "aria-required": true })}
      {input("phone", { type: "tel" })}
      {input("email", { type: "email" })}
      {/* Read out when it appears; what is in it can be opened. */}
      <div role="status">
        {duplicates.length > 0 && (
          <div className="rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground">
            <p className="font-medium">{t("duplicates.title")}</p>
            <p className="mb-2">{t("duplicates.help")}</p>
            <DuplicateList rows={duplicates} slug={slug} newTab />
          </div>
        )}
        {existing.rows.length > 0 && (
          <ExistingCustomers
            rows={existing.rows}
            slug={slug}
            place="customers"
            typed={typedNow}
            photos={waiting.length}
            display={(field, value) =>
              (field === "nationality" ? countries : field === "language" ? languages : []).find(
                (choice) => choice.value === value,
              )?.label ?? value
            }
            pending={busy}
            settling={existing.settling}
            onUse={(row) => router.push(`/${slug}/customers/${row.id}`)}
            onAdd={addDetails}
            onNew={() => void submit(true)}
          />
        )}
      </div>
      {detailsRefusal && <CustomerRefusalMessage refusal={detailsRefusal} slug={slug} details />}
      {input("line_id")}
      <div className="grid gap-5 sm:grid-cols-2">
        {select("nationality", countries)}
        {select("language", languages)}
      </div>
      {area("local_address", 2)}
      {wrap(
        "tags",
        t("form.tagsHelp"),
        <>
          {values.tags.length > 0 && (
            <ul className="flex flex-wrap gap-2" data-testid="form-tags">
              {values.tags.map((tag) => (
                <li
                  key={tag}
                  className="inline-flex max-w-full items-center rounded-full border bg-muted pl-3 text-sm"
                >
                  <span className="min-w-0 break-words">{tag}</span>
                  <button
                    type="button"
                    aria-label={t("form.removeTag", { tag })}
                    className="flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-card"
                    onClick={() => {
                      set({ tags: values.tags.filter((other) => other !== tag) });
                      document.getElementById("tags")?.focus();
                    }}
                  >
                    <X aria-hidden className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            <input
              {...props("tags", t("form.tagsHelp"))}
              value={typedTag}
              autoComplete="off"
              className={cn(inputClass, "flex-1")}
              onChange={(event) => setTypedTag(event.target.value)}
              onKeyDown={(event) => {
                // Enter adds the tag; an empty box lets Enter save the form.
                // While Thai or Chinese is being composed, Enter is the keyboard's.
                if (event.key !== "Enter" || event.nativeEvent.isComposing || !typedTag.trim())
                  return;
                event.preventDefault();
                addTyped();
              }}
            />
            <Button type="button" variant="outline" className="h-11" onClick={addTyped}>
              {t("form.addTag")}
            </Button>
          </div>
        </>,
      )}
      {area("notes", 4)}
      {numberFailed && (
        <p role="alert" className="text-sm text-destructive">
          {t("number.failed")}
        </p>
      )}
      {/* With no name, no memory and no spelling help: a browser may send a word to its maker to check it. */}
      {values.passport_number !== undefined &&
        wrap(
          "passport_number",
          t("number.help"),
          <>
            {numberUnreadable && (
              <p id="passport_number-unreadable" className="text-sm text-destructive">
                {t("number.unreadable")}
              </p>
            )}
            <input
              {...props("passport_number", t("number.help"))}
              aria-describedby={cn(
                numberUnreadable && "passport_number-unreadable",
                describedBy("passport_number", { help: true, error: problems.passport_number }),
              )}
              value={values.passport_number}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="characters"
              spellCheck={false}
              className={inputClass}
              onChange={(event) => set({ passport_number: event.target.value })}
            />
          </>,
        )}
      {photos && (
        <WaitingPhotos
          slug={slug}
          field={photos}
          photos={waiting}
          disabled={pending}
          onChange={setWaiting}
          onBusy={setReadying}
        />
      )}
      {checkFailed && (
        <FocusedAlert
          answer={checkFailed}
          className="rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
        >
          {t("duplicates.tryAgain")}
        </FocusedAlert>
      )}
      {refusal && (
        <CustomerRefusalMessage
          refusal={refusal}
          slug={slug}
          onReload={() => {
            setRefusal(null);
            setReloaded(true);
            start(() => router.refresh());
          }}
        />
      )}
      {reloaded && !refusal && !pending && (
        <p role="status" className="rounded-lg border bg-card px-3 py-2.5 text-sm">
          {t("form.reloaded")}
        </p>
      )}
      {sending !== null && (
        <p role="status" className="text-sm">
          {tPhotos("sending", { number: sending, count: waiting.length })}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" className="h-11 px-6" disabled={busy}>
          {t(busy ? "form.saving" : "form.save")}
        </Button>
        {/* Off while a save is on its way: leaving would not stop it. */}
        {pending ? (
          <Button type="button" variant="outline" className="h-11 px-4" disabled>
            {t("form.cancel")}
          </Button>
        ) : (
          <Link
            href={customer ? `/${slug}/customers/${customer.id}` : `/${slug}/customers`}
            className={cn(buttonVariants({ variant: "outline" }), "h-11 px-4")}
          >
            {t("form.cancel")}
          </Link>
        )}
      </div>
    </form>
  );
}
