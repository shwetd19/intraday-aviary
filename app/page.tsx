import { cookies } from "next/headers";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  if ((await cookies()).get("kite_at") && !error) redirect("/activity");
  return (
    <div className="login"><div className="card">
      <h1>Trading bots</h1>
      <p className="muted">Log in with your Zerodha account to see and control the bots.</p>
      {error && <div className="banner bad">Login problem: {error}</div>}
      <a className="btn primary block" href="/api/login">Log in with Zerodha</a>
    </div></div>
  );
}
