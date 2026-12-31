import { NextResponse } from "next/server";
import { loginUrl } from "../../../lib/kite";

export const GET = () => NextResponse.redirect(loginUrl());
