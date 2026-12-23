import Link from "next/link";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";

/** One drawer per location: which one this page is about. */
export function PlacePicker({
  href,
  places,
  current,
}: {
  href: string;
  places: { id: string; name: string }[];
  current: string;
}) {
  const t = useTranslations("Cash");
  if (places.length < 2) return null;
  return (
    <nav aria-label={t("place")} className="mb-4 flex flex-wrap gap-2">
      {places.map((p) => (
        <Link
          key={p.id}
          href={`${href}?place=${p.id}`}
          aria-current={p.id === current ? "page" : undefined}
          className={cn(
            "inline-flex min-h-11 items-center rounded-md border bg-card px-3 text-sm",
            p.id === current && "border-primary bg-highlight font-medium",
          )}
        >
          {p.name}
        </Link>
      ))}
    </nav>
  );
}
