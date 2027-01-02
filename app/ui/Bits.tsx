"use client";
import Link from "next/link";
import type { PosRow, TradeRow } from "../../lib/botData";
import { hm, inr, num, pct, tone } from "./format";

export const ModePill = ({ mode }: { mode: string }) => <span className={`pill ${mode}`}>{mode === "live" ? "● real ₹" : mode}</span>;

export function Kpi({ l, v, s, t }: { l: string; v: React.ReactNode; s?: React.ReactNode; t?: string }) {
  return <div className="kpi"><div className="l">{l}</div><div className={`v num ${t ?? ""}`}>{v}</div>{s ? <div className="s">{s}</div> : null}</div>;
}

export const Skeleton = ({ h = 120 }: { h?: number }) => <div className="skel" style={{ height: h }} />;

/** An open position: live profit, and where the price sits between the stop and the best price since entry. */
export function PositionCard({ p, bot }: { p: PosRow & { bot?: string; botTitle?: string }; bot?: boolean }) {
  const L = p.side === "long";
  const span = Math.abs((p.best ?? p.last) - p.stop) || 1;
  const frac = Math.min(1, Math.max(0, Math.abs(p.last - p.stop) / span));
  const body = (
    <div className="item">
      <div className="h">
        <div><span className="sym">{p.symbol}</span> <span className={`tag ${L ? "l" : "s"}`}>{L ? "buy" : "short"}</span> {p.live && <span className="tag real">real</span>} {p.state !== "open" && <span className="tag">{p.state === "entering" ? "order sent" : "closing"}</span>}</div>
        <div className={`num ${tone(p.openPnl)}`} style={{ fontWeight: 700, fontSize: 17 }}>{inr(p.openPnl, { sign: true })}</div>
      </div>
      <div className="meta num"><span>{p.qty} × ₹{num(p.entry)} → ₹{num(p.last)}</span><span className={tone(p.pct)}>{pct(p.pct)}</span>{p.stop ? <span>stop ₹{num(p.stop)}</span> : null}{p.since ? <span>since {hm(p.since)}</span> : null}{bot && p.botTitle ? <span>· {p.botTitle}</span> : null}</div>
      {p.stop > 0 && p.state === "open" && <div className="meter" title="distance to the stop"><i style={{ left: 0, width: `${Math.round(frac * 100)}%`, background: p.openPnl >= 0 ? "var(--pos)" : "var(--warn)" }} /></div>}
    </div>
  );
  return bot && (p as { bot?: string }).bot ? <Link href={`/bots/${(p as { bot?: string }).bot}`} style={{ color: "inherit" }}>{body}</Link> : body;
}

export function TradeCard({ t, open, onToggle, botTitle, bot }: { t: TradeRow; open?: boolean; onToggle?: () => void; botTitle?: string; bot?: string }) {
  const L = t.side === "long";
  const card = (
    <div className={`item${onToggle ? " open" : ""}`} onClick={onToggle} onKeyDown={onToggle ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (!e.repeat) onToggle(); } } : undefined} role={onToggle ? "button" : undefined} tabIndex={onToggle ? 0 : undefined} aria-expanded={onToggle ? !!open : undefined}>
      <div className="h">
        <div><span className="sym">{t.symbol}</span> <span className={`tag ${L ? "l" : "s"}`}>{L ? "buy" : "short"}</span> {t.live && <span className="tag real">real</span>}</div>
        <div className={`num ${tone(t.pnl)}`} style={{ fontWeight: 700, fontSize: 17 }}>{inr(t.pnl, { sign: true })}</div>
      </div>
      <div className="meta num"><span>{hm(t.entryT)}→{hm(t.exitT)} · {t.held} min</span><span>{t.qty} × ₹{num(t.entry)} → ₹{num(t.exit)}</span><span className={tone(t.pct)}>{pct(t.pct)}</span>{botTitle ? <span>· {botTitle}</span> : null}</div>
      {open && (
        <>
          <div className="why"><b>Why it bought</b>{t.whyBuy ?? "—"}</div>
          <div className="why" style={{ borderTop: 0, paddingTop: 0 }}><b>Why it sold</b>{t.reason}</div>
          <div className="meta num" style={{ marginTop: 6 }}>charges {inr(t.fees)}</div>
        </>
      )}
    </div>
  );
  return bot ? <Link href={`/bots/${bot}`} style={{ color: "inherit" }}>{card}</Link> : card;
}
