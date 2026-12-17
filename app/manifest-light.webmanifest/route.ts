import { lumiManifest } from "../../lib/lumi-manifest";

// Same installed-app identity and scope as the default Night manifest.
export const dynamic = "force-static";

export function GET() {
  return Response.json(lumiManifest("light"), {
    headers: { "Content-Type": "application/manifest+json" },
  });
}
