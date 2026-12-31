import { NextResponse } from "next/server";
import { isOwner } from "../../../lib/auth";
import { overview } from "../../../lib/botData";

export const dynamic = "force-dynamic";

/** The dashboard: one summary per bot plus the totals. */
export async function GET() {
  if (!(await isOwner())) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  return NextResponse.json(overview(), { headers: { "Cache-Control": "no-store" } });
}
