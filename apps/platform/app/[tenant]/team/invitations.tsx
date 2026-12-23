"use client";

import { unstable_rethrow, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";
import { LoginForm } from "@/app/login/login-form";
import { FocusedAlert } from "@/components/focused-alert";
import { Field, inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { OAuthProvider } from "@/lib/auth/providers";
import type { Role } from "@/lib/roles";
import {
  linkIsGone,
  type InvitationList,
  type InviteProblem,
  type MadeLink,
  type OpenLink,
  type WithdrawAnswer,
} from "@/lib/team-invitations";
import { makeLink, withdrawLink, type MakeResult } from "./invitation-actions";
import { OPEN_LINKS_ID, useReminder } from "./reminder";

const card = "rounded-lg border bg-card p-4";

type Said =
  /** `typed`: what was typed in the form is still there, worth saying. */
  { problem: InviteProblem; typed?: boolean } | { usedBy: string | null };

/**
 * Invitation links on the Team page: make one, send it, and the ones still
 * open. The link itself is only in this component's memory, from the one
 * answer that brought it: a reload, or leaving the page, and it is gone.
 */
export function Invitations({
  slug,
  shop,
  roleOptions,
  list,
  hasAddress,
  providers,
}: {
  slug: string;
  shop: string;
  /** The roles this viewer may give; the database has the last word. */
  roleOptions: { value: Role; label: string }[];
  /** Null when the links could not be read. */
  list: InvitationList | null;
  /** False where the site's own address isn't set: no link can be written. */
  hasAddress: boolean;
  providers: OAuthProvider[];
}) {
  const t = useTranslations("Team");
  const tRoles = useTranslations("Roles");
  const router = useRouter();
  const { linkMade } = useReminder();
  const [role, setRole] = useState<Role>("staff");
  const [note, setNote] = useState("");
  /** The new link, and the list there was when it came. */
  const [shown, setShown] = useState<{
    made: MadeLink;
    before: InvitationList | null;
  } | null>(null);
  const latest = useRef(list);
  useEffect(() => {
    latest.current = list;
  }, [list]);
  // Used, withdrawn or replaced meanwhile: a dead link is not left to be sent.
  if (shown && linkIsGone(shown.made.id, list, shown.before)) setShown(null);
  /** What the last press was told, and beside which part it is shown. */
  const [said, setSaid] = useState<(Said & { at: "form" | "list" }) | null>(null);
  /** A new object for each link withdrawn. */
  const [withdrawn, setWithdrawn] = useState<object | null>(null);
  const withdrawnMessage = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (withdrawn) withdrawnMessage.current?.focus();
  }, [withdrawn]);
  const createButton = useRef<HTMLButtonElement>(null);
  /** The button a sign-in on the page goes back to. */
  const pressed = useRef<HTMLElement>(null);
  const [busy, startTransition] = useTransition();

  function make(replaces?: OpenLink) {
    const typed = !replaces && note.trim() !== "";
    setWithdrawn(null);
    const data = new FormData();
    data.set("slug", slug);
    data.set("role", replaces?.role ?? role);
    data.set("note", replaces ? (replaces.note ?? "") : note);
    if (replaces) data.set("replaces", replaces.id);
    startTransition(async () => {
      let result: MakeResult;
      try {
        result = await makeLink(data);
      } catch (error) {
        unstable_rethrow(error);
        // No answer came back: the list says whether a link was made.
        result = { problem: "invite.maybeMade" };
        router.refresh();
      }
      startTransition(() => {
        if ("problem" in result) {
          setSaid({ ...result, typed, at: replaces ? "list" : "form" });
          return;
        }
        setSaid(null);
        setShown({ made: result.made, before: latest.current });
        linkMade(result.made.id);
        if (!replaces) setNote("");
      });
    });
  }

  function withdraw(link: OpenLink) {
    const data = new FormData();
    data.set("slug", slug);
    data.set("invitation", link.id);
    setWithdrawn(null);
    startTransition(async () => {
      let answer: WithdrawAnswer;
      try {
        answer = await withdrawLink(data);
      } catch (error) {
        unstable_rethrow(error);
        answer = { problem: "errorGeneric" };
        router.refresh();
      }
      startTransition(() => {
        const done = "ok" in answer;
        setWithdrawn(done ? {} : null);
        setSaid("ok" in answer ? null : { ...answer, at: "list" });
        if (done) setShown((now) => (now?.made.id === link.id ? null : now));
      });
    });
  }

  const told = (at: "form" | "list") => {
    if (said?.at !== at) return null;
    const again = "problem" in said && said.problem === "errorSignInAgain";
    return (
      <div className="space-y-4">
        <FocusedAlert answer={said} className="text-sm text-destructive">
          {"problem" in said
            ? t(said.problem)
            : said.usedBy
              ? t("invite.usedBy", { name: said.usedBy })
              : t("invite.usedByNoName")}
          {"problem" in said &&
            said.problem === "invite.maybeMade" &&
            said.typed &&
            ` ${t("invite.typedKept")}`}
        </FocusedAlert>
        {again && (
          <div className="max-w-sm">
            <LoginForm
              providers={providers}
              next={`/${slug}/team`}
              error={null}
              onSignedIn={() => {
                setSaid(null);
                const back = pressed.current;
                (back?.isConnected ? back : createButton.current)?.focus();
              }}
            />
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="mt-8 space-y-8">
      <section aria-labelledby="invite" className="space-y-3">
        <h2 id="invite" className="scroll-mt-20 text-lg font-semibold">
          {t("invite.title")}
        </h2>
        <div className={`${card} space-y-4`}>
          {hasAddress ? (
            <form
              action={() => {
                pressed.current = createButton.current;
                make();
              }}
              // React empties a form after its action; what was typed stays.
              onReset={(event) => event.preventDefault()}
              className="grid gap-4 md:grid-cols-[12rem_minmax(0,1fr)_auto] md:items-end"
            >
              <Field id="invite-role" label={t("role")}>
                <select
                  id="invite-role"
                  value={role}
                  onChange={(event) => setRole(event.target.value as Role)}
                  className={inputClass}
                >
                  {roleOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field id="invite-note" label={t("invite.note")}>
                <input
                  id="invite-note"
                  type="text"
                  maxLength={80}
                  autoComplete="off"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  className={inputClass}
                />
              </Field>
              <Button
                ref={createButton}
                type="submit"
                className="h-11"
                disabled={busy}
              >
                {t("invite.create")}
              </Button>
            </form>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("invite.noAddress")}
            </p>
          )}
          {told("form")}
          {shown && (
            <Made
              key={shown.made.id}
              made={shown.made}
              shop={shop}
              onClose={() => {
                setShown(null);
                createButton.current?.focus();
              }}
            />
          )}
        </div>
      </section>

      <section aria-labelledby={OPEN_LINKS_ID} className="space-y-3">
        <div>
          <h2 id={OPEN_LINKS_ID} className="scroll-mt-20 text-lg font-semibold">
            {t("invite.waiting")}
          </h2>
          {/* There from the start, so that a screen reader hears it change. */}
          <p
            ref={withdrawnMessage}
            role="status"
            tabIndex={-1}
            className="scroll-mt-20 text-sm text-muted-foreground"
          >
            {withdrawn && t("invite.withdrawn")}
          </p>
        </div>
        {told("list")}
        {!list && (
          <p role="alert" className="text-sm text-destructive">
            {t("invite.listFailed")}
          </p>
        )}
        {list?.open.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("invite.noneOpen")}</p>
        )}
        {list && list.open.length > 0 && (
          <>
            <ul className="divide-y overflow-hidden rounded-lg border bg-card">
              {list.open.map((link) => (
                <li
                  key={link.id}
                  data-invitation={link.id}
                  className="grid gap-3 px-4 py-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-center"
                >
                  <div className="min-w-0">
                    <p className="font-medium break-words">
                      {link.note ?? tRoles(link.role)}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {link.note && `${tRoles(link.role)} · `}
                      {t("invite.until", { day: link.until })}
                    </p>
                  </div>
                  {link.canWithdraw && (
                    <div className="flex flex-wrap gap-2">
                      {hasAddress && (
                        <Button
                          type="button"
                          variant="outline"
                          className="h-10"
                          disabled={busy}
                          onClick={(event) => {
                            pressed.current = event.currentTarget;
                            make(link);
                          }}
                        >
                          {t("invite.again")}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="destructive"
                        className="h-10"
                        disabled={busy}
                        onClick={(event) => {
                          pressed.current = event.currentTarget;
                          withdraw(link);
                        }}
                      >
                        {t("invite.withdraw")}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-sm text-muted-foreground">
              {t("invite.againHelp")}
            </p>
          </>
        )}
        {list && list.used.length > 0 && (
          <ul className="space-y-1 text-sm text-muted-foreground">
            {list.used.map((link) => {
              const name = link.name ?? t("noName");
              return (
                <li key={link.id} className="break-words">
                  {link.note
                    ? t("invite.joinedNote", { name, note: link.note })
                    : t("invite.joined", { name })}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * The new link, this once. "Send in LINE" opens the phone's own share list,
 * where LINE is chosen: LINE's web address for sharing would carry the whole
 * link, its token included, in a query, where a token never stands.
 */
export function Made({
  made,
  shop,
  onClose,
}: {
  made: MadeLink;
  shop: string;
  onClose: () => void;
}) {
  const t = useTranslations("Team");
  const tCommon = useTranslations("Common");
  const [copied, setCopied] = useState<"yes" | "failed">();
  const [shareFailed, setShareFailed] = useState(false);
  const sharing = useRef(false);
  const box = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLDivElement>(null);
  // So the new link is not missed below the fold, or by a screen reader.
  useEffect(() => top.current?.focus(), []);
  const canShare =
    typeof navigator !== "undefined" && typeof navigator.share === "function";

  async function copy() {
    try {
      await navigator.clipboard.writeText(made.link);
      setCopied("yes");
    } catch {
      setCopied("failed");
      box.current?.select();
    }
  }

  async function send() {
    // One share list at a time: a second press waits for the first.
    if (sharing.current) return;
    sharing.current = true;
    try {
      await navigator.share({
        text: t("invite.message", { shop, link: made.link }),
      });
    } catch (error) {
      // Closed without choosing: nothing went wrong. Anything else: how to
      // copy it is said, and nothing is copied unasked.
      if ((error as { name?: string } | null)?.name !== "AbortError")
        setShareFailed(true);
    } finally {
      sharing.current = false;
    }
  }

  return (
    <div className="space-y-3 border-t pt-4">
      <div ref={top} role="status" tabIndex={-1} className="space-y-1 outline-none">
        <p className="text-sm">{t("invite.madeHelp", { day: made.until })}</p>
        <p className="text-sm text-muted-foreground">{t("invite.onlyNow")}</p>
      </div>
      <input
        ref={box}
        readOnly
        // The browser must not keep it with the tab.
        autoComplete="off"
        aria-label={t("invite.link")}
        value={made.link}
        onFocus={(event) => event.target.select()}
        className={inputClass}
      />
      <div className="flex flex-wrap gap-2">
        {canShare && (
          <Button type="button" className="h-11" onClick={send}>
            {t("invite.send")}
          </Button>
        )}
        <Button
          type="button"
          variant={canShare ? "outline" : "default"}
          className="h-11"
          onClick={copy}
        >
          {t(copied === "yes" ? "invite.copied" : "invite.copy")}
        </Button>
        <Button type="button" variant="ghost" className="h-11" onClick={onClose}>
          {tCommon("close")}
        </Button>
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {copied === "failed"
          ? t("invite.copyFailed")
          : t(
              canShare && !shareFailed ? "invite.sendHelp" : "invite.pasteHelp",
            )}
      </p>
    </div>
  );
}
