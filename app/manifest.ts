import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Trading bots", short_name: "Bots", description: "Control and watch your trading bots", start_url: "/activity", scope: "/", display: "standalone",
    background_color: "#0a0e14", theme_color: "#0a0e14", orientation: "portrait",
    icons: [{ src: "/icon-192", sizes: "192x192", type: "image/png", purpose: "any" }, { src: "/icon-512", sizes: "512x512", type: "image/png", purpose: "any" }, { src: "/icon-512", sizes: "512x512", type: "image/png", purpose: "maskable" }],
  };
}
