import "server-only";
import { createAdminClient } from "@mango/db/admin";
import { agreementMailPdf } from "@/lib/agreement/pdf";
import { paperPdf } from "@/lib/papers-pdf";
import type { AttachmentMaker } from "./sender";

/**
 * The PDF of a paper or an agreement for its email, drawn by the server at
 * the send. Kept nowhere. A paper by email always says COPY / สำเนา, as
 * "Show" does: whether an original may go by email is an open question for
 * the accountant (Korn 23).
 */
export function databaseAttachments(): AttachmentMaker {
  return async ({ kind, tenant_id, payload }) => {
    // Made only when there is a file to draw: the other mails need none.
    const db = createAdminClient().schema("platform");
    const answer =
      kind === "paper"
        ? await paperPdf(db as unknown as Parameters<typeof paperPdf>[0], tenant_id, String(payload.document_id))
        : await agreementMailPdf(db, tenant_id, String(payload.agreement_id));
    if (answer.kind !== "ready") throw new Error(`the file: ${answer.kind}`);
    return { name: `${answer.name}.pdf`, pdf: answer.pdf };
  };
}
