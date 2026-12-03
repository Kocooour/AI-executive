import type { MetadataRoute } from "next";
import { lumiManifest } from "../lib/lumi-manifest";
import { DEFAULT_THEME } from "../lib/theme-preference";

export default function manifest(): MetadataRoute.Manifest {
  return lumiManifest(DEFAULT_THEME);
}
