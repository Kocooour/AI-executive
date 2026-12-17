"use client";
import { useTargetScope } from "./target-scope-state";

// Render only when the existing target scopes gate is enabled. No fetch,
// permissions or write destination: the marker is decorative CSS input.
export default function TargetScopeBand() {
  const scope = useTargetScope();
  return <span hidden aria-hidden="true" className="v2ReadScope" data-read-scope={scope} />;
}
