import { isOwner } from "../../../../lib/auth";
import { NextResponse } from "next/server";
import { istParts } from "../../../../lib/ist";
import { readStatus } from "../../../../lib/trader";
import { dataDir, loadToken } from "../../../../lib/tokenStore";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await isOwner())) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  const date = istParts(new Date()).date;
  return NextResponse.json({
    ...readStatus(dataDir(), date),
    date,
    engineEnabled: process.env.AUTO_TRADER === "true",
    tokenSaved: !!loadToken(),
    serverTime: new Date().toISOString(),
  });
}
