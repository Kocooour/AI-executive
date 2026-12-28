export async function register() {
  // Keep the import inside this branch: Next.js also compiles this file for the Edge runtime,
  // where the schedulers' Node-only dependencies (web-push, node:sqlite) cannot be resolved.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.AI_EXECUTIVE_TOOL_GATEWAY === "1" &&
        process.env.AI_PROVIDER?.trim().toLowerCase() === "local") {
      const { getStartupToolGateway } = await import("./lib/tool-gateway");
      getStartupToolGateway();
    }
    const { startMemoryExport } = await import("./lib/owner-memory-export");
    startMemoryExport();
    const { startSchedulers } = await import("./lib/schedulers");
    await startSchedulers();
  }
}
