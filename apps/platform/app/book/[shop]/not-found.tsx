import { getTranslations } from "next-intl/server";

/** No such shop, or its page is off: the same words, and no way into the staff app. */
export default async function BookNotFound() {
  const t = await getTranslations("Book");
  return (
    <div className="py-16 text-center">
      <h1 className="text-2xl font-semibold">{t("notFound.title")}</h1>
      <p className="mt-2 text-muted-foreground">{t("notFound.body")}</p>
    </div>
  );
}
