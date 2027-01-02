"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { usePoll } from "./usePoll";
import { inr, tone } from "./format";
import type { Overview } from "../../lib/botData";

type Ctx = { ov: Overview | null; error: string | null; at: number; reload: () => Promise<void>; toast: (msg: string, bad?: boolean) => void };
const C = createContext<Ctx>({ ov: null, error: null, at: 0, reload: async () => {}, toast: () => {} });
export const useApp = () => useContext(C);

/** Header with a chip per bot (live profit on each), shared data for every page, and toasts. */
export default function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const { data: ov, error, unauth, at, reload } = usePoll<Overview>("/api/bots", 4000);
  const [toasts, setToasts] = useState<{ id: number; msg: string; bad: boolean }[]>([]);
  const toast = useCallback((msg: string, bad = false) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, bad }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), bad ? 6000 : 3000);
  }, []);
  const [clock, setClock] = useState("");
  useEffect(() => {
    const f = () => setClock(new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour12: false }));
    f(); const t = setInterval(f, 1000); return () => clearInterval(t);
  }, []);

  if (unauth) return (
    <div className="login"><div className="card">
      <h1>Session ended</h1>
      <p className="muted">Your Zerodha login on this device is no longer valid (it renews every morning).</p>
      <a className="btn primary block" href="/api/login">Log in with Zerodha</a>
    </div></div>
  );

  const feedOk = ov && ov.feedAgeSec !== null && ov.feedAgeSec < 15;
  const live = ov?.totals.liveBots ?? 0;
  return (
    <C.Provider value={{ ov, error, at, reload, toast }}>
      <header className="top">
        <div className="in">
          <div className="row between">
            <div className="brand"><span>📈</span> Trading bots {live > 0 && <span className="pill live">{live} live</span>}</div>
            <div className="row small muted num" title="India time">
              <span className={`dot ${!ov ? "" : ov.tokenSaved ? (ov.marketOpen ? (feedOk ? "on" : "mid") : "on") : "bad"}`} />
              {clock || "--:--:--"}<span className="hide-s"> IST</span> · {ov ? (ov.marketOpen ? "open" : "closed") : "…"}
            </div>
          </div>
          <nav className="chips" aria-label="Bots">
            <Link className="chip" href="/activity" aria-current={path === "/activity" ? "page" : undefined}>Dashboard</Link>
            {(ov?.bots ?? []).map((b) => {
              const net = b.paper.net + b.live.net;
              return (
                <Link key={b.name} className="chip" href={`/bots/${b.name}`} aria-current={path === `/bots/${b.name}` ? "page" : undefined}>
                  {b.setting.mode === "live" && <span className="dot bad" title="live" />}
                  {b.title.split(" (")[0]}
                  <span className={`m num ${tone(net)}`}>{b.paper.trades + b.live.trades ? inr(net, { sign: true, dp: 0 }) : ""}</span>
                </Link>
              );
            })}
          </nav>
        </div>
      </header>
      <main className="wrap">
        {process.env.NEXT_PUBLIC_DEMO === "1" && <div className="banner warn"><b>Demo.</b> Invented stocks and random trades, not real results.</div>}
        {ov && !ov.tokenSaved && (
          <div className="banner bad"><b>Not logged in to Zerodha on the server.</b> No bot can see prices or trade until you log in. <a href="/api/login">Log in now →</a></div>
        )}
        {error && ov && <div className="banner warn">{error}</div>}
        {children}
      </main>
      <div className="toasts" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast${t.bad ? " err" : ""}`}>{t.msg}</div>)}</div>
    </C.Provider>
  );
}
