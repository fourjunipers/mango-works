"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, inputClass } from "@/components/form";
import { extraParams, type OAuthProvider } from "@/lib/auth/providers";
import { returnPath } from "@/lib/auth/redirect";
import {
  sendSignInLink,
  signInWithPassword,
  signInWithProvider,
} from "@mango/db/auth/browser";

const providerLabel = {
  line: "line",
  google: "google",
} as const satisfies Record<OAuthProvider, string>;

const errorMessages = {
  signin: "errorSignin",
  link: "errorLink",
  // A refused email-change link (Neon step 4.7, rule 1).
  "email-change": "errorEmailChange",
  // Signed out here, but the provider's side could not be confirmed.
  signout: "errorSignout",
} as const;

type Mode = "password" | "link";
type Status =
  "idle" | "busy" | "sent" | "wrongPassword" | "sendFailed" | "tooManyTries";

export function LoginForm({
  providers,
  next,
  error,
  chooseAccount = false,
  again = false,
  onSignedIn,
}: {
  providers: OAuthProvider[];
  next: string;
  error: keyof typeof errorMessages | null;
  /** After "Use another account" (lib/auth/providers.ts, extraParams). */
  chooseAccount?: boolean;
  /** Signing in again while signed in (/login?again=1): kept through a try that fails. */
  again?: boolean;
  /** Called after a password sign-in, for a page that stays open (/join). */
  onSignedIn?: () => void;
}) {
  const t = useTranslations("Login");
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  // The same as the shared form (components/action-form.tsx), by hand,
  // because signing in happens in the browser and not in a server action:
  // a refusal marks the fields it is about with aria-invalid, ties them to
  // its message with aria-describedby, and puts the focus on the first.
  const refused =
    status === "wrongPassword" ||
    status === "sendFailed" ||
    status === "tooManyTries";
  const emailRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (refused) emailRef.current?.focus();
  }, [refused, status]);
  const errorFor = refused ? "signin-error" : undefined;

  async function signInWith(provider: OAuthProvider) {
    const queryParams = extraParams(provider, chooseAccount);
    await signInWithProvider(provider, {
      redirectTo: location.origin + returnPath("/auth/callback", next, again),
      ...(queryParams && { queryParams }),
    });
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("busy");

    if (mode === "password") {
      const { ok, reason } = await signInWithPassword({ email, password });
      if (!ok)
        return setStatus(reason === "too_many" ? "tooManyTries" : "wrongPassword");
      router.replace(next);
      router.refresh();
      onSignedIn?.();
      return;
    }

    const { ok, reason } = await sendSignInLink({
      email,
      redirectTo: location.origin + returnPath("/auth/confirm", next, again),
    });
    setStatus(
      ok ? "sent" : reason === "too_many" ? "tooManyTries" : "sendFailed",
    );
  }

  function switchMode() {
    setMode(mode === "password" ? "link" : "password");
    setStatus("idle");
  }

  return (
    <div className="space-y-6">
      {error && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 p-3 text-sm"
        >
          {t(errorMessages[error])}
        </p>
      )}

      {providers.length > 0 && (
        <div className="flex flex-col gap-2">
          {providers.map((provider) => (
            <Button
              key={provider}
              type="button"
              variant="outline"
              className="h-11"
              onClick={() => signInWith(provider)}
            >
              {t(providerLabel[provider])}
            </Button>
          ))}
          <p className="pt-2 text-center text-sm text-muted-foreground">
            {t("or")}
          </p>
        </div>
      )}

      {status === "sent" ? (
        <p role="status" className="rounded-md border p-3 text-sm">
          {t("sent")}
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <Field id="email" label={t("email")}>
            <input
              ref={emailRef}
              id="email"
              type="email"
              aria-invalid={refused && status !== "tooManyTries" ? true : undefined}
              aria-describedby={errorFor}
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={inputClass}
            />
          </Field>
          {mode === "password" && (
            <Field id="password" label={t("password")}>
              <input
                id="password"
                type="password"
                aria-invalid={status === "wrongPassword" ? true : undefined}
                aria-describedby={
                  status === "wrongPassword" ? errorFor : undefined
                }
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={inputClass}
              />
            </Field>
          )}
          {refused && (
            <p
              id="signin-error"
              role="alert"
              className="text-sm text-destructive"
            >
              {t(status)}
            </p>
          )}
          <Button
            type="submit"
            className="h-11 w-full"
            disabled={status === "busy"}
          >
            {mode === "password"
              ? t(status === "busy" ? "signingIn" : "signIn")
              : t(status === "busy" ? "sending" : "send")}
          </Button>
          <Button
            type="button"
            variant="link"
            className="w-full"
            onClick={switchMode}
          >
            {t(mode === "password" ? "useLink" : "usePassword")}
          </Button>
        </form>
      )}
    </div>
  );
}
