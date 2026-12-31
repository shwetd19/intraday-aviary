import { NextRequest, NextResponse } from "next/server";
import { publicOrigin } from "../../../lib/origin";

export function POST(req: NextRequest) {
  const res = NextResponse.redirect(`${publicOrigin(req)}/`, 303);
  res.cookies.delete("kite_at");
  return res;
}
