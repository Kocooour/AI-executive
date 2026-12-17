import { lumiManifest } from "../../lib/lumi-manifest";

// Explicit route avoids a second, framework-owned manifest link in the head.
export const dynamic = "force-static";

export function GET() {
  return Response.json(lumiManifest("night"), {
    headers: { "Content-Type": "application/manifest+json" },
  });
}
