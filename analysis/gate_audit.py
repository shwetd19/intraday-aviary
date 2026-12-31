"""Offline gate audit + random-entry control on the recorded 3-minute depth snapshots.
Usage: python3 -I analysis/gate_audit.py [DATA_DIR]   (default ~/trading-data)
Question answered: does any entry feature beat (a) a random time for the same stock and (b) the ~0.106% round-trip charge?
Entry is priced at the ask, exit at the bid (spread included). Each stock-day counts once per rule (first trigger),
and results are aggregated per DAY, because snapshots/trades inside a day are strongly correlated.

KNOWN BIAS (flatters every result): the recorder only logs stocks that are up 0.5%+, so a stock that falls out of that
set has no later snapshot and is DROPPED from the forward-return average (its loss is not counted). Real results are worse
than printed, so a slice that is not positive here will not be positive live. No hold-to-close metric is computed for the same reason."""
import json, glob, os, sys, statistics as st, collections, datetime as dt

D = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser('~/trading-data')
FEE = 0.106          # % of traded value, round trip (measured from the bot's own fees)
HORIZONS = (15, 30, 60)
WIN = (9 * 60 + 30, 12 * 60)   # entry window, IST minutes

def mins(t):  # ISO UTC -> IST minutes of day
    return int(t[11:13]) * 60 + int(t[14:16]) + 330 - (1440 if int(t[11:13]) * 60 + int(t[14:16]) + 330 >= 1440 else 0)

def load_day(path):
    by = collections.defaultdict(list)
    for line in open(path):
        try: r = json.loads(line)
        except Exception: continue
        if not r.get('b') or not r.get('a'): continue
        by[r['s']].append(r)
    return by

def rows_for_day(by):
    out = []
    for s, rs in by.items():
        rs.sort(key=lambda r: r['t'])
        ts = [mins(r['t']) for r in rs]
        hi = 0
        for i, r in enumerate(rs):
            hi = max(hi, r['p'])
            m = ts[i]
            if not (WIN[0] <= m <= WIN[1]): continue
            ask, bid = r['a'][0][0], r['b'][0][0]
            if not ask or not bid: continue
            bq = sum(x[1] for x in r['b']); aq = sum(x[1] for x in r['a'])
            f = dict(s=s, m=m, chg=r['chg'],
                     vw=(r['p'] / r['vw'] - 1) * 100 if r.get('vw') else None,
                     dimb=(bq - aq) / (bq + aq) if bq + aq else 0,
                     imb=(r['tb'] - r['ts']) / (r['tb'] + r['ts']) if r.get('tb') is not None and r['tb'] + r['ts'] else 0,
                     spr=(ask - bid) / r['p'] * 100,
                     cr=r['v'] * r['vw'] / 1e7 if r.get('vw') else 0,
                     nearhi=(r['p'] / hi - 1) * 100)
            # momentum over ~3 and ~9 minutes
            for k, name in ((1, 'm3'), (3, 'm9')):
                f[name] = (r['p'] / rs[i - k]['p'] - 1) * 100 if i >= k else None
            for H in HORIZONS:                       # exit at first snapshot >= H minutes later, sold at the bid
                j = next((j for j in range(i + 1, len(rs)) if ts[j] - m >= H), None)
                f[f'r{H}'] = (rs[j]['b'][0][0] / ask - 1) * 100 if j is not None else None
            out.append(f)
    return out

days = {}
for p in sorted(glob.glob(f'{D}/depth-2026-*.jsonl')):
    d = os.path.basename(p)[6:16]
    days[d] = rows_for_day(load_day(p))
print('days with depth:', {d: len(v) for d, v in days.items()})

def first_per_stock(rows, rule):
    seen, out = set(), []
    for r in sorted(rows, key=lambda r: r['m']):
        if r['s'] in seen or not rule(r): continue
        seen.add(r['s']); out.append(r)
    return out

def stockday_baseline(rows, key):
    """mean forward return over ALL snapshots of the same stock in the window (= random entry time, same stock)."""
    acc = collections.defaultdict(list)
    for r in rows:
        if r[key] is not None: acc[r['s']].append(r[key])
    return {s: st.mean(v) for s, v in acc.items()}

TESTED = [0]

def evaluate(name, rule, key='r30'):
    TESTED[0] += 1
    perday, paired, n = [], [], 0
    for d, rows in days.items():
        base = stockday_baseline(rows, key)
        sel = [r for r in first_per_stock(rows, rule) if r[key] is not None]
        if len(sel) < 3: perday.append(None); continue
        n += len(sel)
        perday.append(st.mean(r[key] for r in sel))
        paired.append(st.mean(r[key] - base[r['s']] for r in sel))
    ok = [x for x in perday if x is not None]
    if not ok: return
    net = [x - FEE for x in ok]
    t = (st.mean(net) / (st.stdev(net) / len(net) ** .5)) if len(net) > 2 and st.stdev(net) > 0 else float('nan')
    print('%-46s n=%4d days=%d  gross/trade %+.3f%%  net %+.3f%%  net>0 on %d/%d days  vs-random-time %+.3f%%  t(days)=%.1f'
          % (name, n, len(ok), st.mean(ok), st.mean(net), sum(x > 0 for x in net), len(net),
             st.mean(paired), t))

live = lambda r: 1 <= r['chg'] <= 5 and (r['vw'] or -9) > 0 and r['dimb'] >= 0.25 and r['nearhi'] > -0.3 and (r['m3'] or 0) > 0 and r['spr'] < 0.15
for key, label in (('r30', '30 min hold'), ('r60', '60 min hold')):
    print(f'\n=== {label} (entry at ask, exit at bid, charge {FEE}% deducted in "net") ===')
    evaluate('ALL liquid stocks up 1-5% (control)', lambda r: 1 <= r['chg'] <= 5, key)
    evaluate('live-like rule', live, key)
    evaluate('  + turnover >= 30 Cr', lambda r: live(r) and r['cr'] >= 30, key)
    for lo, hi in ((1, 2), (2, 3), (3, 5)):
        evaluate(f'chg {lo}-{hi}%', lambda r, lo=lo, hi=hi: lo <= r['chg'] < hi, key)
    for lo, hi in ((-1, 0), (0, .3), (.3, .6), (.6, 1.01)):
        evaluate(f'top5 book imbalance {lo}..{hi}', lambda r, lo=lo, hi=hi: 1 <= r['chg'] <= 5 and lo <= r['dimb'] < hi, key)
    for lo, hi in ((-1, -.1), (-.1, .1), (.1, 1)):
        evaluate(f'whole-book imbalance {lo}..{hi}', lambda r, lo=lo, hi=hi: 1 <= r['chg'] <= 5 and lo <= r['imb'] < hi, key)
    for lo, hi in ((0, 10), (10, 30), (30, 100), (100, 1e9)):
        evaluate(f'turnover {lo}-{hi} Cr', lambda r, lo=lo, hi=hi: 1 <= r['chg'] <= 5 and lo <= r['cr'] < hi, key)
    for lo, hi in ((-9, -.3), (-.3, 0), (0, .5), (.5, 9)):
        evaluate(f'distance above VWAP {lo}..{hi}%', lambda r, lo=lo, hi=hi: 1 <= r['chg'] <= 5 and r['vw'] is not None and lo <= r['vw'] < hi, key)
    for lo, hi in ((-9, -1), (-1, -.3), (-.3, 0.01)):
        evaluate(f'below recent high {lo}..{hi}% (dip)', lambda r, lo=lo, hi=hi: 1 <= r['chg'] <= 5 and lo <= r['nearhi'] < hi, key)
    for a, b in ((570, 600), (600, 630), (630, 660), (660, 690), (690, 720)):
        evaluate(f'entry {a//60}:{a%60:02d}-{b//60}:{b%60:02d}', lambda r, a=a, b=b: 1 <= r['chg'] <= 5 and a <= r['m'] < b, key)
    evaluate('spread < 0.05%', lambda r: 1 <= r['chg'] <= 5 and r['spr'] < .05, key)
    evaluate('rising last 3 min (m3 > 0.1%)', lambda r: 1 <= r['chg'] <= 5 and (r['m3'] or 0) > .1, key)
    evaluate('falling last 3 min (m3 < -0.1%)', lambda r: 1 <= r['chg'] <= 5 and (r['m3'] if r['m3'] is not None else 0) < -.1, key)

print(f"\n{TESTED[0]} rule/horizon combinations were examined above. At a 5% significance level about {TESTED[0] * 0.05:.0f} of them would look 'significant' by pure chance,")
print("so a single good-looking slice proves nothing: it must also hold on new days (see analysis/VARIANTS.md for the running count of everything tested).")

# ---- market condition per day (is a bad result just a bad market day?)
print("\n=== market condition per day (last breadth record) and the live-like rule's 30-minute result ===")
for d in sorted(days):
    mp = f'{D}/market-{d}.jsonl'
    if not os.path.exists(mp): continue
    rows = [json.loads(l) for l in open(mp) if l.strip()]
    last = rows[-1] if rows else {}
    base = stockday_baseline(days[d], 'r30')
    sel = [r for r in first_per_stock(days[d], live) if r['r30'] is not None]
    g = st.mean(r['r30'] for r in sel) if sel else float('nan')
    print(f"{d}  up {last.get('up')} / down {last.get('down')}  median stock {last.get('medianChg')}%  live-like rule: n={len(sel)} gross/trade {g:+.3f}%  net {g - FEE:+.3f}%")
