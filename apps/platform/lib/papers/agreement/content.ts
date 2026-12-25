/**
 * What the agreement's PDF is drawn from: what the database keeps of a
 * signed one (platform.agreement_view()), or offers for signing
 * (platform.agreement_offer()), checked before anything is drawn. What the
 * customer signed (`content`) is read strictly: a field this drawing doesn't
 * know is refused, because the paper would leave out something signed.
 *
 * **Left out on purpose:** the names of who gave it and who checked it. They
 * are read from the staff's profiles as they are today, not from what was
 * signed, so a changed name would change the paper.
 */
import { z } from "zod";
import { PaperContentError } from "../errors";

const time = z.string().refine((t) => !Number.isNaN(Date.parse(t)));
const text = z.string();
const amount = z.int();
const zone = z.string().refine((name) => {
  try {
    return Boolean(new Intl.DateTimeFormat("en", { timeZone: name }));
  } catch {
    return false;
  }
});

const rented = {
  rental_id: text,
  name: text,
  starts_at: time,
  ends_at: time,
  place: text,
};
const order = z.strictObject({
  number: z.int(),
  shop: z.strictObject({
    name: text,
    legal_name: text.nullable(),
    address: text.nullable(),
    /** The place's name, where the papers' settings have no address. */
    place: text.nullable(),
  }),
  time_zone: zone,
  bikes: z.array(
    z.strictObject({
      ...rented,
      units: z.array(
        z.union([
          z.strictObject({ plate: text }),
          z.strictObject({ frame_number: text.nullable() }),
        ]),
      ),
    }),
  ),
  others: z.array(z.strictObject({ ...rented, quantity: z.int() })),
  lines: z.array(
    z.strictObject({
      rental_id: text.nullable(),
      /** The database's word, never ours. */
      kind: text,
      name: text.nullable(),
      from: time.nullable(),
      to: time.nullable(),
      quantity: z.int(),
      amount,
      vat_rate_bp: z.number().nullable(),
      vat: amount.nullable(),
      vat_included: z.boolean().nullable(),
      cover: z.boolean(),
    }),
  ),
  vat_on_top: amount,
  total: amount,
  deposit: amount,
  currency: z.string().regex(/^[A-Z]{3}$/),
  decimals: z.int().min(0).max(4),
  cover: z.boolean(),
});

const language = z.enum(["en", "th"]);
/** Of the version named; format 1 is what readTerms() reads. */
const terms = { version: z.int(), format: z.literal(1), hash: text, language };
const texts = z.object({
  terms: text,
  ticks: z.array(text),
  question: z.object({ ask: text, yes: text, no: text }).nullable(),
  notice: text.nullable(),
});
const answer = z.enum(["yes", "no", "not_asked", "on_order"]);

/** The `agreement` of agreement_view(); what isn't drawn is left alone. */
const signedAnswer = z
  .object({
    drawing: z.literal(2),
    way: text,
    language,
    signed_at: time,
    content: z.strictObject({
      order,
      terms: z.strictObject(terms),
      ticks: z.array(text),
      cover: z.strictObject({
        answer,
        question: text.nullable(),
        chosen: text.nullable(),
      }),
    }),
    answer,
    texts,
    details: z.object({
      name: text,
      nationality: text,
      phone: text.nullable(),
      email: text.nullable(),
      address: text.nullable(),
    }),
    strokes: z.array(z.array(z.number()).min(2)).min(1).nullable(),
    erased_at: time.nullable(),
  })
  // The version never changes, so the two say the same, or something is wrong.
  .refine((a) => a.texts.ticks.join("\n") === a.content.ticks.join("\n"), {
    path: ["ticks"],
  })
  .refine(
    ({ texts: { question }, content: { cover } }) =>
      cover.answer === "yes" || cover.answer === "no"
        ? question?.ask === cover.question &&
          question?.[cover.answer] === cover.chosen
        : cover.question === null && cover.chosen === null,
    { path: ["cover"] },
  )
  .refine((a) => (a.strokes === null) === (a.erased_at !== null), {
    path: ["strokes"],
  });

/** An offer. The shop's record of the customer is in it, and is not read. */
const offerAnswer = z
  .object({
    order,
    terms: z.strictObject({
      ...terms,
      texts: z.partialRecord(language, texts),
    }),
  })
  .refine((o) => o.terms.texts[o.terms.language] !== undefined, {
    path: ["terms", "texts"],
  });

export type SignedAnswer = z.infer<typeof signedAnswer>;
export type OfferAnswer = z.infer<typeof offerAnswer>;

export type AgreementPaper = {
  language: "en" | "th";
  order: SignedAnswer["content"]["order"];
  version: number;
  texts: z.infer<typeof texts>;
} & (
  | { signed: SignedAnswer; printedAt: null }
  /** Nobody signed: when it was printed. */
  | { signed: null; printedAt: string }
);

/** Names the fields that are wrong, never what is in them. */
function read<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new PaperContentError(
    result.error.issues.map(
      (issue) => `agreement.${issue.path.join(".")}: ${issue.code}`,
    ),
  );
}

export function readSigned(value: unknown): AgreementPaper {
  const signed = read(signedAnswer, value);
  const { order, terms } = signed.content;
  return {
    language: signed.language,
    order,
    version: terms.version,
    texts: signed.texts,
    signed,
    printedAt: null,
  };
}

export function readOffer(value: unknown, printedAt: string): AgreementPaper {
  const { order, terms } = read(offerAnswer, value);
  const { language: own, version } = terms;
  return {
    language: own,
    order,
    version,
    texts: terms.texts[own]!,
    signed: null,
    printedAt,
  };
}
