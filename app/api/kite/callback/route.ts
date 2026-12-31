import { NextRequest, NextResponse } from "next/server";
import { exchangeToken } from "../../../../lib/kite";
import { publicOrigin } from "../../../../lib/origin";
import { saveToken } from "../../../../lib/tokenStore";

// Set this as the Redirect URL in the Kite app: https://<your-domain>/api/kite/callback
export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const origin = publicOrigin(req);
  const requestToken = searchParams.get("request_token");
  if (searchParams.get("status") !== "success" || !requestToken) {
    return NextResponse.redirect(`${origin}/?error=login_failed`);
  }
  try {
    const token = await exchangeToken(requestToken);
    try { saveToken(token); } catch (e) { console.error("token save failed", e); }
    const res = NextResponse.redirect(`${origin}/`);
    res.cookies.set("kite_at", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 18, // Kite tokens expire ~6am IST next day
    });
    return res;
  } catch {
    return NextResponse.redirect(`${origin}/?error=token_exchange_failed`);
  }
}
