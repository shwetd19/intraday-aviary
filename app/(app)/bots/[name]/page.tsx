"use client";
import { useParams } from "next/navigation";
import { useMemo, useState } from "react";
import { usePoll } from "../../../ui/usePoll";
import { useApp } from "../../../ui/Shell";
import { Bars, LineChart } from "../../../ui/Chart";
import { BotControls } from "../../../ui/Controls";
import { Kpi, ModePill, PositionCard, Skeleton, TradeCard } from "../../../ui/Bits";
import { dayLabel, hms, inr, tone } from "../../../ui/format";
import type { Detail } from "../../../../lib/botData";

const evColor: Record<string, string> = { entry: "var(--pos)", exit: "var(--info)", risk: "var(--neg)", error: "var(--neg)", warn: "var(--warn)", info: "var(--muted)" };
type Filter = "all" | "wins" | "losses" | "real" | "paper";

export default function BotPage() {
  const { name } = useParams<{ name: string }>();
  const { reload: reloadAll } = useApp();
  const [date, setDate] = useState<string | undefined>(undefined);
  const { data: d, error, reload } = usePoll<Detail>(`/api/bots/${name}${date ? `?date=${date}` : ""}`, 4000);
  const [filter, setFilter] = useState<Filter>("all");
  const [openT, setOpenT] = useState<Set<number>>(new Set());
  const [logType, setLogType] = useState("all");

  const trades = useMemo(() => (d?.trades ?? []).filter((t) => filter === "all" || (filter === "wins" ? t.pnl > 0 : filter === "losses" ? t.pnl <= 0 : filter === "real" ? t.live : !t.live)), [d, filter]);
  if (error && !d) return <div className="banner bad">{error} <a href="/activity">Back to the dashboard</a></div>;
  if (!d) return <div className="grid"><Skeleton h={60} /><Skeleton h={300} /><Skeleton h={200} /></div>;

  const all = Array.from(new Set([...d.dates, d.date, d.todayDate])).sort();
  const idx = all.indexOf(d.date);
  const go = (to?: string) => { setDate(!to || to === d.todayDate ? undefined : to); setOpenT(new Set()); };
  const today = d.today;
  const net = d.paper.net + d.live.net, closed = d.paper.closed + d.live.closed, open = d.paper.open + d.live.open;
  const nTrades = d.paper.trades + d.live.trades, wins = d.paper.wins + d.live.wins;
  const onChanged = () => { void reload(); void reloadAll(); };
  const types = ["all", ...Array.from(new Set(d.events.map((e) => e.type)))];

  return (
    <div>
      <div className="row between wrapx" style={{ marginBottom: 4 }}>
        <div className="grow"><h1>{d.meta.title}</h1></div>
        <ModePill mode={d.setting.mode} />
      </div>
      <p className="muted small" style={{ margin: "4px 0 12px" }}>{d.meta.about}</p>

      <div className="row between" style={{ marginBottom: 10 }}>
        <button className="btn small" disabled={idx <= 0} onClick={() => go(all[idx - 1])} aria-label="Previous day">‹</button>
        <div style={{ textAlign: "center" }}>
          <div style={{ fontWeight: 650 }}>{dayLabel(d.date)}{today && " · today"}</div>
          {!today && <button className="btn small" style={{ marginTop: 4 }} onClick={() => go(undefined)}>Back to today</button>}
        </div>
        <button className="btn small" disabled={idx >= all.length - 1} onClick={() => go(all[idx + 1])} aria-label="Next day">›</button>
      </div>

      {today && (
        <BotControls name={d.meta.name} title={d.meta.title} kind={d.meta.kind} setting={d.setting} leverage={d.meta.leverage} maxPositions={d.meta.maxPositions}
          openPositions={d.positions.length} halted={d.halted} onChanged={onChanged} />
      )}

      <h2>{today ? "Today" : "That day"}</h2>
      <div className="card" style={{ marginBottom: 10 }}>
        <div className="row between wrapx">
          <div><div className="muted small">Net profit after charges</div><div className={`big num ${tone(net)}`}>{inr(net, { sign: true })}</div></div>
          <div className="small muted" style={{ textAlign: "right" }}>
            {d.live.trades + d.live.open !== 0 && <div><span className="tag real">real</span> <b className={`num ${tone(d.live.net)}`}>{inr(d.live.net, { sign: true })}</b></div>}
            {d.paper.trades + d.paper.open !== 0 && <div style={{ marginTop: 4 }}><span className="tag">paper</span> <b className={`num ${tone(d.paper.net)}`}>{inr(d.paper.net, { sign: true })}</b></div>}
          </div>
        </div>
      </div>
      <div className="kpis">
        <Kpi l="Finished trades" v={`${nTrades}`} s={nTrades ? `${wins} won · ${nTrades - wins} lost` : "none yet"} />
        <Kpi l="Win rate" v={d.stats.winRate === null ? "—" : `${d.stats.winRate}%`} s={d.stats.avgWin !== null ? `avg win ${inr(d.stats.avgWin)}${d.stats.avgLoss !== null ? ` · loss ${inr(d.stats.avgLoss)}` : ""}` : undefined} />
        <Kpi l="Closed / still open" v={<>{inr(closed, { sign: true })}</>} s={`open ${inr(open, { sign: true })}`} t={tone(closed)} />
        <Kpi l="Charges paid" v={inr(d.stats.fees)} s={d.stats.avgHeld !== null ? `avg hold ${d.stats.avgHeld} min` : undefined} />
        {d.stats.best && <Kpi l="Best trade" v={inr(d.stats.best.pnl, { sign: true })} s={d.stats.best.symbol} t={tone(d.stats.best.pnl)} />}
        {d.stats.worst && <Kpi l="Worst trade" v={inr(d.stats.worst.pnl, { sign: true })} s={d.stats.worst.symbol} t={tone(d.stats.worst.pnl)} />}
      </div>

      <h2>Profit through the day</h2>
      <div className="card"><LineChart date={d.date} now={today ? Date.now() : undefined} series={[{ id: d.meta.name, label: d.meta.title, color: "#5aa9ff", points: d.curve.map((c) => ({ t: Date.parse(c.t), v: c.v })) }]} /></div>

      {d.positions.length > 0 && (<><h2>Open now <span className="tag">{d.positions.length}</span></h2><div className="list">{d.positions.map((p, i) => <PositionCard key={i} p={p} />)}</div></>)}

      <h2>Trades <span className="sp" /><span className="muted small" style={{ textTransform: "none", letterSpacing: 0 }}>tap one for the reason</span></h2>
      <div className="filters" style={{ marginBottom: 10 }}>
        {(["all", "wins", "losses", "real", "paper"] as Filter[]).map((f) => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f === "all" ? `All (${d.trades.length})` : f[0].toUpperCase() + f.slice(1)}</button>)}
      </div>
      {trades.length ? <div className="list">{trades.map((t, i) => <TradeCard key={`${t.entryT}-${t.symbol}-${i}`} t={t} open={openT.has(i)} onToggle={() => setOpenT((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; })} />)}</div>
        : <div className="empty">{d.trades.length ? "No trades match this filter." : today ? (d.hasData ? "No trade has finished yet today." : "No data for today yet. The bot starts after the Zerodha login (before 09:15).") : "No trades that day."}</div>}

      <h2>Day by day</h2>
      <div className="card">
        <Bars data={d.days.slice(-30).map((x) => ({ key: x.date, label: x.date.slice(8), value: x.net }))} selected={d.date} onPick={(k) => go(k)} />
        <div className="row between small muted" style={{ marginTop: 6 }}>
          <span>{d.total.days} days · {d.total.trades} trades · {d.total.greenDays} green days</span>
          <b className={`num ${tone(d.total.net)}`}>{inr(d.total.net, { sign: true, dp: 0 })} in total</b>
        </div>
      </div>
      {d.days.length > 0 && (
        <div className="card scroll-x" style={{ marginTop: 10, padding: 0 }}>
          <table className="t">
            <thead><tr><th>Day</th><th className="r">Trades</th><th className="r">Won</th><th className="r">Net</th></tr></thead>
            <tbody>{d.days.slice().reverse().map((x) => <tr key={x.date} onClick={() => go(x.date)} style={{ cursor: "pointer", background: x.date === d.date ? "var(--surface2)" : undefined }}><td>{dayLabel(x.date)} {x.live !== 0 && <span className="tag real">real</span>}</td><td className="r num">{x.trades}</td><td className="r num">{x.wins}</td><td className={`r num ${tone(x.net)}`}>{inr(x.net, { sign: true })}</td></tr>)}</tbody>
          </table>
        </div>
      )}

      <h2>The rules</h2>
      <div className="card"><ul className="rules" style={{ marginTop: 0 }}>{d.meta.rules.map((r, i) => <li key={i}>{r}</li>)}</ul>
        <div className="muted tiny" style={{ marginTop: 10 }}>Budget and mode are the only things you can change here. Changing the rules themselves needs a code change, so results stay comparable day to day.</div></div>

      {d.misses.length > 0 && (
        <details className="fold" style={{ marginTop: 6 }}>
          <summary><h2>Big movers it passed on <span className="tag">{d.missCount}</span><span className="sp" />▾</h2></summary>
          <div className="list">{d.misses.map((m, i) => <div className="item" key={i}><div className="h"><b>{m.symbol}</b><span className="muted small">{m.at} · {m.side}</span></div><div className="meta">failed: {m.failed.join(" · ")}</div></div>)}</div>
        </details>
      )}

      <details className="fold" style={{ marginTop: 6 }}>
        <summary><h2>What the bot did <span className="tag">{d.events.length}</span><span className="sp" />▾</h2></summary>
        <div className="filters" style={{ marginBottom: 8 }}>{types.map((t) => <button key={t} aria-pressed={logType === t} onClick={() => setLogType(t)}>{t}</button>)}</div>
        <div className="log">{d.events.filter((e) => logType === "all" || e.type === logType).map((e, i) => (
          <div key={i}><span className="muted num">{hms(e.t)}</span><b className="ty" style={{ color: evColor[e.type] ?? "var(--muted)" }}>{e.type}</b>{e.msg}</div>
        ))}{!d.events.length && <div className="muted">Nothing logged.</div>}</div>
      </details>
    </div>
  );
}
