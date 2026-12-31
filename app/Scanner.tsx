"use client";
import { useEffect, useState } from "react";

type Row = { symbol: string; name: string; price: number; changePct: number; action: string; detail: string };
type Out = { config: { dryRun: boolean; maxPrice: number; minChangePct: number; qty: number }; scanned: number; matched: number; results: Row[] } | { error: string };
type ExitRow = { symbol: string; qty: number; avg: number; action: string; detail: string };
type ExitOut = { results: ExitRow[] } | { error: string };
type Portfolio = {
  orders: { order_id: string; tradingsymbol: string; transaction_type: string; status: string; quantity: number; filled_quantity: number; average_price: number; price: number; order_timestamp: string }[];
  holdings: { tradingsymbol: string; quantity: number; t1_quantity: number; average_price: number; last_price: number; pnl: number; day_change_percentage: number }[];
  positions: { tradingsymbol: string; product: string; quantity: number; average_price: number; last_price: number; pnl: number }[];
  gtts: { id: number; condition: { tradingsymbol: string; trigger_values: number[] } }[];
} | { error: string };

export default function Scanner() {
  const [out, setOut] = useState<Out | null>(null);
  const [exits, setExits] = useState<ExitOut | null>(null);
  const [busy, setBusy] = useState("");

  async function setExitFor(symbol: string) {
    setBusy("exits");
    try {
      const r = await fetch("/api/exits", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol }) });
      setExits(await r.json());
    } finally {
      setBusy("");
    }
  }

  async function run(kind: "scan" | "exits") {
    setBusy(kind);
    try {
      const r = await fetch(kind === "scan" ? "/api/scan" : "/api/exits", { method: "POST" });
      (kind === "scan" ? setOut : setExits)(await r.json());
    } finally {
      setBusy("");
    }
  }

  return (
    <div>
      <button onClick={() => run("scan")} disabled={!!busy} style={btn}>{busy === "scan" ? "Scanning…" : "Run scan"}</button>{" "}
      <button onClick={() => run("exits")} disabled={!!busy} style={{ ...btn, background: "#9e6a03" }}>{busy === "exits" ? "Placing…" : "Place exits"}</button>

      {out && "error" in out && <p style={{ color: "#ff7b72" }}>{out.error}</p>}
      {out && "results" in out && (
        <>
          <p style={{ opacity: 0.8 }}>
            {out.config.dryRun ? "DRY RUN (no orders placed)" : "LIVE"} · scanned {out.scanned} · matched {out.matched} · rule: price &lt; ₹{out.config.maxPrice}, up &gt; {out.config.minChangePct}%, qty {out.config.qty}
          </p>
          <Table heads={["Symbol", "Price", "Change %", "Action", "Detail"]}
            rows={out.results.map((r) => [r.symbol, `₹${r.price}`, <span style={{ color: "#3fb950" }}>+{r.changePct}%</span>, r.action, <span style={{ opacity: 0.7 }}>{r.detail}</span>])} />
        </>
      )}

      {exits && "error" in exits && <p style={{ color: "#ff7b72" }}>{exits.error}</p>}
      {exits && "results" in exits && (
        <>
          <h3>Exits</h3>
          {exits.results.length === 0 ? <p style={{ opacity: 0.7 }}>No filled auto-buy orders today.</p> : (
            <Table heads={["Symbol", "Qty", "Avg buy", "Action", "Detail"]} rows={exits.results.map((r) => [r.symbol, r.qty, `₹${r.avg}`, r.action, <span style={{ opacity: 0.7 }}>{r.detail}</span>])} />
          )}
        </>
      )}
      <SignalReport />
      <PortfolioView onExit={setExitFor} />
    </div>
  );
}

function PortfolioView({ onExit }: { onExit: (symbol: string) => void }) {
  const [p, setP] = useState<Portfolio | null>(null);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try { const r = await fetch("/api/portfolio", { cache: "no-store" }); if (live) setP(await r.json()); } catch {}
    };
    load();
    const t = setInterval(load, 10000);
    return () => { live = false; clearInterval(t); };
  }, []);
  if (!p) return null;
  if ("error" in p) return <p style={{ color: "#ff7b72" }}>{p.error}</p>;
  const held = p.holdings.filter((h) => h.quantity + h.t1_quantity > 0);
  const total = held.reduce((a, h) => a + h.pnl, 0);
  return (
    <div style={{ marginTop: 32 }}>
      <h3>Live portfolio <span style={{ opacity: 0.5, fontSize: 13 }}>(refreshes every 10s)</span></h3>
      <p>Holdings P&amp;L: <b style={{ color: total >= 0 ? "#3fb950" : "#ff7b72" }}>₹{total.toFixed(2)}</b></p>
      <Table heads={["Holding", "Qty", "Avg", "LTP", "P&L", "Exit (stop / target)"]}
        rows={held.map((h) => {
          const g = p.gtts.find((x) => x.condition.tradingsymbol === h.tradingsymbol);
          return [h.tradingsymbol, h.quantity + h.t1_quantity, h.average_price, h.last_price,
            <span style={{ color: h.pnl >= 0 ? "#3fb950" : "#ff7b72" }}>₹{h.pnl.toFixed(2)}</span>,
            g ? g.condition.trigger_values.join(" / ") : <button onClick={() => onExit(h.tradingsymbol)} style={{ ...btn, padding: "4px 10px", fontSize: 13, background: "#9e6a03" }}>Set exit</button>];
        })} />
      <h3>Today&apos;s positions <span style={{ opacity: 0.5, fontSize: 13 }}>(bought today, move to holdings tomorrow)</span></h3>
      <Table heads={["Symbol", "Product", "Qty", "Avg", "LTP", "P&L", "Exit (stop / target)"]}
        rows={p.positions.map((x) => {
          const g = p.gtts.find((y) => y.condition.tradingsymbol === x.tradingsymbol);
          return [x.tradingsymbol, x.product, x.quantity, x.average_price, x.last_price,
            <span style={{ color: x.pnl >= 0 ? "#3fb950" : "#ff7b72" }}>₹{x.pnl.toFixed(2)}</span>,
            g ? g.condition.trigger_values.join(" / ") : x.product === "CNC" && x.quantity > 0
              ? <button onClick={() => onExit(x.tradingsymbol)} style={{ ...btn, padding: "4px 10px", fontSize: 13, background: "#9e6a03" }}>Set exit</button>
              : <span style={{ opacity: 0.5 }}>n/a</span>];
        })} />
      <h3>Today&apos;s orders</h3>
      <Table heads={["Time", "Symbol", "Side", "Qty", "Price", "Status"]}
        rows={p.orders.map((o) => [o.order_timestamp?.slice(11, 19), o.tradingsymbol, o.transaction_type, `${o.filled_quantity}/${o.quantity}`, o.average_price || o.price, o.status])} />
    </div>
  );
}

function Table({ heads, rows }: { heads: string[]; rows: React.ReactNode[][] }) {
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ borderCollapse: "collapse", width: "100%" }}>
        <thead><tr>{heads.map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} style={td}>{c}</td>)}</tr>)}</tbody>
      </table>
      {rows.length === 0 && <p style={{ opacity: 0.5 }}>Nothing yet.</p>}
    </div>
  );
}

const btn = { minHeight: 44, margin: "0 8px 8px 0", padding: "10px 18px", background: "#238636", color: "#fff", border: 0, borderRadius: 6, cursor: "pointer", fontSize: 15 } as const;
const th = { textAlign: "left", padding: 8, borderBottom: "1px solid #30363d", whiteSpace: "nowrap" } as const;
const td = { padding: 8, borderBottom: "1px solid #21262d", whiteSpace: "nowrap" } as const;

function SignalReport() {
  const [r, setR] = useState<{ files: number; rows: number; buckets: { signal: string; bucket: string; horizonMin: number; n: number; avgFwdPct: number; upPct: number }[] } | { error: string } | null>(null);
  return (
    <div style={{ marginTop: 24 }}>
      <button onClick={async () => setR(await (await fetch("/api/signals/report")).json())} style={{ ...btn, background: "#30363d" }}>Signal report</button>
      {r && "error" in r && <p style={{ color: "#ff7b72" }}>{r.error}</p>}
      {r && "buckets" in r && (
        <>
          <p style={{ opacity: 0.7 }}>{r.rows} samples from {r.files} day(s). Forward return = price change after the horizon. Costs ≈ 0.2–0.5% per round trip, so averages must beat that.</p>
          <Table heads={["Signal", "Bucket", "After (min)", "Samples", "Avg fwd %", "% up"]}
            rows={r.buckets.map((b) => [b.signal, b.bucket, b.horizonMin, b.n, b.avgFwdPct, b.upPct])} />
        </>
      )}
    </div>
  );
}
