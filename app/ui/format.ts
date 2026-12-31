export const inr = (n: number, o: { sign?: boolean; dp?: number } = {}) => {
  const dp = o.dp ?? (Math.abs(n) >= 1000 ? 0 : 2);
  const v = Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: dp, maximumFractionDigits: dp });
  const s = n < 0 ? "−" : o.sign && n > 0 ? "+" : "";
  return `${s}₹${v}`;
};
export const num = (n: number, dp = 2) => n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: dp });
export const pct = (n: number, dp = 2) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(dp)}%`;
export const tone = (n: number) => (n > 0 ? "pos" : n < 0 ? "neg" : "flat");
export const hms = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour12: false });
export const hm = (iso: string) => hms(iso).slice(0, 5);
export const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
export const ago = (sec: number) => (sec < 90 ? `${sec}s ago` : sec < 5400 ? `${Math.round(sec / 60)} min ago` : `${Math.round(sec / 3600)} h ago`);
export const BOT_COLORS = ["#5aa9ff", "#ff9f43", "#2dd4bf", "#f472b6", "#a78bfa", "#facc15"];
