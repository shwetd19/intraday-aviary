import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { scan } from "../../../lib/strategy";

export const maxDuration = 60;

export async function POST() {
  const token = (await cookies()).get("kite_at")?.value;
  if (!token) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  try {
    return NextResponse.json(await scan(token));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
