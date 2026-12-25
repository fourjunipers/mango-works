"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { PageAnswer, PageChoice, PageRead, WallTimes } from "@mango/booking/booking-page";
import { Field, inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import { readDetails, type BookRequest, type DetailErrors, type Typed } from "@/lib/booking-page-form";
import { keyFor, phoneStore, remember, type Booked } from "@/lib/booking-page-memory";
import { pageMoney, pageTime } from "@/lib/booking-page-words";
import { bookAction } from "./actions";
import { AskLink } from "./ask-link";
import { Done, Sums } from "./done";
import { useTyped, useUnanswered } from "./typing";

type Trouble = Exclude<Extract<PageAnswer, { ok: false }>["reason"], "hotel"> | "no_answer";

/** Screen 2: extras, who books, the sum, and one button. Screen 3 once booked. */
export function Details({
  shop,
  choice,
  photo,
  bikes,
  times,
  back,
  currency,
  cancelText,
  place,
}: {
  shop: string;
  choice: PageChoice;
  /** The address of the bike's photo; null: none, and nothing in its place. */
  photo: string | null;
  bikes: number;
  times: WallTimes;
  back: string;
  currency: string;
  cancelText: string | null;
  place: PageRead["place"];
}) {
  const t = useTranslations("Book");
  const locale = useLocale();
  const router = useRouter();
  const [typed, setTyped] = useTyped();
  const [unanswered, setUnanswered] = useUnanswered();
  // This one, not a booking of another bike or time.
  const waiting =
    unanswered?.request.bike === choice.id &&
    unanswered.request.bikes === bikes &&
    unanswered.request.times.from === times.from &&
    unanswered.request.times.to === times.to
      ? unanswered
      : null;
  const [ticked, setTicked] = useState<string[]>(waiting?.request.extras ?? []);
  const [errors, setErrors] = useState<DetailErrors>({});
  const [trouble, setTrouble] = useState<Trouble | undefined>(waiting ? "no_answer" : undefined);
  const [newTotal, setNewTotal] = useState("");
  const [booked, setBooked] = useState<Booked>();
  const [pending, startTransition] = useTransition();
  /** The key while this screen is open, for a browser that keeps nothing. */
  const key = useRef({ choice: "", key: "" });
  const money = (minor: string) => pageMoney(minor, currency, locale);


  const chosen = choice.extras.filter((extra) => ticked.includes(extra.id));
  const sums = choice.sets[choice.extras.reduce((set, extra, n) => (ticked.includes(extra.id) ? set | (1 << n) : set), 0)];
  const locked = pending || waiting !== null;
  const toHotel = chosen.some((extra) => extra.hotel);
  const hotelMissing = errors.hotel !== undefined;

  // The box may come only with the page read anew: then the customer is led to it.
  useEffect(() => {
    if (toHotel && hotelMissing) document.getElementById("hotel")?.focus();
  }, [toHotel, hotelMissing]);

  if (booked) return <Done booked={booked} currency={currency} place={place} />;

  function wrong(found: DetailErrors) {
    setErrors(found);
    const first = (["hotel", "name", "phone", "email"] as const).find((box) => found[box]);
    if (first) document.getElementById(first)?.focus();
  }

  function book(request: BookRequest, asked: Omit<Booked, "code">) {
    setTrouble(undefined);
    startTransition(async () => {
      let answer: PageAnswer;
      try {
        answer = await bookAction(request);
      } catch {
        // The connection, or our server: it may have been booked. Exactly the
        // same goes again, so that it finds itself: nothing can be changed now.
        setUnanswered({ request, done: asked });
        setTrouble("no_answer");
        return;
      }
      setUnanswered(null);
      if (answer.ok) {
        const done = { code: answer.code, ...asked };
        remember(phoneStore(), shop, done, Date.now());
        setBooked(done);
        return;
      }
      if (answer.reason === "hotel") {
        wrong({ hotel: "hotel" });
        // The shop ticked "Ask where to bring it" while this page was open:
        // read anew, it has the box, with the words above.
        router.refresh();
        return;
      }
      setTrouble(answer.reason);
      if (answer.reason === "price") {
        setNewTotal(answer.total);
        router.refresh();
      }
    });
  }

  function send(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    if (waiting) return book(waiting.request, waiting.done);
    // A hotel typed before its extra was unticked stays here.
    const sent: Typed = { ...typed, hotel: toHotel ? typed.hotel : "" };
    const read = readDetails(sent);
    const found: DetailErrors = read.ok ? {} : { ...read.errors };
    if (toHotel && !sent.hotel.trim()) found.hotel = "hotel";
    wrong(found);
    if (Object.keys(found).length > 0) return;
    const extras = chosen.map((extra) => extra.id);
    const what = [choice.id, bikes, times.from, times.to, ...extras].join(" ");
    if (key.current.choice !== what) key.current = { choice: what, key: keyFor(phoneStore(), shop, what, Date.now()) };
    book(
      { shop, key: key.current.key, times, bike: choice.id, bikes, extras, seen: sums.total, details: sent },
      { bike: choice.name, bikes, from: times.from, to: times.to, ...sums },
    );
  }

  const box = (name: keyof Typed, props: React.ComponentProps<"input">) => (
    <Field
      id={name}
      label={t(`boxes.${name}`)}
      help={name === "phone" ? t("boxes.phoneHelp") : undefined}
      error={errors[name] && t(`errors.${errors[name]}`)}
    >
      <input
        id={name}
        name={name}
        value={typed[name]}
        onChange={(event) => setTyped({ ...typed, [name]: event.target.value })}
        aria-invalid={errors[name] ? true : undefined}
        aria-describedby={errors[name] ? `${name}-error` : name === "phone" ? "phone-help" : undefined}
        className={`${inputClass} text-base`}
        required
        {...props}
      />
    </Field>
  );

  return (
    <form onSubmit={send} noValidate className="space-y-6">
      <div>
        {!waiting && (
          <Link href={back} className="inline-flex min-h-11 items-center text-sm font-medium text-primary-text">
            ‹ {t("back")}
          </Link>
        )}
        <h2 className="text-lg font-semibold break-words">
          {bikes > 1 && `${bikes} × `}
          {choice.name}
        </h2>
        {photo && (
          // eslint-disable-next-line @next/next/no-img-element -- made small already; nothing for the optimiser to do
          <img src={photo} alt={choice.name} className="my-3 aspect-[4/3] w-full rounded-lg object-contain" />
        )}
        <p>
          {pageTime(times.from, locale)} – {pageTime(times.to, locale)}
        </p>
        <p className="text-sm text-muted-foreground">{t("shopTime")}</p>
        {choice.included.length > 0 && (
          <p className="mt-2 text-sm">
            {t("included", { list: choice.included.map((e) => `${e.quantity} × ${e.name}`).join(", ") })}
          </p>
        )}
      </div>

      {choice.extras.length > 0 && (
        <fieldset disabled={locked}>
          <legend className="font-medium">{t("extras")}</legend>
          <div className="mt-2 divide-y rounded-lg border">
            {choice.extras.map((extra) => (
              <label key={extra.id} className="flex min-h-12 cursor-pointer items-center gap-3 px-4 py-2">
                <input
                  type="checkbox"
                  className="size-5 shrink-0 accent-primary"
                  checked={ticked.includes(extra.id)}
                  onChange={(event) =>
                    setTicked(event.target.checked ? [...ticked, extra.id] : ticked.filter((id) => id !== extra.id))
                  }
                />
                <span className="min-w-0 flex-1 break-words">
                  {extra.name}
                  {bikes > 1 && (
                    <span className="block text-sm text-muted-foreground">
                      {t(extra.hotel ? "onceForAll" : "eachBike")}
                    </span>
                  )}
                </span>
                <span>{money(extra.adds)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <fieldset disabled={locked} className="min-w-0 space-y-4">
        {toHotel && box("hotel", { autoComplete: "off", maxLength: 500 })}
        {box("name", { autoComplete: "name", maxLength: 200 })}
        {box("phone", { type: "tel", autoComplete: "tel", placeholder: "+49 171 1234567", maxLength: 40 })}
        {box("email", { type: "email", autoComplete: "email", maxLength: 320 })}
      </fieldset>

      <div className="space-y-3">
        <Sums sums={sums} money={money} />
        <p className="text-sm text-muted-foreground">{t("payNothing")}</p>
        {cancelText && <p className="text-sm break-words whitespace-pre-line">{cancelText}</p>}
        <p className="text-sm">{t("papers")}</p>
        <div role="alert">
          {trouble && (
            <div className="rounded-md border border-highlight-border bg-highlight p-3 text-highlight-foreground">
              <p>{t(`trouble.${trouble}`, { total: newTotal ? money(newTotal) : "" })}</p>
              {(trouble === "taken" || trouble === "dates") && (
                <Link href={back} className="inline-flex min-h-11 items-center font-medium underline underline-offset-4">
                  {t("others")}
                </Link>
              )}
              {trouble === "ask" && <AskLink place={place} label={t("ask")} />}
            </div>
          )}
        </div>
        <Button type="submit" className="h-12 w-full text-base" disabled={pending}>
          {pending ? t("booking") : t("book")}
        </Button>
      </div>
    </form>
  );
}
