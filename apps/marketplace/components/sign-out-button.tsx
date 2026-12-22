import { Button } from "@/components/ui/button";
import type { CustomerLocale } from "@/i18n/config";

/**
 * Plain form POST, so it works without JavaScript. A customer page gives its
 * language, which only its address holds, so the sign-out can answer in it.
 */
export function SignOutButton({
  label = "Sign out",
  locale,
}: {
  label?: string;
  locale?: CustomerLocale;
}) {
  return (
    <form action="/auth/signout" method="post">
      {locale && <input type="hidden" name="locale" value={locale} />}
      <Button type="submit" variant="outline">
        {label}
      </Button>
    </form>
  );
}
