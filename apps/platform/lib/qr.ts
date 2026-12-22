import "server-only";
import { headers } from "next/headers";
import QRCode from "qrcode";
import { siteAddress } from "@mango/db/site-address";

/**
 * QR stickers (SPEC › Fleet). A sticker encodes a link to /q/<token>: the
 * token is random and says nothing about the bike, and the link only opens the
 * bike for someone signed in to its shop.
 */

/** This computer's own address, with or without a port. */
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;

/**
 * The address a sticker is printed with: the site's own, from MW_SITE_URL
 * (the setting sign-in uses too). A printed address can't be changed later,
 * so it is never taken from the request, and the forwarded headers are never
 * read. With the setting unset, a server on this computer (local work, the
 * browser tests) uses its own address. Null when there is none to print:
 * unset anywhere else, or not an origin. The screens then show no sticker.
 */
export async function siteOrigin(): Promise<string | null> {
  if (process.env.MW_SITE_URL?.trim()) {
    try {
      return siteAddress();
    } catch {
      return null;
    }
  }
  const host = (await headers()).get("host") ?? "";
  return LOOPBACK.test(host) ? `http://${host}` : null;
}

export function stickerUrl(origin: string, token: string): string {
  return `${origin}/q/${token}`;
}

/** The QR as inline SVG markup: sharp at any print size, no image request. */
export async function qrSvg(text: string): Promise<string> {
  return QRCode.toString(text, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: 1,
    color: { dark: "#000000", light: "#ffffff" },
  });
}
