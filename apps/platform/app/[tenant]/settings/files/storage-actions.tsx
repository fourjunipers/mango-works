"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

/**
 * The buttons of Settings › File storage. Each sends one POST to our own
 * routes (app/api/storage, app/api/files) and then shows the page again.
 * When something fails the page says so in words; there is no "Try again"
 * button: "just refresh the page".
 */
type Answer = { ok?: boolean; reason?: string } & Record<string, unknown>;

async function post(path: string, body: object): Promise<Answer> {
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const answer = (await response.json().catch(() => null)) as Answer | null;
    return answer && typeof answer === "object" ? answer : { ok: false };
  } catch {
    return { ok: false };
  }
}

const PROBLEMS = ["not_allowed", "sign_in_again", "signed_out", "just_sent", "not_connected"] as const;
function useProblemWords() {
  const t = useTranslations("Files.problem");
  return (reason: string | undefined) => t(PROBLEMS.find((word) => word === reason) ?? "generic");
}

function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="mt-2 text-sm text-destructive">
      {children}
    </p>
  );
}

export function ConnectDrive({ slug, again }: { slug: string; again: boolean }) {
  const t = useTranslations("Files.drive");
  const words = useProblemWords();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div>
      <Button
        type="button"
        className="h-11 px-4"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setProblem(null);
          const answer = await post("/api/storage/google/connect", { shop: slug });
          if (answer.ok === true && typeof answer.url === "string") {
            // Google's own sign-in page; the address came from our server.
            window.location.assign(answer.url);
            return;
          }
          setBusy(false);
          setProblem(words(answer.reason));
        }}
      >
        {busy ? t("connecting") : t(again ? "connectAgain" : "connect")}
      </Button>
      {problem && <Problem>{problem}</Problem>}
    </div>
  );
}

export function DisconnectDrive({ slug }: { slug: string }) {
  const t = useTranslations("Files.disconnect");
  const words = useProblemWords();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div>
      <Button
        type="button"
        variant="destructive"
        className="h-11 px-4"
        disabled={busy}
        onClick={async () => {
          if (!window.confirm(t("question"))) return;
          setBusy(true);
          setProblem(null);
          const answer = await post("/api/storage/google/disconnect", { shop: slug });
          setBusy(false);
          if (answer.ok === true) router.refresh();
          else setProblem(words(answer.reason));
        }}
      >
        {busy ? t("working") : t("button")}
      </Button>
      {problem && <Problem>{problem}</Problem>}
    </div>
  );
}

const CONNECTION = ["ok", "disconnected", "no_answer", "just_checked"] as const;

export function CheckNow({ slug }: { slug: string }) {
  const t = useTranslations("Files.check");
  const words = useProblemWords();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div>
      <Button
        type="button"
        variant="outline"
        className="h-11 px-4"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setDone(null);
          setProblem(null);
          const answer = await post("/api/storage/check", { shop: slug });
          setBusy(false);
          if (answer.ok !== true) return setProblem(words(answer.reason));
          const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
          const connection = CONNECTION.find((word) => word === answer.connection) ?? "no_answer";
          setDone(
            `${t("done", {
              finished: count(answer.finished),
              deleted: count(answer.deleted),
              stillToDelete: count(answer.stillToDelete),
            })} ${t(`connection.${connection}`)}`,
          );
          router.refresh();
        }}
      >
        {busy ? t("working") : t("button")}
      </Button>
      {done && (
        <p role="status" className="mt-2 text-sm">
          {done}
        </p>
      )}
      {problem && <Problem>{problem}</Problem>}
    </div>
  );
}

export function SayGone({ slug, fileId }: { slug: string; fileId: string }) {
  const t = useTranslations("Files.toDelete");
  const words = useProblemWords();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div>
      <Button
        type="button"
        variant="outline"
        className="h-11 px-4 whitespace-normal text-left"
        disabled={busy}
        onClick={async () => {
          if (!window.confirm(t("goneQuestion"))) return;
          setBusy(true);
          setProblem(null);
          const answer = await post(`/api/files/${fileId}/gone`, { shop: slug });
          setBusy(false);
          if (answer.ok === true) router.refresh();
          else setProblem(words(answer.reason));
        }}
      >
        {t("gone")}
      </Button>
      {problem && <Problem>{problem}</Problem>}
    </div>
  );
}

export function NoRecordActions({ slug, fileId, canOpen }: { slug: string; fileId: string; canOpen: boolean }) {
  const t = useTranslations("Files.noRecord");
  const words = useProblemWords();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const act = async (path: string, question: string) => {
    if (!window.confirm(question)) return;
    setBusy(true);
    setProblem(null);
    const answer = await post(path, { shop: slug });
    setBusy(false);
    if (answer.ok === true) router.refresh();
    else setProblem(words(answer.reason));
  };
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {canOpen && (
          // A plain link: Next's own may load a page in advance, and an opening is logged.
          <a
            href={`/api/files/${fileId}?shop=${slug}`}
            target="_blank"
            rel="noopener"
            className="inline-flex h-11 items-center rounded-lg border px-4 text-sm font-medium hover:bg-muted"
          >
            {t("open")}
          </a>
        )}
        <Button
          type="button"
          variant="destructive"
          className="h-11 px-4"
          disabled={busy}
          onClick={() => act(`/api/files/${fileId}/delete`, t("deleteQuestion"))}
        >
          {t("delete")}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-11 px-4"
          disabled={busy}
          onClick={() => act(`/api/files/${fileId}/leave`, t("leaveQuestion"))}
        >
          {t("leave")}
        </Button>
      </div>
      {problem && <Problem>{problem}</Problem>}
    </div>
  );
}
