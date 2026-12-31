import { NextRequest, NextResponse } from "next/server";
import { isOwner } from "../../../../lib/auth";
import { detail, metaOf } from "../../../../lib/botData";
import { writeSetting } from "../../../../lib/momentum/botControl";
import { writeControl } from "../../../../lib/trader";
import { dataDir } from "../../../../lib/tokenStore";

export const dynamic = "force-dynamic";

/** One bot's page: its settings, today's (or another day's) trades, positions, log and history. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ name: string }> }) {
  if (!(await isOwner())) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  const { name } = await ctx.params;
  const date = req.nextUrl.searchParams.get("date") ?? undefined;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "Bad date" }, { status: 400 });
  const d = detail(name, date);
  if (!d) return NextResponse.json({ error: "No such bot" }, { status: 404 });
  return NextResponse.json(d, { headers: { "Cache-Control": "no-store" } });
}

/**
 * Change a bot: { mode: "off"|"paper"|"live", budget, maxLoss, flatten: true, confirmLive: true }.
 * Switching to live needs confirmLive (the page asks you to type LIVE first), a budget of at least ₹500, and only lasts today.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ name: string }> }) {
  if (!(await isOwner())) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  const { name } = await ctx.params;
  const m = metaOf(name);
  if (!m) return NextResponse.json({ error: "No such bot" }, { status: 404 });
  const b = await req.json().catch(() => ({}));
  if (m.kind === "breakout") { // the breakout bot keeps its own control file and rules
    const patch: Record<string, unknown> = {};
    if (["off", "paper", "live"].includes(b.mode)) { if (b.mode === "live" && b.confirmLive !== true) return NextResponse.json({ error: "Live needs confirmation" }, { status: 400 }); patch.mode = b.mode; }
    if (typeof b.paused === "boolean") patch.paused = b.paused;
    if (b.flatten === true) patch.flatten = true;
    writeControl(dataDir(), patch);
    return NextResponse.json({ ok: true });
  }
  if (b.mode === "live" && b.confirmLive !== true) return NextResponse.json({ error: "Live needs confirmation" }, { status: 400 });
  const r = writeSetting(dataDir(), name, { mode: b.mode, budget: b.budget, maxLoss: b.maxLoss, flatten: b.flatten });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  return NextResponse.json({ ok: true, setting: r.setting });
}
