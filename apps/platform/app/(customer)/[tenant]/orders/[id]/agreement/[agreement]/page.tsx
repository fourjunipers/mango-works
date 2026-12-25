import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { redirect } from "next/navigation";
import { Ending } from "@/components/agreement/staff-wrapper";
import { readSigned } from "@/lib/agreement/order-data";
import { pageMessages } from "@/lib/agreement/page-messages";
import { agreementPaths } from "@/lib/agreement/signed";
import { words } from "@/lib/agreement/words/v2";
import { requireMembership } from "@/lib/session";

type Props = PageProps<"/[tenant]/orders/[id]/agreement/[agreement]">;

async function signedOne({ params }: Props) {
  const { tenant: slug, id, agreement } = await params;
  const { membership } = await requireMembership(slug);
  const read = await readSigned(membership.tenant.id, id);
  return {
    paths: agreementPaths(slug, id),
    signed: read.ok ? read.agreements.find((one) => one.id === agreement) : undefined,
  };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { signed } = await signedOne(props);
  return { title: words[signed?.language ?? "en"].title };
}

/**
 * "Thank you", at an address of its own: the signed page takes it in the
 * browser's history, so neither Back nor a reload brings the filled page.
 * It says nothing of the customer.
 */
export default async function ThankYouPage(props: Props) {
  const { signed, paths } = await signedOne(props);
  if (!signed) redirect(paths.order);
  return (
    <NextIntlClientProvider
      locale={signed.language}
      messages={{ AgreementPage: await pageMessages(signed.language) } as never}
    >
      <div lang={signed.language} data-testid="agreement-page" className="mx-auto max-w-[720px] px-3 py-6 sm:px-6">
        <Ending end="signed" to={signed.to_check ? paths.check(signed.id) : paths.order} />
      </div>
    </NextIntlClientProvider>
  );
}
