import { Lab, type LabPersist } from "./lab";
import { labPersist } from "./db";
import { Trader, type LabHooks } from "./trader";
import { realDeps } from "./traderDeps";
import { makeShadows } from "./shadow";
import { getAdv } from "./advStore";
import { rvolOf } from "./rvol";
import { istParts } from "./ist";
import { dataDir } from "./tokenStore";
import { startBreakout } from "./breakout/runtime";

const g = globalThis as unknown as { __trader?: boolean };

function guarded(name: string, tick: () => Promise<void>) {
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try { await tick(); } catch (e) { console.error(`${name}:`, (e as Error).message); }
    finally { running = false; }
  };
}

export function startTrader() {
  if (g.__trader) return;
  g.__trader = true;
  // Default: the volume-spike breakout rules (docs/FALCON_RULES.md). TRADER_ENGINE=legacy runs the previous bot and its paper experiments.
  if (process.env.TRADER_ENGINE !== "legacy") { startBreakout(); return; }
  const labOn = process.env.TRADER_LAB !== "false";

  // Paper-only experiments (never place orders). Failures here can never affect the live bot.
  let lab: Lab | undefined;
  let hooks: LabHooks | undefined;
  const shadows: Trader[] = [];
  if (labOn) {
    try {
      const adv = getAdv();
      lab = new Lab(dataDir(), istParts(new Date()).date, labPersist as LabPersist, (s, vol, mins) => rvolOf(vol, adv.get(s), mins));
      hooks = {
        symbols: () => lab!.symbols(),
        entry: (e) => { adv.want([e.symbol]); lab!.entry(e); },
        exit: (e) => lab!.exit(e),
        tick: (q, now, mins) => lab!.tick(q, now, mins),
      };
      shadows.push(...makeShadows());
    } catch (e) { console.error("lab disabled:", (e as Error).message); lab = undefined; hooks = undefined; }
  }

  // The relative-volume baseline feeds the live "runner" rules too, so it loads even if the paper lab is off.
  const advCache = getAdv();
  setInterval(guarded("adv", () => advCache.work()), 700);

  const main = new Trader({ ...realDeps, lab: hooks });
  console.log(`auto trader started (5s ticks, market hours only)${labOn ? " + paper experiments" : ""}`);
  setInterval(guarded("trader", async () => {
    try { await main.tick(); }
    catch (e) { console.error("trader:", (e as Error).message); try { main.log("error", (e as Error).message); } catch {} }
  }), 5000);

  // Experiments tick a moment after the live bot so they reuse its fresh quotes.
  shadows.forEach((s, i) => setTimeout(() => setInterval(guarded(`shadow${i}`, () => s.tick()), 5000), 2500));
}
