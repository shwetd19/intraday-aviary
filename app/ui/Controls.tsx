"use client";
import { useEffect, useState } from "react";
import { Modal } from "./Modal";
import { post } from "./usePoll";
import { useApp } from "./Shell";
import { inr } from "./format";

type Setting = { mode: string; budget: number; maxLoss: number; liveExpired: boolean; paused?: boolean };
type Props = { name: string; title: string; kind: "momentum" | "breakout"; setting: Setting; leverage?: number; maxPositions?: number; openPositions: number; halted?: string; onChanged: () => void };

const PRESETS = [1000, 2000, 5000, 10000, 25000];

/** Mode (off / paper / live), today's budget, loss limit, square-off. Live always asks you to type LIVE and only lasts one day. */
export function BotControls(p: Props) {
  const { toast } = useApp();
  const s = p.setting, bo = p.kind === "breakout";
  const [budget, setBudget] = useState(String(s.budget || 0));
  const [maxLoss, setMaxLoss] = useState(String(s.maxLoss || ""));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<null | "live" | "flatten" | "off">(null);
  const [typed, setTyped] = useState("");
  useEffect(() => { if (!dirty) { setBudget(String(s.budget || 0)); setMaxLoss(String(s.maxLoss || "")); } }, [s.budget, s.maxLoss, dirty]);

  const b = Math.max(0, Math.round(Number(budget) || 0));
  const lev = p.leverage ?? 5;
  const power = b * lev;
  const defaultLoss = 100;
  const loss = Math.round(Number(maxLoss) || 0) || defaultLoss;

  async function send(body: object, ok: string) {
    setBusy(true);
    const r = await post(`/api/bots/${p.name}`, body);
    setBusy(false);
    if (r.error) { toast(r.error, true); return false; }
    toast(ok); setDirty(false); p.onChanged(); return true;
  }
  const setMode = (mode: "off" | "paper") => send(bo ? { mode } : { mode, budget: b }, mode === "paper" ? "Paper trading (simulated money)" : "Switched off: no new trades");

  const live = s.mode === "live";
  return (
    <section className={`card${live ? " live" : ""}`} aria-label="Controls">
      <div className="row between wrapx">
        <div>
          <div className="muted tiny" style={{ textTransform: "uppercase", letterSpacing: ".08em", fontWeight: 700 }}>Money</div>
          <div style={{ fontWeight: 650, fontSize: 17, marginTop: 2 }}>
            {s.mode === "live" ? <span className="neg">Real money</span> : s.mode === "paper" ? <span style={{ color: "var(--paper)" }}>Paper (simulated)</span> : <span className="muted">Off</span>}
          </div>
        </div>
        {live && <span className="pill live">live today</span>}
      </div>

      <div className="seg" role="group" aria-label="Mode" style={{ marginTop: 12 }}>
        <button aria-pressed={s.mode === "off"} disabled={busy} onClick={() => (p.openPositions ? setSheet("off") : setMode("off"))}>Off</button>
        <button className="paper" aria-pressed={s.mode === "paper"} disabled={busy} onClick={() => setMode("paper")}>Paper</button>
        <button className="live" aria-pressed={s.mode === "live"} disabled={busy} onClick={() => { setTyped(""); setSheet("live"); }}>Real ₹</button>
      </div>

      {s.liveExpired && <div className="banner warn">Real money was on yesterday. It switches itself off overnight, so this bot is on paper today. Switch it on again if you want real orders today.</div>}
      {p.halted && <div className="banner bad">{p.halted}</div>}
      {s.paused && <div className="banner warn">Paused: no new entries.</div>}

      {!bo ? (
        <>
          <div className="field" style={{ marginTop: 14 }}>
            <label htmlFor={`b-${p.name}`}>Budget for today (₹)</label>
            <input id={`b-${p.name}`} className="input num" inputMode="numeric" pattern="[0-9]*" value={budget} onChange={(e) => { setBudget(e.target.value.replace(/[^0-9]/g, "")); setDirty(true); }} />
            <div className="presets">{PRESETS.map((v) => <button key={v} aria-pressed={b === v} onClick={() => { setBudget(String(v)); setDirty(true); }}>{inr(v, { dp: 0 })}</button>)}</div>
          </div>
          <div className="muted small" style={{ marginTop: 8 }}>
            Trades up to <b className="num" style={{ color: "var(--text)" }}>{inr(power, { dp: 0 })}</b> at once ({lev}x intraday margin){p.maxPositions ? <>, split over up to {p.maxPositions} stocks</> : null}. Profit and loss are added to / taken from this budget as the day goes.
          </div>
          {live ? (
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor={`l-${p.name}`}>If real loss reaches (₹): sell everything, then continue on paper</label>
              <input id={`l-${p.name}`} className="input num" inputMode="numeric" value={maxLoss} placeholder={String(defaultLoss)} onChange={(e) => { setMaxLoss(e.target.value.replace(/[^0-9]/g, "")); setDirty(true); }} />
            </div>
          ) : null}
          {dirty && (
            <div className="row" style={{ marginTop: 12 }}>
              <button className="btn primary grow" disabled={busy} onClick={() => (live ? setSheet("live") : send({ budget: b }, `Budget ₹${b.toLocaleString("en-IN")} saved`))}>{live ? "Update live budget…" : "Save budget"}</button>
              <button className="btn" onClick={() => setDirty(false)}>Undo</button>
            </div>
          )}
        </>
      ) : (
        <div className="muted small" style={{ marginTop: 12 }}>
          This bot has its own risk rules and gets its money from the server&apos;s <code>TRADER_CAPITAL</code> setting{s.budget ? <> (now <b>{inr(s.budget, { dp: 0 })}</b>)</> : null}. Real orders also need <code>TRADER_BREAKOUT_LIVE=true</code> on the server; without it &ldquo;Real ₹&rdquo; still trades on paper.
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn small" disabled={busy} onClick={() => send({ paused: !s.paused }, s.paused ? "Resumed" : "Paused: no new entries")}>{s.paused ? "Resume entries" : "Pause entries"}</button>
          </div>
        </div>
      )}

      <div className="row" style={{ marginTop: 14 }}>
        <button className="btn danger grow" disabled={busy || !p.openPositions} onClick={() => setSheet("flatten")}>Close all open trades{p.openPositions ? ` (${p.openPositions})` : ""}</button>
      </div>

      {sheet === "live" && (
        <Modal title="Trade with real money?" onClose={() => setSheet(null)}>
          <div className="banner bad" style={{ marginTop: 0 }}>
            <b>{p.title}</b> will place <b>real orders</b> in your Zerodha account, automatically, until 15:10 today.
          </div>
          <div className="grid" style={{ gap: 10 }}>
            {bo ? null : (
              <>
                <div className="field"><label htmlFor="mb">Budget (₹)</label><input id="mb" className="input num" inputMode="numeric" value={budget} onChange={(e) => { setBudget(e.target.value.replace(/[^0-9]/g, "")); setDirty(true); }} /></div>
                <div className="field"><label htmlFor="ml">If the real loss reaches (₹): sell everything, then continue on paper</label><input id="ml" className="input num" inputMode="numeric" value={maxLoss} placeholder={String(defaultLoss)} onChange={(e) => { setMaxLoss(e.target.value.replace(/[^0-9]/g, "")); setDirty(true); }} /></div>
              </>
            )}
            <ul className="rules" style={{ margin: 0 }}>
              {!bo && <li>Up to <b>{inr(power, { dp: 0 })}</b> of shares at once ({inr(b, { dp: 0 })} × {lev} margin). Worst case today ≈ <b className="neg">{inr(loss, { dp: 0 })}</b> plus charges and slippage.</li>}
              <li>If the loss reaches this limit it sells everything real, and a minute later carries on as <b>paper</b> with the same budget.</li>
              <li>An exit order rests at the exchange for every trade, so it is protected even if this server stops.</li>
              <li>It switches itself back to paper tonight. Tomorrow you must turn it on again.</li>
              <li>Past tests of these rules did <b>not</b> show a profit after charges. Start small.</li>
            </ul>
            <div className="field"><label htmlFor="tl">Type LIVE to confirm</label><input id="tl" className="input" autoCapitalize="characters" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="LIVE" /></div>
            <button className="btn solid-danger block" disabled={busy || typed.trim().toUpperCase() !== "LIVE" || (!bo && b < 500)}
              onClick={async () => { if (await send(bo ? { mode: "live", confirmLive: true } : { mode: "live", budget: b, maxLoss: Math.round(Number(maxLoss) || 0), confirmLive: true }, "Real money is ON for today")) setSheet(null); }}>
              {!bo && b < 500 ? "Budget must be at least ₹500" : "Start trading with real money"}
            </button>
            <button className="btn block" onClick={() => setSheet(null)}>Cancel</button>
          </div>
        </Modal>
      )}
      {sheet === "flatten" && (
        <Modal title="Close all open trades?" onClose={() => setSheet(null)}>
          <p style={{ marginTop: 0 }}>This sells (or buys back) every open position of <b>{p.title}</b> right now{live ? ", including the real ones" : ""}. New trades can still open afterwards unless you switch it off.</p>
          <button className="btn solid-danger block" disabled={busy} onClick={async () => { if (await send({ flatten: true }, "Closing all open trades…")) setSheet(null); }}>Close them now</button>
          <button className="btn block" style={{ marginTop: 8 }} onClick={() => setSheet(null)}>Cancel</button>
        </Modal>
      )}
      {sheet === "off" && (
        <Modal title="Switch off?" onClose={() => setSheet(null)}>
          <p style={{ marginTop: 0 }}>It will take no new trades. Its {p.openPositions} open trade{p.openPositions > 1 ? "s are" : " is"} still managed to the normal exit (stop, trail or 15:10). Close them now instead?</p>
          <button className="btn primary block" disabled={busy} onClick={async () => { if (await setMode("off")) setSheet(null); }}>Switch off, let open trades finish</button>
          <button className="btn danger block" style={{ marginTop: 8 }} disabled={busy} onClick={async () => { if (await send({ ...(bo ? {} : { budget: b }), mode: "off", flatten: true }, "Off, closing open trades")) setSheet(null); }}>Switch off and close open trades</button>
        </Modal>
      )}
    </section>
  );
}
