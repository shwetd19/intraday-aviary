import Scanner from "../../Scanner";

export default function Page() {
  const live = process.env.DRY_RUN === "false";
  return (
    <div>
      <h1>Old scanner</h1>
      <p className="muted small">The first version: one-share buys by a simple rule. Mode: <b className={live ? "neg" : "pos"}>{live ? "LIVE" : "DRY RUN"}</b></p>
      <Scanner />
    </div>
  );
}
