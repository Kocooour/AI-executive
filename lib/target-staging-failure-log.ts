/** Content-free staging diagnostics: no SQL, exception messages, stack, paths or tokens. */
const SAFE_CODES = new Set(["SQLITE_BUSY", "SQLITE_LOCKED", "EACCES", "ENOENT", "EMFILE", "ENFILE", "EPERM", "ENOSPC"]);
export function logStagingFailure(stage: string, reason: string, error?: unknown, child?: {code: number | null; signal: string | null; stderr: string}): void {
  const rawCode = error && typeof error === "object" && "code" in error
    ? (error as { code?: unknown }).code : undefined;
  const code = typeof rawCode === "string" && SAFE_CODES.has(rawCode) ? rawCode : "none";
  // Stages and reasons are compile-time literals, never external input.
  // Loader warnings may precede the failure. Inspect only the bounded prefix,
  // and emit solely an allowlisted code, never the surrounding text.
  const prefix = child?.stderr.slice(0, 2048) ?? "";
  const childCode = [...SAFE_CODES].find(candidate => new RegExp(`\\b${candidate}\\b`).test(prefix)) ?? "none";
  const exit = child && Number.isInteger(child.code) && child.code! >= 0 && child.code! <= 255 ? String(child.code) : "none";
  const signal = child && ["SIGABRT", "SIGBUS", "SIGFPE", "SIGHUP", "SIGILL", "SIGINT", "SIGKILL", "SIGPIPE", "SIGSEGV", "SIGTERM"].includes(child.signal ?? "") ? child.signal : "none";
  console.error(`[target-staging] stage=${stage} reason=${reason} error_code=${code}${child ? ` exit_code=${exit} signal=${signal} child_code=${childCode}` : ""}`);
}
