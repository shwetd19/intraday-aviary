import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

// Set as the Postback URL in the Kite app: https://<your-domain>/api/kite/postback
// Kite POSTs JSON for every order status change. Checksum = sha256(order_id + order_timestamp + api_secret).
export async function POST(req: NextRequest) {
  const secret = process.env.KITE_API_SECRET;
  if (!secret) return NextResponse.json({ error: "not configured" }, { status: 500 });

  let o: Record<string, string>;
  try {
    o = await req.json();
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }

  const expected = createHash("sha256")
    .update(`${o.order_id ?? ""}${o.order_timestamp ?? ""}${secret}`)
    .digest("hex");
  const got = String(o.checksum ?? "");
  const ok =
    got.length === expected.length &&
    timingSafeEqual(Buffer.from(got), Buffer.from(expected));
  if (!ok) return NextResponse.json({ error: "invalid checksum" }, { status: 403 });

  // TODO: persist to DB once added (needed for exits / P&L tracking).
  console.log("kite postback", o.order_id, o.tradingsymbol, o.transaction_type, o.status, o.filled_quantity, o.average_price);
  return NextResponse.json({ ok: true });
}
