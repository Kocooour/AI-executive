"use client";

import { useEffect } from "react";
import { normalizeThemePreference, THEME_STORAGE_KEY } from "../lib/theme-preference";
import "./lumi-fonts.css";
import "../docs/design-system/tokens.css";
import "./lumi-v2-screens.css";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    try {
      const theme = normalizeThemePreference(localStorage.getItem(THEME_STORAGE_KEY));
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.colorScheme = theme === "night" ? "dark" : "light";
    } catch { /* The safe default remains Night. */ }
    fetch("/api/client-errors", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "react-global-error",
        message: error.message || "React global error",
        source: location.href,
        stack: error.stack || "",
        userAgent: navigator.userAgent,
      }),
      keepalive: true,
    }).catch(() => {});
  }, [error]);
  return (
    <html lang="cs" data-theme="night" suppressHydrationWarning>
      <body className="v2GlobalErrorBody">
        <main className="v2GlobalError">
          <div style={{ width: "min(82vw, 360px)", textAlign: "center" }}>
            <img src="/icons/lumi-icon-v3-192.png" alt="" width="48" height="48" />
            <h1>Aplikaci se nepodařilo načíst</h1>
            <p>Chyba byla bezpečně odeslána k diagnostice.</p>
            <button type="button" onClick={reset}>Zkusit znovu</button>
          </div>
        </main>
      </body>
    </html>
  );
}
