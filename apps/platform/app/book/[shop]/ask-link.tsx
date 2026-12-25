import type { PageRead } from "@mango/booking/booking-page";

/** "Ask on WhatsApp"; without a WhatsApp number the phone; without both nothing. */
export function AskLink({ place, label }: { place: PageRead["place"]; label: string }) {
  const className = "inline-flex min-h-11 items-center text-sm font-medium text-primary-text underline underline-offset-4";
  if (place.whatsapp)
    return (
      <a href={`https://wa.me/${place.whatsapp.replace(/\D/g, "")}`} target="_blank" rel="noreferrer" className={className}>
        {label}
      </a>
    );
  return place.phone ? (
    <a href={`tel:${place.phone}`} className={className}>
      {place.phone}
    </a>
  ) : null;
}
