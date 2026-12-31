import { isOwner } from "../../../../lib/auth";
import { NextRequest, NextResponse } from "next/server";
import { writeControl } from "../../../../lib/trader";
import { istParts } from "../../../../lib/ist";
import { dataDir } from "../../../../lib/tokenStore";

export async function POST(req: NextRequest) {
  if (!(await isOwner())) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  const b = await req.json().catch(() => ({}));
  const patch: Record<string, unknown> = {};
  if (["off", "paper", "live"].includes(b.mode)) patch.mode = b.mode;
  if (typeof b.paused === "boolean") patch.paused = b.paused;
  if (b.flatten === true) patch.flatten = true;
  if ([0.25, 0.5, 1].includes(b.scale)) { patch.scale = b.scale; patch.scaleDay = istParts(new Date()).date; }
  writeControl(dataDir(), patch);
  return NextResponse.json({ ok: true });
}
