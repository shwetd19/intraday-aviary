import { cookies } from "next/headers";
import Shell from "../ui/Shell";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const loggedIn = !!(await cookies()).get("kite_at");
  if (!loggedIn) return (
    <div className="login"><div className="card">
      <h1>Trading bots</h1>
      <p className="muted">Log in with your Zerodha account to see and control the bots.</p>
      <a className="btn primary block" href="/api/login">Log in with Zerodha</a>
    </div></div>
  );
  return <Shell>{children}</Shell>;
}
