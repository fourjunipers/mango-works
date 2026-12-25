import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { enabledProviders } from "@/lib/auth/providers";
import { safeNextPath } from "@/lib/auth/redirect";
import { getUser } from "@/lib/session";
import { SignOutButton } from "@/components/sign-out-button";
import { LoginForm } from "./login-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Login");
  return { title: t("title") };
}

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const next = safeNextPath(
    typeof params.next === "string" ? params.next : null,
  );
  const error = typeof params.error === "string" ? params.error : null;
  // A refused email-change link (Neon step 4.7, rule 1) lands here from any
  // browser, signed in to another account too, so the message is shown
  // whoever is signed in.
  const unconfirmed = error === "signout";
  // Signing in again while signed in (a new role needs a sign-in of the last
  // 10 minutes): the form, and why a try failed.
  const again = params.again === "1";
  if (!unconfirmed && !again && error !== "email-change" && (await getUser()))
    redirect(next);
  // A sign-out that could not be confirmed stays here too, and says what is
  // true of this device: signed out, or perhaps not (a session is still
  // there, or can't be read). Then the page offers signing out again and
  // nothing else, so nobody goes on to the shop from it.
  const stillSignedIn =
    unconfirmed &&
    (await getUser().then(
      (user) => !!user,
      () => true,
    ));

  const [t, tNav] = await Promise.all([
    getTranslations("Login"),
    getTranslations("Nav"),
  ]);

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-sm flex-col justify-center gap-6 px-4 py-10">
      <div className="space-y-2">
        {/* eslint-disable-next-line @next/next/no-img-element -- static PWA icon */}
        <img src="/icons/icon-192.png" alt="" width={48} height={48} />
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-muted-foreground">{t("intro")}</p>
      </div>
      {stillSignedIn ? (
        <div className="space-y-4">
          <p
            role="alert"
            className="rounded-md border border-destructive/40 p-3 text-sm"
          >
            {t("stillSignedIn")}
          </p>
          <SignOutButton label={tNav("signOut")} />
        </div>
      ) : (
        <LoginForm
          providers={enabledProviders()}
          next={next}
          again={again}
          error={
            error === "signin" ||
            error === "link" ||
            error === "email-change" ||
            error === "signout"
              ? error
              : null
          }
        />
      )}
    </main>
  );
}
