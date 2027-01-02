export async function register() {
  // Keep the imports INSIDE this if: Next.js also compiles this file for the edge runtime, where "pg" cannot load. Written as an early
  // return, the imports stayed in that bundle and `npm run dev` answered every page with a 500.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.SIGNAL_LOGGER === "true") {
      const { startLogger } = await import("./lib/signalLogger");
      startLogger();
    }
    if (process.env.AUTO_TRADER === "true") {
      const { startTrader } = await import("./lib/traderRuntime");
      startTrader();
    }
  }
}
