import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const dir = () => process.env.DATA_DIR ?? path.join(process.cwd(), "data");
const file = () => path.join(dir(), "token.json");

/** Kite access tokens expire ~6:00 AM IST the next day. */
function lastSixAmIst(now = new Date()): number {
  const IST = 5.5 * 3600 * 1000;
  const t = new Date(now.getTime() + IST); // shifted: read UTC fields as IST wall clock
  const six = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), 6, 0, 0);
  const sixShifted = t.getTime() >= six ? six : six - 86400000;
  return sixShifted - IST;
}

export function saveToken(token: string) {
  mkdirSync(dir(), { recursive: true });
  writeFileSync(file(), JSON.stringify({ token, savedAt: Date.now() }), { mode: 0o600 });
}

export function loadToken(): string | null {
  try {
    const { token, savedAt } = JSON.parse(readFileSync(file(), "utf8"));
    return savedAt >= lastSixAmIst() ? token : null;
  } catch {
    return null;
  }
}

export const dataDir = dir;
