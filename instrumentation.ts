export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.SIGNAL_LOGGER === "true") {
    const { startLogger } = await import("./lib/signalLogger");
    startLogger();
  }
  if (process.env.AUTO_TRADER === "true") {
    const { startTrader } = await import("./lib/traderRuntime");
    startTrader();
  }
}
