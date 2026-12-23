import { useTranslations } from "next-intl";

/** Words for a person from personIn() (lib/member-name.ts): "" is one with no name. Null, no person, stays null. */
export function usePersonName() {
  const t = useTranslations("Team");
  return (person: string | null) => (person === "" ? t("noName") : person);
}
