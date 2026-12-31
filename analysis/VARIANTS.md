# Everything we have tested (running count)

Why this file exists: every extra variant we try makes the best-looking one more likely to be luck. Judge any "winner" against
this list, not just against its own table. Add a line whenever something new is tested.

| # | Date | What | Data | Result |
|---|------|------|------|--------|
| 1 | Nov 4-5 | Live rules (breakout + book imbalance + trailing stop + flow exit) | live | -6, -29 |
| 2 | Nov 5-6 | Paper variants: old, strict, band, rvol, wbneg, late, short, dip | paper | all negative or noise |
| 3 | Nov 5-12 | Exit replays V0-V8 on the live entries | replay | all negative on 65 entries |
| 4 | Nov 5-12 | 9:30 morning basket, 6 exit styles | 4 days | -0.02% gross pooled |
| 5 | Nov 9 | fire (every long), fireshort (every short) | paper | -4851 / -1014 over 3 days |
| 6 | Nov 9 | fireRun (flow exit only when not in profit) | paper | -3236 |
| 7 | Nov 9 | Earlier/later loss cutting on fire trades (-0.4%/-0.7% stop, 15 min) | replay | worse |
| 8 | Nov 14 | Gate audit: ~34 feature slices x 2 horizons vs random time | 5 days depth | none net-positive on most days |
| 9 | Nov 14 | Volume >= 3x slice of the basket | 4 days | +0.52% gross, n=58, unproven |

Counted so far: roughly 9 families, 12+ paper variants, 9 exit replays, 64 audit rule/horizon combinations. Nothing has passed the promotion rule in CONTRIBUTING.md.
