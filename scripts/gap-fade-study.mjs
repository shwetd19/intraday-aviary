// Stress test of one idea from edge-study.mjs: SHORT a stock that opened well above yesterday's close and then fell in its first minutes.
//   node scripts/gap-fade-study.mjs <research/minute dir>
import fs from "node:fs"; import path from "node:path"; import zlib from "node:zlib";
const ROOT = process.argv[2], chunks = fs.readdirSync(ROOT).filter((x) => /^\d+$/.test(x)).sort((a, b) => b - a);
const syms = [...new Set(chunks.flatMap((c) => fs.readdirSync(path.join(ROOT, c)).map((f) => f.replace(".csv.gz", ""))))];
const fees = (b, s) => { const br = Math.min(20, b * 0.0003) + Math.min(20, s * 0.0003), ex = (b + s) * 0.0000307; return br + s * 0.00025 + ex + (b + s) * 1e-6 + b * 0.00003 + 0.18 * (br + ex); };
const all = []; const dset = new Set();
for (const s of syms) {
  let prev = 0, pd = "", cur = "", m = [], pval = 0; const flush = () => { if (!m.length) return; const val = m.reduce((a, k) => a + k.c * k.v, 0); dset.add(cur);
    if (prev >= 20 && prev <= 5000 && pval >= 1e7 && m[0].i === 0) { const gap = (m[0].o / prev - 1) * 100; if (Math.abs(gap) >= 1.5 && Math.abs(gap) <= 19) all.push({ s, d: cur, gap, prev, pval, m }); } prev = m.at(-1).c; pval = val; m = []; };
  for (const c of chunks) { const f = path.join(ROOT, c, s + ".csv.gz"); if (!fs.existsSync(f)) continue; for (const l of zlib.gunzipSync(fs.readFileSync(f)).toString().split("\n")) { if (!l) continue; const d = l.slice(0, 10); if (d !== cur) { flush(); cur = d; } const p = l.split(","), i = +l.slice(11, 13) * 60 + +l.slice(14, 16) - 555; if (i >= 0 && i < 375) m.push({ i, o: +p[1], h: +p[2], l: +p[3], c: +p[4], v: +p[5] }); } } flush();
}
const dates = [...dset].sort(), cut = dates[Math.floor((dates.length * 2) / 3)];
const DEF = { side: -1, gap: 3, max: 19, wait: 5, body: 0, val: 5e6, stop: 2, trail: 2, tgt: 0, tight: 5, out: 355, slip: 0.05, delay: 0, keep: 0 };
function trades(o) {
  const C = { ...DEF, ...o }, out = [], sg = C.side;
  for (const e of all) {
    const g = C.gapSide === -1 ? -e.gap : e.gap; if (g < C.gap || g > C.max) continue;
    const w = e.m.filter((k) => k.i < C.wait); if (w.length < Math.min(3, C.wait)) continue;
    const val = w.reduce((a, k) => a + k.c * k.v, 0), ch = (w.at(-1).c / w[0].o - 1) * 100; if (val < C.val) continue;
    if (sg < 0 ? ch >= -C.body : ch <= C.body) continue;
    if (C.keep && w.at(-1).c / e.prev < 1 + C.keep / 100) continue; // still up this much
    const a = e.m.filter((k) => k.i >= C.wait + C.delay && k.i <= C.out); if (a.length < 2 || a[0].h === a[0].l && a[1].h === a[1].l) continue;
    const p = a[0].o * (1 + sg * C.slip / 100), r = (x) => sg * (x / p - 1) * 100; let best = p, x = null, t = C.out;
    for (const k of a) { const T = r(best) >= C.tight ? 1 : C.trail; let st = p * (1 - sg * C.stop / 100); if (C.trail) { const z = best * (1 - sg * T / 100); st = sg > 0 ? Math.max(st, z) : Math.min(st, z); }
      if (sg > 0 ? k.l <= st : k.h >= st) { x = sg > 0 ? Math.min(k.o, st) : Math.max(k.o, st); t = k.i; break; }
      best = sg > 0 ? Math.max(best, k.h) : Math.min(best, k.l); if (C.tgt && r(best) >= C.tgt) { x = p * (1 + sg * C.tgt / 100); t = k.i; break; } }
    x = (x ?? a.at(-1).c) * (1 - sg * C.slip / 100); const q = 10000 / p, f = fees(sg > 0 ? 10000 : x * q, sg > 0 ? x * q : 10000) / 100;
    out.push({ s: e.s, d: e.d, gap: e.gap, val, ch, p, x, t, net: r(x) - f, pval: e.pval });
  } return out;
}
function row(n, T) { if (!T.length) return console.log(n, "none"); const q = (E) => { if (!E.length) return "      -      "; const by = new Map(); for (const e of E) { const b = by.get(e.d) ?? by.set(e.d, [0, 0]).get(e.d); b[0] += e.net; b[1]++; } const m = E.reduce((a, e) => a + e.net, 0) / E.length; let z = 0; for (const [a, k] of by.values()) z += (a - k * m) ** 2; return `${m >= 0 ? "+" : ""}${m.toFixed(2)} (${(m / (Math.sqrt(z) / E.length)).toFixed(1)})`.padStart(13); };
  const s = [...T].sort((a, b) => b.net - a.net), k = Math.ceil(T.length * 0.05), rest = s.slice(k); console.log(n.padEnd(44), String(T.length).padStart(5), "win", (100 * T.filter((x) => x.net > 0).length / T.length).toFixed(0) + "%", "all", q(T), "OLD", q(T.filter((x) => x.d < cut)), "NEW", q(T.filter((x) => x.d >= cut)), "without best 5%", (rest.reduce((a, x) => a + x.net, 0) / rest.length).toFixed(2)); }
if (process.env.HOLDOUT) { const [a, b] = process.env.HOLDOUT.split(":"); for (let i = all.length - 1; i >= 0; i--) if (all[i].d < a || all[i].d > b) all.splice(i, 1); }
console.log(`${dates.length} days ${dates[0]}..${dates.at(-1)}, NEW from ${cut}. NET % per trade after charges and slippage (t by day)`);
row("base: gap 3%+, 5m red, 2% trail", trades({}));
for (const gap of [1.5, 2, 4, 5, 7]) row(`gap ${gap}%+`, trades({ gap }));
row("gap 2-4% only", trades({ gap: 2, max: 4 })); row("gap 4-8% only", trades({ gap: 4, max: 8 }));
for (const wait of [1, 2, 3, 10, 15, 30]) row(`first ${wait} min red`, trades({ wait }));
for (const body of [0.5, 1, 2]) row(`first 5 min down ${body}%+`, trades({ body }));
for (const val of [1e6, 2e7, 5e7]) row(`first 5 min value Rs ${val / 1e7} Cr+`, trades({ val }));
for (const delay of [1, 3, 10]) row(`enter ${delay} min late`, trades({ delay }));
for (const slip of [0.1, 0.2, 0.3]) row(`slippage ${slip}% each way`, trades({ slip }));
for (const [st, tr, tg] of [[1, 1, 0], [1.5, 1.5, 0], [3, 3, 0], [2, 0, 0], [3, 0, 0], [2, 0, 4], [2, 0, 3], [2, 0, 6]]) row(`stop ${st}% trail ${tr || "-"} target ${tg || "-"}`, trades({ stop: st, trail: tr, tgt: tg }));
for (const keep of [1, 2]) row(`still up ${keep}%+ at entry`, trades({ keep }));
row("CONTROL gap up, 5m GREEN, short", (() => { const o = trades({ side: 1 }); return o.length ? (() => { const keys = new Set(o.map((x) => x.s + x.d)); DEF.body = -99; const z = trades({}).filter((x) => keys.has(x.s + x.d)); DEF.body = 0; return z; })() : []; })());
row("MIRROR gap DOWN 3%+, 5m green, long", trades({ side: 1, gapSide: -1 }));
row("MIRROR gap DOWN 3%+, 5m green, long, tgt4", trades({ side: 1, gapSide: -1, trail: 0, tgt: 4 }));
const T = trades({ stop: 2, trail: 0, tgt: 4 }), by = {}; for (const [n, X] of [["2% trail", trades({})], ["2% stop/4% target", T]]) { const M = {}; for (const x of X) (M[x.d.slice(0, 7)] ??= []).push(x.net); console.log("\nby month,", n, Object.entries(M).sort().map(([k, v]) => `${k}: n${v.length} ${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2)}`).join(" | ")); }
// account: up to K trades a day, most traded first, Rs per trade fixed
for (const [n, o] of [["2% trail", {}], ["2% stop/4% tgt", { trail: 0, tgt: 4 }]]) for (const K of [2, 3, 5]) { const D = {}; for (const x of trades(o)) (D[x.d] ??= []).push(x); const per = dates.slice(1).map((d) => (D[d] ?? []).sort((a, b) => b.val - a.val).slice(0, K).reduce((a, x) => a + x.net, 0) * 100); let eq = 0, pk = 0, dd = 0; for (const v of per) { eq += v; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); }
  console.log(`${n}, max ${K}/day at Rs 10,000 each: total Rs ${eq.toFixed(0)} in ${per.length} days = Rs ${(eq / per.length).toFixed(0)}/day; green ${per.filter((v) => v > 0).length}, red ${per.filter((v) => v < 0).length}, none ${per.filter((v) => !v).length}; worst day ${Math.min(...per).toFixed(0)}, worst stretch -${dd.toFixed(0)}`); }
fs.writeFileSync(path.join(ROOT, "..", "gapfade.json"), JSON.stringify(trades({})));
