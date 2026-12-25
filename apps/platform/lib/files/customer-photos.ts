import "server-only";
import { getLocale } from "next-intl/server";
import type { PhotoField } from "@/components/files/waiting-photos";
import type { RecordFileRow } from "@/components/files/record-files";
import { canSeeCustomers } from "@/lib/customers";
import { getMemberNames } from "@/lib/fleet-data";
import type { Role } from "@/lib/roles";
import { formatInstant } from "@/lib/shop-time";
import { filesConfig } from "./config";
import { recordFiles } from "./delete";
import { memberDb } from "./requests";
import { driveStatus } from "./storage-page";

/**
 * What the customer's pages and an order show of a customer's document
 * photos. Null: nothing of it shows (file storage is switched off for the
 * site, or this role has no customers). The database checks the role again.
 */
type Member = { role: Role; tenant: { id: string; timezone: string } };
export type CustomerPhotos = PhotoField & { files: RecordFileRow[] };

export const showsPhotos = (role: Role) => filesConfig() !== null && canSeeCustomers(role);

/** Whether photos can be added, before there is a customer. */
export async function photoField({ role, tenant }: Member): Promise<PhotoField | null> {
  if (!showsPhotos(role)) return null;
  const status = await driveStatus(await memberDb(), tenant.id);
  return {
    // Not known just now: the buttons show, and a send says what is wrong.
    connected: !status.ok || (status.full ? status.state === "connected" : status.connected),
    mayConnect: role === "owner",
  };
}

/** The list of one customer; "failed" when it can't be read. */
export async function customerPhotoList(member: Member, customerId: string): Promise<CustomerPhotos | "failed" | null> {
  if (!showsPhotos(member.role)) return null;
  const { tenant } = member;
  const [field, list, names, locale] = await Promise.all([
    photoField(member),
    recordFiles(await memberDb(), tenant.id, "customer", customerId),
    // The list stands without the names too.
    getMemberNames(tenant.id).catch(() => new Map<string, string>()),
    getLocale(),
  ]);
  if (!field || !list.ok) return "failed";
  return {
    ...field,
    files: list.files.map((file) => ({
      id: file.id,
      fileType: file.fileType,
      state: file.state,
      problem: file.problem,
      added: formatInstant(new Date(file.createdAt), tenant.timezone, locale),
      by: names.get(file.createdBy) ?? null,
    })),
  };
}
