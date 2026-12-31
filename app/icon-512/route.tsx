import { ImageResponse } from "next/og";

export const dynamic = "force-static";

export function GET() {
  return new ImageResponse(
    (<div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "#0a0e14" }}>
      <div style={{ width: "62%", height: "62%", borderRadius: "22%", background: "#3ddc97", display: "flex", alignItems: "center", justifyContent: "center", color: "#06121f", fontSize: 512 * 0.4, fontWeight: 800 }}>↗</div>
    </div>), { width: 512, height: 512 });
}
