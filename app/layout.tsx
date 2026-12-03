import type { Metadata, Viewport } from "next";
import Script from "next/script";
import { DEFAULT_THEME, THEME_COLOR, themeBootstrapScript } from "../lib/theme-preference";
import "./globals.css";
import "./lumi-fonts.css";
// Runtime uses the same generated tokens as the design-system previews.
import "../docs/design-system/tokens.css";
import "./lumi-v1-runtime.css";
import "./lumi-navigation.css";
import "./lumi-home.css";
import "./lumi-task-row.css";
import "./lumi-mobile-more.css";
import "./lumi-inspector.css";
import "./lumi-project-overview.css";
import "./lumi-project-list-v1.css";
import "./lumi-project-detail-v1.css";
import "./lumi-task-detail-v1.css";
import "./lumi-capture-b3.css";
import "./lumi-today.css";
import "./lumi-day-timeline.css";
import "./lumi-search.css";
import "./lumi-inbox-b4.css";
import "./lumi-inbox-b5.css";
import "./lumi-defer.css";
import "./lumi-completion-v1.css";
import "./lumi-my-plan-v1.css";
import "./lumi-calendar-v1.css";
import "./lumi-desktop-v1.css";
import { PWARegister } from "./pwa-register";

export const metadata: Metadata = {
  title: "Lumi",
  description: "A proactive personal AI Executive for tasks, projects and context.",
  applicationName: "Lumi",
  appleWebApp: {
    capable: true,
    title: "Lumi",
    statusBarStyle: "default",
  },
  icons: {
    icon: [
      { url: "/icons/lumi-icon-v3-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/lumi-icon-v3-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [
      { url: "/icons/lumi-icon-v3-180.png", sizes: "180x180", type: "image/png" },
    ],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

const clientErrorBootstrap = `
  (() => {
    const report = (payload) => {
      try {
        fetch("/api/client-errors", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...payload, userAgent: navigator.userAgent }),
          keepalive: true,
        }).catch(() => {});
      } catch {}
    };
    addEventListener("error", (event) => report({
      kind: "error",
      message: event.message || "Unknown client error",
      source: event.filename || "",
      line: event.lineno || null,
      column: event.colno || null,
      stack: event.error && event.error.stack ? String(event.error.stack) : "",
    }));
    addEventListener("unhandledrejection", (event) => {
      const reason = event.reason;
      // A save that came too late while restored data is adopted (lib/adoption.ts); the page is reloading.
      if (reason && reason.name === "AdoptionWriteRefused") { event.preventDefault(); return; }
      report({
        kind: "unhandledrejection",
        message: reason && reason.message ? String(reason.message) : String(reason || "Unhandled rejection"),
        source: location.href,
        stack: reason && reason.stack ? String(reason.stack) : "",
      });
    });
  })();
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="cs" data-theme={DEFAULT_THEME} suppressHydrationWarning>
      <head>
        {/* Theme metadata is owned by this layout, not Next metadata reconciliation. */}
        <meta name="theme-color" content={THEME_COLOR[DEFAULT_THEME]} suppressHydrationWarning />
        <link rel="manifest" href="/manifest.webmanifest" suppressHydrationWarning />
        <link rel="preload" href="/fonts/v2/figtree-latin-wght-normal.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/fonts/v2/figtree-latin-ext-wght-normal.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        {/* Parser-blocking: apply the stored preference before the body is painted. */}
        <script id="theme-bootstrap" dangerouslySetInnerHTML={{ __html: themeBootstrapScript }} />
      </head>
      <body>
        <Script id="client-error-bootstrap" strategy="beforeInteractive">
          {clientErrorBootstrap}
        </Script>
        <PWARegister />
        {children}
      </body>
    </html>
  );
}
