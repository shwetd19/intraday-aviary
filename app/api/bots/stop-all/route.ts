import { NextResponse } from "next/server";
import { isOwner } from "../../../../lib/auth";
import { metas } from "../../../../lib/botData";
import { stopAll } from "../../../../lib/momentum/botControl";
import { writeControl } from "../../../../lib/trader";
import { dataDir } from "../../../../lib/tokenStore";

export const dynamic = "force-dynamic";

/** The emergency button: every bot goes back to paper and every open position (real or paper) is closed. */
export async function POST() {
  if (!(await isOwner())) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  const all = metas();
  stopAll(dataDir(), all.filter((m) => m.kind === "momentum").map((m) => m.name));
  writeControl(dataDir(), { mode: "paper", flatten: true });
  return NextResponse.json({ ok: true });
}
