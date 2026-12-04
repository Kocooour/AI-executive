import type { MetadataRoute } from "next";
import { THEME_COLOR, type ThemeMode } from "./theme-preference";

export function lumiManifest(theme: ThemeMode): MetadataRoute.Manifest {
  return {
    name: "Lumi",
    short_name: "Lumi",
    description: "A proactive personal AI Executive for tasks, projects and context.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: THEME_COLOR[theme],
    theme_color: THEME_COLOR[theme],
    orientation: "any",
    icons: [
      { src: "/icons/lumi-icon-v3-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      {
        src: "/icons/lumi-icon-v3-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/lumi-icon-v3-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
