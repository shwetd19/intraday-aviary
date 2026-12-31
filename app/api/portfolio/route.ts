import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import * as kite from "../../../lib/kite";

export const dynamic = "force-dynamic";

export async function GET() {
  const token = (await cookies()).get("kite_at")?.value;
  if (!token) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  try {
    const [orders, holdings, gtts, positions] = await Promise.all([kite.orders(token), kite.holdings(token), kite.gtts(token), kite.positions(token)]);
    return NextResponse.json({
      orders: orders.slice().reverse(),
      holdings,
      positions: positions.filter((x) => x.quantity > 0),
      gtts: gtts.filter((g) => g.status === "active"),
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
