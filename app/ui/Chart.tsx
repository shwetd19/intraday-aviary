"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { inr } from "./format";

/** Small dependency-free SVG charts that fill their container and work with a finger (tap or drag to read values). */

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(320);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

const IST = 5.5 * 3600_000;
export const dayMs = (date: string, hhmm: string) => Date.parse(`${date}T${hhmm}:00+05:30`);
const clock = (ms: number) => new Date(ms + IST).toISOString().slice(11, 16);

export type Series = { id: string; label: string; color: string; points: { t: number; v: number }[] };

/** Running profit through the day: a step after every closed trade. Tap / drag to read the value at any time. */
export function LineChart({ date, series, now, height = 220 }: { date: string; series: Series[]; now?: number; height?: number }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const m = { l: 46, r: 10, t: 10, b: 22 };
  const x0 = dayMs(date, "09:15"), close = dayMs(date, "15:30");
  const x1 = now && now > x0 && now < close ? Math.max(now, x0 + 3600_000) : close;
  const all = series.flatMap((s) => s.points.map((p) => p.v));
  const lo = Math.min(0, ...all), hi = Math.max(0, ...all);
  const pad = (hi - lo || 100) * 0.12;
  const y0 = lo - (lo < 0 ? pad : 0), y1 = hi + (hi > 0 ? pad : 0) || 100;
  const X = (t: number) => m.l + ((t - x0) / (x1 - x0)) * (w - m.l - m.r);
  const Y = (v: number) => m.t + (1 - (v - y0) / (y1 - y0 || 1)) * (height - m.t - m.b);
  const ticks = useMemo(() => {
    const raw = (y1 - y0) / 4, mag = Math.pow(10, Math.floor(Math.log10(raw || 1)));
    const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw) ?? raw;
    const out: number[] = [];
    for (let v = Math.ceil(y0 / step) * step; v <= y1 + 1e-9; v += step) out.push(Math.round(v * 100) / 100);
    return out;
  }, [y0, y1]);
  const hours = [10, 11, 12, 13, 14, 15].map((h) => dayMs(date, `${String(h).padStart(2, "0")}:00`)).filter((t) => t > x0 && t < x1 && X(t) - X(x0) > 44);
  const valueAt = (s: Series, t: number) => { let v = 0; for (const p of s.points) if (p.t <= t) v = p.v; else break; return v; };
  const path = (s: Series) => {
    let d = `M${X(x0)},${Y(0)}`, last = 0;
    for (const p of s.points) { const t = Math.min(Math.max(p.t, x0), x1); d += ` L${X(t)},${Y(last)} L${X(t)},${Y(p.v)}`; last = p.v; }
    return d + ` L${X(now && now < x1 ? Math.min(now, x1) : x1)},${Y(last)}`;
  };
  const at = (clientX: number, el: SVGSVGElement) => {
    const r = el.getBoundingClientRect();
    const f = (clientX - r.left - m.l) / (r.width - m.l - m.r);
    setHover(Math.min(x1, Math.max(x0, x0 + f * (x1 - x0))));
  };
  const empty = !all.length;
  return (
    <div ref={ref} className="chart">
      <svg width={w} height={height} viewBox={`0 0 ${w} ${height}`} role="img" aria-label="Profit through the day"
        onPointerMove={(e) => at(e.clientX, e.currentTarget)} onPointerDown={(e) => at(e.clientX, e.currentTarget)} onPointerLeave={() => setHover(null)} style={{ touchAction: "pan-y" }}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={m.l} x2={w - m.r} y1={Y(v)} y2={Y(v)} className={v === 0 ? "ax0" : "grid"} />
            <text x={m.l - 6} y={Y(v) + 4} textAnchor="end" className="axl">{v === 0 ? "0" : inr(v, { dp: 0 })}</text>
          </g>
        ))}
        {hours.map((t) => (<g key={t}><line x1={X(t)} x2={X(t)} y1={m.t} y2={height - m.b} className="grid v" /><text x={X(t)} y={height - 6} textAnchor="middle" className="axl">{clock(t)}</text></g>))}
        <text x={m.l} y={height - 6} className="axl">09:15</text>
        {series.map((s) => <path key={s.id} d={path(s)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" />)}
        {hover !== null && (
          <g>
            <line x1={X(hover)} x2={X(hover)} y1={m.t} y2={height - m.b} className="cross" />
            {series.map((s) => <circle key={s.id} cx={X(hover)} cy={Y(valueAt(s, hover))} r={4} fill={s.color} stroke="#0b0f14" strokeWidth={2} />)}
          </g>
        )}
        {empty && <text x={w / 2} y={height / 2} textAnchor="middle" className="axl">No closed trades yet</text>}
      </svg>
      {hover !== null && (
        <div className="tip" style={{ left: Math.min(Math.max(X(hover) - 70, 4), w - 150) }}>
          <b>{clock(hover)}</b>
          {series.map((s) => <div key={s.id}><i style={{ background: s.color }} />{s.label} <b>{inr(valueAt(s, hover), { sign: true })}</b></div>)}
        </div>
      )}
    </div>
  );
}

/** One bar per day (profit after charges). Tap a bar to open that day. */
export function Bars({ data, onPick, selected, height = 120 }: { data: { key: string; label: string; value: number }[]; onPick?: (key: string) => void; selected?: string; height?: number }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  if (!data.length) return <div className="muted small">No finished days yet.</div>;
  const hi = Math.max(1, ...data.map((d) => d.value)), lo = Math.min(0, ...data.map((d) => d.value));
  const top = 14, bot = 18, h = height - top - bot;
  const Y = (v: number) => top + (1 - (v - lo) / (hi - lo || 1)) * h;
  const bw = Math.min(34, (w - 8) / data.length - 4);
  const step = (w - 8) / data.length;
  return (
    <div ref={ref} className="chart">
      <svg width={w} height={height} role="img" aria-label="Profit per day">
        <line x1={0} x2={w} y1={Y(0)} y2={Y(0)} className="ax0" />
        {data.map((d, i) => {
          const x = 4 + i * step + (step - bw) / 2, y = Y(Math.max(0, d.value)), bh = Math.max(2, Math.abs(Y(d.value) - Y(0)));
          return (
            <g key={d.key} onClick={() => onPick?.(d.key)} style={{ cursor: onPick ? "pointer" : "default" }}>
              <rect x={x - 3} y={0} width={bw + 6} height={height} fill="transparent" />
              <rect x={x} y={d.value >= 0 ? y : Y(0)} width={bw} height={bh} rx={3} className={d.value >= 0 ? "bar pos" : "bar neg"} opacity={selected && selected !== d.key ? 0.45 : 1} />
              {(data.length <= 10 || i % 2 === 0) && <text x={x + bw / 2} y={height - 4} textAnchor="middle" className="axl">{d.label}</text>}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function Spark({ values, width = 96, height = 28 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return <svg width={width} height={height} aria-hidden><line x1={0} x2={width} y1={height / 2} y2={height / 2} className="grid" /></svg>;
  const pts = [0, ...values], lo = Math.min(...pts), hi = Math.max(...pts);
  const X = (i: number) => (i / (pts.length - 1)) * (width - 2) + 1, Y = (v: number) => height - 3 - ((v - lo) / (hi - lo || 1)) * (height - 6);
  const up = values[values.length - 1] >= 0;
  return (
    <svg width={width} height={height} aria-hidden>
      <line x1={0} x2={width} y1={Y(0)} y2={Y(0)} className="grid" />
      <polyline points={pts.map((v, i) => `${X(i)},${Y(v)}`).join(" ")} fill="none" stroke={up ? "var(--pos)" : "var(--neg)"} strokeWidth={1.8} strokeLinejoin="round" />
    </svg>
  );
}
