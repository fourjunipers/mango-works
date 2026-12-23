import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { LoginForm } from "@/app/login/login-form";
import { SignOutButton } from "@/components/sign-out-button";
import { signInChoices } from "@/lib/auth/line-browser";
import { isJoinToken, JOIN_PATH, joinCookie, problemWords } from "@/lib/join";
import { checkInvitation } from "@/lib/join-data";
import { getUser } from "@/lib/session";
import { Invitation } from "./invitation";
import { LinkKeeper } from "./link-keeper";
import { Notice } from "./notice";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Join");
  return { title: t("title") };
}

/**
 * An invitation to a shop's team. The link is /join#<token>: the browser
 * keeps the token in a cookie (./link-keeper.tsx) and the server reads it
 * from there. Signed out, the page says how to sign in, asks the database
 * nothing and names no shop. Looking spends nothing; pressing Join does.
 *
 * Every way back lands here: ?error=signin (Google or LINE did not sign them
 * in, for any reason), ?switch=1 (signed out to use another account) and
 * ?error=signout (that could not be confirmed).
 */
export default async function JoinPage({ searchParams }: PageProps<"/join">) {
  const { error, switch: switched } = await searchParams;
  const t = await getTranslations();
  const { providers, googleLeftOut } = signInChoices(
    (await headers()).get("user-agent"),
  );
  // The token has left the address by then, so "open this page in your
  // browser" would lose the invitation: the link in the chat still has it.
  const note = googleLeftOut ? t("Join.insideLine") : undefined;
  const title = <h1 className="text-2xl font-semibold">{t("Join.title")}</h1>;

  const unconfirmed = error === "signout";
  if (unconfirmed) {
    // As on the login page: a session that may still be there offers signing
    // out again and nothing else. It works without the browser's part.
    const stillSignedIn = await getUser().then(
      (user) => !!user,
      () => true,
    );
    if (stillSignedIn)
      return (
        <Frame>
          {title}
          <Notice alert>{t("Login.stillSignedIn")}</Notice>
          <SignOutButton label={t("Nav.signOut")} then="join" />
        </Frame>
      );
  }

  const token = (await cookies()).get(joinCookie)?.value;
  const user = await getUser();
  const signIn = (
    <LoginForm
      providers={providers}
      next={JOIN_PATH}
      error={unconfirmed ? "signout" : null}
      chooseAccount={switched === "1" || unconfirmed}
      note={note}
    />
  );

  async function content() {
    if (!user)
      return (
        <>
          {title}
          <div className="space-y-2">
            <p>{t("Join.signInFirst")}</p>
            {error !== "signin" && (
              <p className="text-sm text-muted-foreground">
                {t("Join.sameWay")}
              </p>
            )}
          </div>
          {error === "signin" && <Notice alert>{t("Join.errorSignin")}</Notice>}
          {signIn}
        </>
      );

    // The browser may be about to hand one over.
    if (!isJoinToken(token))
      return (
        <>
          {title}
          <p className="text-muted-foreground">{t("Common.loading")}</p>
        </>
      );

    const asked = await checkInvitation(token);
    if ("problem" in asked)
      return (
        <>
          {title}
          <Notice alert>{t(problemWords[asked.problem])}</Notice>
          <a
            href={JOIN_PATH}
            className="inline-flex min-h-11 items-center font-medium underline"
          >
            {t("Join.tryAgain")}
          </a>
        </>
      );
    if (asked.answer.state === "not_allowed")
      return (
        <>
          {title}
          <Notice alert>{t(problemWords.signInAgain)}</Notice>
          {signIn}
        </>
      );
    return (
      <Invitation answer={asked.answer} providers={providers} note={note} />
    );
  }

  return (
    <Frame>
      <noscript>
        <p className="rounded-md border border-destructive/40 p-3 text-sm">
          {t("Join.turnOnJavaScript")}
        </p>
      </noscript>
      <LinkKeeper hasLink={isJoinToken(token)}>{await content()}</LinkKeeper>
    </Frame>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-svh w-full max-w-sm flex-col justify-center gap-6 px-4 py-10">
      {/* eslint-disable-next-line @next/next/no-img-element -- static PWA icon */}
      <img src="/icons/icon-192.png" alt="" width={48} height={48} />
      {children}
    </main>
  );
}
