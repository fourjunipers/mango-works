import { PaymentsSetupError } from "./errors";
import type { FactsAnswer, Provider } from "./provider";
import { standingOf } from "./standing";
import {
  REFUSALS,
  type Answer,
  type OpenPage,
  type PaymentAccount,
  type Payments,
  type Refusal,
  type RefusalCode,
} from "./types";

/** Shorter than the time a page's own request may take. */
const ANSWER_WITHIN_MS = 8000;

const refused = (code: RefusalCode): Refusal => ({ ok: false, code });

/** Letters, digits and - _ : . only: no name or address fits in an id. */
const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_:.-]{1,200}$/.test(value);

const isAmount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;

/** With its zone: without one, the server would read it in its own. */
const isTime = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(value) &&
  !Number.isNaN(Date.parse(value));

const isText = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= most;

/** https, or this computer. */
function isAddress(value: unknown): value is string {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const { protocol, hostname } = new URL(value);
  return (
    protocol === "https:" ||
    (protocol === "http:" && ["localhost", "127.0.0.1"].includes(hostname))
  );
}

const isPage = (page: OpenPage): boolean =>
  isId(page.key) &&
  isId(page.reference) &&
  (page.kind === "payment" || page.kind === "hold") &&
  isAmount(page.amount) &&
  /^[A-Z]{3}$/.test(page.currency) &&
  Array.isArray(page.methods) &&
  page.methods.length > 0 &&
  page.methods.every((m) => m === "card" || m === "promptpay") &&
  isTime(page.closesAt) &&
  isText(page.title, 120) &&
  isAddress(page.returnTo) &&
  isAddress(page.backTo) &&
  isText(page.locale, 35);

/** The account, copied so that nobody can change it later. */
export function namedAccount(
  account: PaymentAccount,
): Readonly<PaymentAccount> {
  const given = account as Partial<
    Record<keyof PaymentAccount, unknown>
  > | null;
  if (
    (given?.provider !== "pretend" && given?.provider !== "stripe") ||
    !isId(given.account)
  )
    throw new PaymentsSetupError("account_missing");
  return Object.freeze({ provider: given.provider, account: given.account });
}

/**
 * The eight calls for one account, around a provider's own code. What holds
 * for every provider is here, so that no provider can forget it: input is
 * checked and copied field by field, what the account can't do is refused,
 * no call waits for ever, and nothing the provider throws or adds to a
 * refusal gets out.
 */
export function clientFor(
  account: PaymentAccount,
  provider: Provider,
  { answerWithinMs = ANSWER_WITHIN_MS }: { answerWithinMs?: number } = {},
): Payments {
  const { abilities } = provider;

  async function ask<T extends { ok: true }>(
    call: () => Promise<T | Refusal>,
  ): Promise<T | Refusal> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        call(),
        new Promise<Refusal>((resolve) => {
          timer = setTimeout(
            () => resolve(refused("no_answer")),
            answerWithinMs,
          );
        }),
      ]);
      if (answer.ok) return answer;
      return refused(
        REFUSALS.includes(answer.code) ? answer.code : "no_answer",
      );
    } catch (error) {
      if (error instanceof PaymentsSetupError) throw error;
      return refused("no_answer");
    } finally {
      clearTimeout(timer);
    }
  }

  /** Facts with a hole: the provider answered, and it can't be read. */
  const askStanding = (call: () => Promise<FactsAnswer>): Promise<Answer> =>
    ask(async () => {
      const answer = await call();
      if (!answer.ok) return answer;
      try {
        return { ok: true as const, standing: standingOf(answer.facts) };
      } catch {
        return refused("not_understood");
      }
    });

  return Object.freeze<Payments>({
    account: namedAccount(account),
    abilities: Object.freeze({ ...abilities }),

    async openPage(page) {
      if (!isPage(page)) return refused("invalid_request");
      if (
        page.methods.some((method) => !abilities[method]) ||
        (page.kind === "hold" && !abilities.hold)
      )
        return refused("not_supported");
      const { key, reference, kind, amount, currency, methods } = page;
      const { closesAt, title, returnTo, backTo, locale } = page;
      return askStanding(() =>
        provider.openPage({
          key,
          reference,
          kind,
          amount,
          currency,
          methods: [...methods],
          closesAt,
          title,
          returnTo,
          backTo,
          locale,
        }),
      );
    },

    async closePage(ref) {
      if (!isId(ref)) return refused("invalid_request");
      return askStanding(() => provider.closePage(ref));
    },

    async standing(ref) {
      if (!isId(ref)) return refused("invalid_request");
      return askStanding(() => provider.standing(ref));
    },

    async takeFromHold({ key, ref, amount }) {
      if (!isId(key) || !isId(ref) || !isAmount(amount))
        return refused("invalid_request");
      if (!abilities.hold) return refused("not_supported");
      return askStanding(() => provider.takeFromHold({ key, ref, amount }));
    },

    async letGoHold({ key, ref }) {
      if (!isId(key) || !isId(ref)) return refused("invalid_request");
      if (!abilities.hold) return refused("not_supported");
      return askStanding(() => provider.letGoHold({ key, ref }));
    },

    async refund({ key, reference, payment, amount }) {
      if (!isId(key) || !isId(reference) || !isId(payment) || !isAmount(amount))
        return refused("invalid_request");
      if (!abilities.refund) return refused("not_supported");
      return askStanding(() =>
        provider.refund({ key, reference, payment, amount }),
      );
    },

    async readMessage(body, headers) {
      return ask(async () => {
        const answer = await provider.readMessage(body, headers);
        return answer.ok ? { ok: true as const, about: answer.about } : answer;
      });
    },

    async changedSince(since) {
      if (!isTime(since)) return refused("invalid_request");
      return ask(async () => {
        const answer = await provider.changedSince(since);
        if (!answer.ok) return answer;
        const { refs, until } = answer;
        return { ok: true as const, refs: [...refs], until };
      });
    },
  });
}
