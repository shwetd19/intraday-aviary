"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useApp } from "../../ui/Shell";
import { LineChart, Spark, Bars, type Series } from "../../ui/Chart";
import { BOT_COLORS, dayLabel, inr, tone } from "../../ui/format";
import { Kpi, ModePill, PositionCard, Skeleton, TradeCard } from "../../ui/Bits";
import { post } from "../../ui/usePoll";
import { Modal } from "../../ui/Modal";

export default function Dashboard() {
  const { ov, reload, toast } = useApp();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [stopAsk, setStopAsk] = useState(false);
  const [check, setCheck] = useState<{ allOk?: boolean; checks?: { name: string; ok: boolean; detail: string }[]; error?: string } | null>(null);
  const [checking, setChecking] = useState(false);

  const series: Series[] = useMemo(() => (ov?.bots ?? []).map((b, i) => ({ id: b.name, label: b.title.split(" (")[0], color: BOT_COLORS[i % BOT_COLORS.length], points: b.curve })), [ov]);
  const days = useMemo(() => {
    const m = new Map<string, number>();
    for (const b of ov?.bots ?? []) for (const d of b.days) m.set(d.date, (m.get(d.date) ?? 0) + d.net);
    return [...m.entries()].sort().map(([k, v]) => ({ key: k, label: k.slice(8), value: Math.round(v * 100) / 100 }));
  }, [ov]);

  if (!ov) return <div className="grid"><Skeleton h={150} /><Skeleton h={230} /><Skeleton h={160} /></div>;
  const shown = series.filter((s) => !hidden.has(s.id));
  const realActive = ov.totals.liveBots > 0 || ov.totals.liveTrades > 0;
  const anyOpen = ov.totals.open > 0;
  const runCheck = async () => { setChecking(true); try { setCheck(await (await fetch("/api/trader/preflight", { cache: "no-store" })).json()); } catch { setCheck({ error: "Check failed" }); } setChecking(false); };

  return (
    <div>
      <div className="row between wrapx" style={{ marginBottom: 12 }}>
        <div><h1>Today</h1><div className="muted small">{dayLabel(ov.date)} · updates every few seconds</div></div>
        <button className="btn danger small" onClick={() => setStopAsk(true)} disabled={!anyOpen && !realActive}>Stop everything</button>
      </div>

      <div className="hero">
        <div className={`card${realActive ? " live" : ""}`}>
          <div className="row between"><span className="muted small">Real money today</span>{realActive ? <span className="pill live">{ov.totals.liveBots} bot{ov.totals.liveBots === 1 ? "" : "s"} live</span> : <span className="pill off">none on</span>}</div>
          <div className={`big num ${tone(ov.totals.live)}`} style={{ marginTop: 6 }}>{inr(ov.totals.live, { sign: true })}</div>
          <div className="muted small">{ov.totals.liveTrades} real trade{ov.totals.liveTrades === 1 ? "" : "s"}{ov.totals.liveBudget ? <> · budget {inr(ov.totals.liveBudget, { dp: 0 })}</> : null} · after charges</div>
        </div>
        <div className="card">
          <div className="row between"><span className="muted small">Paper (simulated) today</span><span className="pill paper">paper</span></div>
          <div className={`big num ${tone(ov.totals.paper)}`} style={{ marginTop: 6 }}>{inr(ov.totals.paper, { sign: true })}</div>
          <div className="muted small">{ov.totals.paperTrades} simulated trade{ov.totals.paperTrades === 1 ? "" : "s"} across {ov.bots.length} bots · after charges</div>
        </div>
      </div>

      <h2>Profit through the day</h2>
      <div className="card">
        <LineChart date={ov.date} series={shown} now={Date.parse(ov.now)} />
        <div className="legend">{series.map((s) => (
          <button key={s.id} aria-pressed={!hidden.has(s.id)} onClick={() => setHidden((h) => { const n = new Set(h); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); return n; })}>
            <i style={{ background: s.color }} />{s.label}
          </button>))}
        </div>
      </div>

      <h2>The bots</h2>
      <div className="grid gauto">
        {ov.bots.map((b, i) => {
          const net = b.paper.net + b.live.net, trades = b.paper.trades + b.live.trades, wins = b.paper.wins + b.live.wins;
          return (
            <Link key={b.name} href={`/bots/${b.name}`} style={{ color: "inherit" }}>
              <div className={`card${b.setting.mode === "live" ? " live" : ""}`} style={{ height: "100%" }}>
                <div className="row between">
                  <div className="row" style={{ gap: 8, minWidth: 0 }}><i className="dot" style={{ background: BOT_COLORS[i % BOT_COLORS.length] }} /><h3 style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{b.title}</h3></div>
                  <ModePill mode={b.setting.mode} />
                </div>
                <div className="row between" style={{ marginTop: 10, alignItems: "flex-end" }}>
                  <div>
                    <div className={`num ${tone(net)}`} style={{ fontSize: 26, fontWeight: 700 }}>{inr(net, { sign: true })}</div>
                    <div className="muted small num">{trades} trade{trades === 1 ? "" : "s"}{trades ? ` · ${wins} won` : ""}{b.positions ? ` · ${b.positions} open` : ""}</div>
                  </div>
                  <Spark values={b.spark} />
                </div>
                {b.halted && <div className="tiny warn" style={{ marginTop: 6 }}>{b.halted.slice(0, 90)}</div>}
                <div className="row between small muted" style={{ marginTop: 10, borderTop: "1px solid var(--line)", paddingTop: 8 }}>
                  <span>{b.setting.mode === "live" ? <>budget <b className="num">{inr(b.setting.budget, { dp: 0 })}</b></> : b.kind === "momentum" ? <>budget {inr(b.setting.budget, { dp: 0 })}</> : "own rules"}</span>
                  <span className="num">{b.total.days} days: <b className={tone(b.total.net)}>{inr(b.total.net, { sign: true, dp: 0 })}</b></span>
                </div>
              </div>
            </Link>
          );
        })}
      </div>

      <h2>Open right now {anyOpen && <span className="tag">{ov.totals.open}</span>}</h2>
      {ov.open.length ? <div className="list">{ov.open.map((p, i) => <PositionCard key={i} p={p} bot />)}</div> : <div className="empty">No open trades.</div>}

      <h2>Latest finished trades</h2>
      {ov.recent.length ? <div className="list">{ov.recent.slice(0, 15).map((t, i) => <TradeCard key={i} t={t} botTitle={t.botTitle} bot={t.bot} />)}</div> : <div className="empty">No trades finished yet today.</div>}

      <h2>All days, all bots (paper + real)</h2>
      <div className="card"><Bars data={days.slice(-30)} /></div>
      <div className="card scroll-x" style={{ marginTop: 10, padding: 0 }}>
        <table className="t">
          <thead><tr><th>Bot</th><th className="r">Days</th><th className="r">Trades</th><th className="r">Net</th></tr></thead>
          <tbody>{ov.bots.map((b) => <tr key={b.name}><td><Link href={`/bots/${b.name}`}>{b.title}</Link></td><td className="r num">{b.total.days}</td><td className="r num">{b.total.trades}</td><td className={`r num ${tone(b.total.net)}`}>{inr(b.total.net, { sign: true, dp: 0 })}</td></tr>)}</tbody>
        </table>
      </div>

      <h2>System</h2>
      <div className="card">
        <div className="row wrapx" style={{ gap: 18 }}>
          <span className="small"><i className={`dot ${ov.tokenSaved ? "on" : "bad"}`} /> Zerodha login {ov.tokenSaved ? "ok" : "missing"}</span>
          <span className="small"><i className={`dot ${ov.feedAgeSec === null ? (ov.marketOpen ? "bad" : "") : ov.feedAgeSec < 15 ? "on" : "mid"}`} /> Price feed {ov.feedAgeSec === null ? (ov.marketOpen ? "not connected" : "idle") : ov.feedAgeSec < 15 ? "live" : `quiet for ${ov.feedAgeSec}s`}</span>
          <button className="btn small" onClick={runCheck} disabled={checking}>{checking ? "Checking…" : "Run readiness check"}</button>
        </div>
        {check?.error && <div className="banner bad">{check.error}</div>}
        {check?.checks && <div className="list" style={{ marginTop: 10 }}>{check.checks.map((c, i) => <div key={i} className="small"><b className={c.ok ? "pos" : "neg"}>{c.ok ? "✓" : "✗"}</b> <b>{c.name}</b> <span className="muted">{c.detail}</span></div>)}</div>}
        <div className="row small" style={{ marginTop: 12, gap: 14 }}>
          <Link href="/scanner">Old scanner</Link>
          <form action="/api/logout" method="post"><button className="btn small" type="submit">Log out</button></form>
        </div>
      </div>

      {stopAsk && (
        <Modal title="Stop everything?" onClose={() => setStopAsk(false)}>
          <p style={{ marginTop: 0 }}>Every bot goes back to <b>paper</b> and every open trade, real or paper, is closed now. Real orders at Zerodha are sold or bought back; you can switch bots on again afterwards.</p>
          <button className="btn solid-danger block" onClick={async () => { const r = await post("/api/bots/stop-all", {}); setStopAsk(false); r.error ? toast(r.error, true) : toast("Stopping everything…"); reload(); }}>Stop everything now</button>
          <button className="btn block" style={{ marginTop: 8 }} onClick={() => setStopAsk(false)}>Cancel</button>
        </Modal>
      )}
    </div>
  );
}
