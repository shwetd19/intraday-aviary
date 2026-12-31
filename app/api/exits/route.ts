import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { placeExitForHolding, placeExits } from "../../../lib/strategy";

export async function POST(req: Request) {
  const token = (await cookies()).get("kite_at")?.value;
  if (!token) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  try {
    const body = await req.json().catch(() => ({}));
    if (typeof body.symbol === "string")
      return NextResponse.json({ results: [await placeExitForHolding(token, body.symbol)] });
    return NextResponse.json(await placeExits(token));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
