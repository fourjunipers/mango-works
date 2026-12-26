import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { cache } from "react";
import {
  bikesOf,
  canBeTapped,
  choiceOf,
  firstTimes,
  openDays,
  readPage,
  timeOfWall,
  type PageRead,
  type WallTimes,
} from "@mango/booking/booking-page";
import { shopForKey } from "@mango/booking/page-pay";
import { photoAddress } from "@mango/db/product-photos";
import { bookingPageConfig } from "@/lib/booking-page-config";
import { firstRead } from "@/lib/booking-page-first";
import { isId, isShop } from "@/lib/booking-page-form";
import { pageMoney, pageTime } from "@/lib/booking-page-words";
import { AfterPaying } from "./after-paying";
import { AskLink } from "./ask-link";
import { Before } from "./before";
import { Details } from "./details";
import { Unpaid } from "./unpaid";
import { When } from "./when";

type ShopPage = { shop: { name: string; currency: string }; place: PageRead["place"]; read: PageRead | null };
/**
 * The shop's page, or "not found": no such shop, switched off, or closed here.
 * Back from the payment page the customer has the booking's key: then a page
 * that was switched off meanwhile (`read` is null) still has its shop.
 */
const shopPage = cache(async (shop: string, key: string | null): Promise<ShopPage> => {
  const config = bookingPageConfig();
  if (!config || !isShop(shop)) notFound();
  const read = key ? await readPage(shop, {}, config) : await firstRead(shop, config);
  if (read) return { shop: read.shop, place: read.place, read };
  const known = key ? await shopForKey(shop, key, config) : null;
  return known ? { ...known, read: null } : notFound();
});

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
/** The key in the address, on the way back from the payment page. */
const keyIn = ({ paid, stop }: Awaited<PageProps<"/book/[shop]">["searchParams"]>) =>
  isId(stop) ? stop : isId(paid) ? paid : null;

export async function generateMetadata({ params, searchParams }: PageProps<"/book/[shop]">): Promise<Metadata> {
  const [{ shop }, query] = await Promise.all([params, searchParams]);
  const [t, read] = await Promise.all([getTranslations("Book"), shopPage(shop, keyIn(query))]);
  return {
    title: { absolute: t("title", { shop: read.shop.name }) },
    description: null,
    applicationName: read.shop.name,
    appleWebApp: null,
    manifest: null,
    robots: { index: false, follow: false },
  };
}

/**
 * Screens 1 and 2 of a shop's booking page (online-booking.md, section 2);
 * screen 3 is Details' own once it is booked, or AfterPaying's, back from the
 * payment page. The address holds the time, how many bikes, which one, and on
 * the way back the booking's key: never anything about the customer.
 */
export default async function BookPage({ params, searchParams }: PageProps<"/book/[shop]">) {
  const [{ shop }, query, t, locale] = await Promise.all([params, searchParams, getTranslations("Book"), getLocale()]);
  const payKey = keyIn(query);
  const { shop: named, place, read } = await shopPage(shop, payKey);
  const heading = <h1 className="text-xl font-semibold">{named.name}</h1>;

  // Back from the payment page, whatever can be booked by now.
  if (payKey) {
    const rest = new URLSearchParams(
      (["from", "to", "n", "bike"] as const).flatMap((name) => (one(query[name]) ? [[name, one(query[name])]] : [])),
    );
    return (
      <div className="space-y-6">
        {heading}
        <AfterPaying
          shop={shop}
          payKey={payKey}
          came={isId(query.stop) ? "stop" : "paid"}
          back={read && `/book/${shop}${rest.size > 0 ? `?${rest}` : ""}`}
          currency={named.currency}
          place={place}
        />
      </div>
    );
  }
  if (!read) notFound();

  const now = new Date();
  const days = openDays(read, now);
  const asked: WallTimes = { from: one(query.from), to: one(query.to) };
  const times = canBeTapped(days, asked) ? asked : firstTimes(days);
  const bikes = Math.min(one(query.n) === "2" ? 2 : 1, read.limits.bikes);
  const money = (minor: string) => pageMoney(minor, read.shop.currency, locale);
  const ask = <AskLink place={read.place} label={t("ask")} />;

  if (!read.inputs || !times)
    return (
      <div className="space-y-4">
        {heading}
        <p>{t("nothing")}</p>
        {ask}
      </div>
    );

  const time = timeOfWall(times, read.inputs.location.timezone);
  const priced = (await readPage(shop, { time }, bookingPageConfig()!)) ?? notFound();
  const at = (more: Partial<WallTimes & { bike: string }>) =>
    `/book/${shop}?${new URLSearchParams({ ...times, n: String(bikes), ...more })}`;
  const wanted = one(query.bike);
  const choice = wanted ? choiceOf(priced, time, { bike: wanted, bikes }, now) : null;

  if (choice)
    return (
      <div className="space-y-6">
        {heading}
        <Details
          key={`${times.from} ${times.to} ${bikes} ${wanted}`}
          shop={shop}
          choice={choice}
          photo={choice.photo && photoAddress(shop, choice.photo, "large")}
          bikes={bikes}
          times={times}
          back={at({})}
          currency={read.shop.currency}
          cancelText={read.shop.cancel_text}
          place={read.place}
        />
      </div>
    );

  const listed = bikesOf(priced, time, bikes, now);
  // A bike without a photo has nothing in its place.
  const picture = (photo: string | null) =>
    photo && (
      // eslint-disable-next-line @next/next/no-img-element -- made small already; nothing for the optimiser to do
      <img
        src={photoAddress(shop, photo, "small")}
        alt=""
        width={96}
        height={72}
        loading="lazy"
        decoding="async"
        className="h-18 w-24 shrink-0 rounded-md object-cover"
      />
    );
  return (
    <div className="space-y-6">
      {heading}
      <Unpaid />
      <Before shop={shop} currency={read.shop.currency} place={read.place} />
      {wanted && (
        <p role="alert" className="rounded-md border border-highlight-border bg-highlight p-3 text-highlight-foreground">
          {t("gone")}
        </p>
      )}
      <When
        key={`${times.from} ${times.to} ${bikes}`}
        shop={shop}
        days={days}
        times={times}
        bikes={bikes}
        most={read.limits}
      />
      <p className="text-sm text-muted-foreground">{t("longer", { days: read.limits.days })} {ask}</p>
      {listed?.shorter && (
        <Link
          href={at({ to: listed.shorter.to })}
          replace
          scroll={false}
          className="block rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground underline underline-offset-4"
        >
          {t("shorter", {
            time: listed.shorter.to.slice(11),
            days: listed.shorter.days,
            now: listed.days,
          })}
        </Link>
      )}
      {!listed || listed.bikes.length === 0 ? (
        <p>{t("noBikes")}</p>
      ) : (
        <ul className="divide-y rounded-lg border" aria-label={t("bikes")}>
          {listed.bikes.map((bike) => (
            <li key={bike.id}>
              {bike.total !== null ? (
                <Link href={at({ bike: bike.id })} className="flex min-h-16 items-center gap-3 p-4 hover:bg-muted">
                  {picture(bike.photo)}
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium break-words">{bike.name}</span>
                    <span className="block text-sm text-muted-foreground">
                      {t("for", { bikes, days: listed.days })}
                    </span>
                  </span>
                  <span className="font-semibold">{money(bike.total)}</span>
                  <span aria-hidden>›</span>
                </Link>
              ) : (
                <div className="flex min-h-16 items-center gap-3 p-4">
                  {picture(bike.photo)}
                  <span className="min-w-0 flex-1 text-muted-foreground">
                    <span className="block break-words">{bike.name}</span>
                    <span className="block text-sm">
                      {bike.minDays ? t("fromDays", { days: bike.minDays }) : t("notFree")}
                    </span>
                  </span>
                  {ask}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="sr-only">
        {pageTime(times.from, locale)} – {pageTime(times.to, locale)}
      </p>
    </div>
  );
}
