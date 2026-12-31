import { isOwner } from "../../../../lib/auth";
import { NextResponse } from "next/server";
import { report } from "../../../../lib/signalReport";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await isOwner())) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  return NextResponse.json(report());
}
