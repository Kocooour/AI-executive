/** Content-free staging diagnostics: no SQL, exception messages, stack, paths or tokens. */
const SAFE_CODES = new Set(["SQLITE_BUSY", "SQLITE_LOCKED", "EACCES", "ENOENT", "EMFILE", "ENFILE", "EPERM", "ENOSPC"]);
const NODE_CODES = new Set(["ERR_MODULE_NOT_FOUND", "ERR_UNKNOWN_FILE_EXTENSION", "ERR_REQUIRE_ESM",
  "ERR_UNSUPPORTED_ESM_URL_SCHEME", "ERR_IMPORT_ATTRIBUTE_MISSING", "ERR_INVALID_ARG_TYPE", "ERR_INVALID_ARG_VALUE",
  "ERR_OUT_OF_RANGE", "ERR_INVALID_STATE", "ERR_INVALID_URL", "ERR_INTERNAL_ASSERTION", "ERR_UNHANDLED_REJECTION",
  "ERR_SQLITE_ERROR", "ERR_STRING_TOO_LONG", "ERR_BUFFER_TOO_LARGE", "ERR_WORKER_OUT_OF_MEMORY", "ERR_LOADER_CHAIN_INCOMPLETE"]);
export function logStagingFailure(stage: string, reason: string, error?: unknown, child?: {code: number | null; signal: string | null; stderr: string}): void {
  const rawCode = error && typeof error === "object" && "code" in error
    ? (error as { code?: unknown }).code : undefined;
  const code = typeof rawCode === "string" && SAFE_CODES.has(rawCode) ? rawCode : "none";
  // Stages and reasons are compile-time literals, never external input.
  // Loader warnings may precede the failure. Inspect only the bounded prefix,
  // and emit solely bounded code/class metadata, never the surrounding text.
  const prefix = child ? Buffer.from(child.stderr,"utf8").subarray(0,2048).toString("utf8") : "";
  // Only a fixed list of Node codes: an arbitrary ERR_* token could echo content.
  const nodeCode = prefix.match(/(?<![A-Za-z0-9_])ERR_[A-Z0-9_]{3,60}(?![A-Za-z0-9_])/g)?.find(token => NODE_CODES.has(token));
  const errorClass = prefix.match(/(?:^|\n)[ \t]*(Error|TypeError|RangeError|SyntaxError|ReferenceError|AbortError)(?=[: \t\[\r\n]|$)/)?.[1];
  const childCode = [...SAFE_CODES].find(candidate => new RegExp(`\\b${candidate}\\b`).test(prefix)) ?? "none";
  const exit = child && Number.isInteger(child.code) && child.code! >= 0 && child.code! <= 255 ? String(child.code) : "none";
  const signal = child && ["SIGABRT", "SIGBUS", "SIGFPE", "SIGHUP", "SIGILL", "SIGINT", "SIGKILL", "SIGPIPE", "SIGSEGV", "SIGTERM"].includes(child.signal ?? "") ? child.signal : "none";
  console.error(`[target-staging] stage=${stage} reason=${reason} error_code=${code}${child ? ` exit_code=${exit} signal=${signal} child_code=${childCode}${nodeCode ? ` node_code=${nodeCode}` : ""}${errorClass ? ` error_class=${errorClass}` : ""}` : ""}`);
}
