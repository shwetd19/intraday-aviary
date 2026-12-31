import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { loadToken } from "./tokenStore";

/**
 * True only if the browser's kite_at cookie IS the Zerodha token saved on the server (set by the login callback).
 * Checking that a cookie merely exists let anyone switch the bot's mode or square it off with a made-up cookie.
 * Logging in again on another device replaces the saved token, so the older device must log in again.
 */
export async function isOwner(): Promise<boolean> {
  const c = (await cookies()).get("kite_at")?.value;
  const saved = loadToken();
  if (!c || !saved || c.length !== saved.length) return false;
  return timingSafeEqual(Buffer.from(c), Buffer.from(saved));
}
