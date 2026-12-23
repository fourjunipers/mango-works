"use client";

import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { LoginForm } from "@/app/login/login-form";
import { SignOutButton } from "@/components/sign-out-button";
import { Button, buttonVariants } from "@/components/ui/button";
import type { OAuthProvider } from "@/lib/auth/providers";
import { JOIN_PATH, problemWords, type JoinAnswer } from "@/lib/join";
import { joinShop, type JoinResult } from "./actions";
import { Notice } from "./notice";

const endWords = {
  expired: "expired",
  used: "used",
  no_longer: "noLonger",
} as const;

/** Which invitation, for whom: the server may draw the same one again at any time. */
const same = (a: JoinAnswer, b: JoinAnswer) =>
  a.state === "open" &&
  b.state === "open" &&
  a.invitationId === b.invitationId &&
  a.userId === b.userId;

/**
 * The invitation as the database answered it, for someone signed in: join the
 * shop, or use another account. What pressing Join answers is shown here, and
 * only for the invitation it was pressed on.
 */
export function Invitation({
  answer,
  providers,
  note,
}: {
  answer: JoinAnswer;
  providers: OAuthProvider[];
  /** For the sign-in form, when it is shown again. */
  note?: string;
}) {
  const t = useTranslations();
  const [pressed, setPressed] = useState<{ on: JoinAnswer; result: JoinResult }>();
  const [busy, startTransition] = useTransition();

  // "changed" is about the invitation that has just taken the old one's place.
  const result =
    pressed &&
    (same(pressed.on, answer) ||
      ("problem" in pressed.result && pressed.result.problem === "changed"))
      ? pressed.result
      : undefined;
  const problem = result && "problem" in result ? result.problem : null;
  const now = result && "answer" in result ? result.answer : answer;

  function join(formData: FormData) {
    startTransition(async () => {
      let result: JoinResult;
      try {
        result = await joinShop(formData);
      } catch (error) {
        // Joined: Next.js opens the shop.
        unstable_rethrow(error);
        result = { problem: "generic" };
      }
      startTransition(() => setPressed({ on: answer, result }));
    });
  }

  const title = (text: string) => (
    <h1 className="text-2xl font-semibold break-words">{text}</h1>
  );
  const account = (
    <p className="text-sm break-words text-muted-foreground">
      {now.you
        ? t("Join.signedInAs", { name: now.you })
        : t("Join.signedInNoName")}
    </p>
  );
  const another = <SignOutButton label={t("Join.useAnother")} then="join" />;

  if (problem === "openAgain")
    return (
      <>
        {title(t("Join.title"))}
        <Notice>{t(problemWords.openAgain)}</Notice>
      </>
    );

  if (problem === "signInAgain")
    return (
      <>
        {title(t("Join.title"))}
        <Notice alert>{t(problemWords.signInAgain)}</Notice>
        <LoginForm
          providers={providers}
          next={JOIN_PATH}
          error={null}
          onSignedIn={() => setPressed(undefined)}
          note={note}
        />
      </>
    );

  if (now.state === "open")
    return (
      <>
        <div className="space-y-2">
          {title(
            t("Join.joinShop", {
              shop: now.shop,
              role: t(`Roles.${now.role}`),
            }),
          )}
          {account}
        </div>
        {problem && <Notice alert>{t(problemWords[problem])}</Notice>}
        <div className="space-y-3">
          <form action={join}>
            <input type="hidden" name="invitation" value={now.invitationId} />
            <input type="hidden" name="user" value={now.userId} />
            <Button type="submit" className="h-11 w-full" disabled={busy}>
              {t("Join.join")}
            </Button>
          </form>
          {another}
        </div>
      </>
    );

  if (now.state === "already_member" || now.state === "joined")
    return (
      <>
        <div className="space-y-2">
          {title(now.shop)}
          <p role="status">{t("Join.alreadyMember")}</p>
          {account}
        </div>
        <div className="space-y-3">
          <Link
            href={`/${now.slug}`}
            className={buttonVariants({ className: "h-11 w-full" })}
          >
            {t("Join.open")}
          </Link>
          {another}
        </div>
      </>
    );

  return (
    <>
      {title(t("Join.title"))}
      <Notice alert>
        {now.state === "expired" || now.state === "used" || now.state === "no_longer"
          ? t(`Join.${endWords[now.state]}`)
          : t(problemWords.generic)}
      </Notice>
    </>
  );
}
