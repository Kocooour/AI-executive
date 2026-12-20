/** V2 Noc preference contract shared by the app and pre-render bootstrap. */
export type ThemeMode = "night" | "light";
export type ThemePreference = ThemeMode | "auto";
export const SYSTEM_THEME_QUERY = "(prefers-color-scheme: dark)";
export const THEME_STORAGE_KEY = "ai-executive-theme";
export const DEFAULT_THEME: ThemeMode = "night";
export const THEME_COLOR: Record<ThemeMode, string> = {
  night: "#140A2A",
  light: "#FFFFFF",
};

export const THEME_MANIFEST: Record<ThemeMode, string> = {
  night: "/manifest.webmanifest",
  light: "/manifest-light.webmanifest",
};

export function normalizeThemePreference(saved: string | null | undefined): ThemePreference {
  return saved === "light" || saved === "auto" ? saved : DEFAULT_THEME;
}

// Storage can be unavailable (including the localStorage getter itself), or
// read-only. Keep an explicitly stored light choice even when writing fails.
export function migrateThemePreference(getStorage: () => Pick<Storage, "getItem" | "setItem">): ThemePreference {
  let storage: Pick<Storage, "getItem" | "setItem">;
  let saved: string | null;
  try {
    storage = getStorage();
    saved = storage.getItem(THEME_STORAGE_KEY);
  } catch {
    return DEFAULT_THEME;
  }
  const theme = normalizeThemePreference(saved);
  if (saved !== theme) {
    try { storage.setItem(THEME_STORAGE_KEY, theme); } catch { /* use the resolved theme */ }
  }
  return theme;
}

// Neither Next metadata nor React JSX owns these dynamic head nodes.
// Create once and update in place. The bootstrap mirrors this operation.
function setThemeHead(doc: Document, selector: string, tag: "meta" | "link",
  key: string, keyValue: string, attribute: string, value: string): void {
  const nodes = doc.head.querySelectorAll(selector);
  const node = nodes[0] ?? doc.createElement(tag);
  node.setAttribute(key, keyValue);
  if (node.getAttribute(attribute) !== value) node.setAttribute(attribute, value);
  if (!nodes.length) doc.head.appendChild(node);
  for (const duplicate of Array.from(nodes).slice(1)) duplicate.remove();
}

function systemMedia(): MediaQueryList | null {
  try { return window.matchMedia(SYSTEM_THEME_QUERY); } catch { return null; }
}

export function resolveThemePreference(preference: ThemePreference, systemDark?: boolean): ThemeMode {
  if (preference !== "auto") return preference;
  return (systemDark ?? systemMedia()?.matches ?? true) ? "night" : "light";
}

export function applyThemePreference(preference: ThemePreference, doc: Document, systemDark?: boolean): void {
  const theme = resolveThemePreference(preference, systemDark);
  doc.documentElement.dataset.theme = theme;
  doc.documentElement.style.colorScheme = theme === "night" ? "dark" : "light";
  setThemeHead(doc, 'meta[name="theme-color"]', "meta", "name", "theme-color", "content", THEME_COLOR[theme]);
  setThemeHead(doc, 'link[rel="manifest"]', "link", "rel", "manifest", "href", THEME_MANIFEST[theme]);
}

/** Apply immediately and follow OS changes only while the explicit auto preference is active. */
export function observeThemePreference(preference: ThemePreference, doc: Document): () => void {
  if (preference !== "auto") {
    applyThemePreference(preference, doc);
    return () => {};
  }
  const media = systemMedia();
  const onChange = (event: MediaQueryListEvent) => applyThemePreference(preference, doc, event.matches);
  media?.addEventListener("change", onChange);
  applyThemePreference(preference, doc, media?.matches ?? true);
  return () => media?.removeEventListener("change", onChange);
}

// Kept as standalone JS because this runs before React hydration. Only fixed
// build-time constants are interpolated; the stored preference is never code.
// The parity tests execute the actual script and the runtime migration against
// the same inputs, including storage exceptions.
export const themeBootstrapScript = `
  (() => {
    const key = ${JSON.stringify(THEME_STORAGE_KEY)};
    const colors = ${JSON.stringify(THEME_COLOR)};
    const manifests = ${JSON.stringify(THEME_MANIFEST)};
    let preference = ${JSON.stringify(DEFAULT_THEME)};
    try {
      const saved = localStorage.getItem(key);
      preference = saved === "light" || saved === "auto" ? saved : ${JSON.stringify(DEFAULT_THEME)};
      if (saved !== preference) {
        try { localStorage.setItem(key, preference); } catch {}
      }
    } catch {}
    let theme = preference;
    if (preference === "auto") {
      try { theme = window.matchMedia(${JSON.stringify(SYSTEM_THEME_QUERY)}).matches ? "night" : "light"; }
      catch { theme = ${JSON.stringify(DEFAULT_THEME)}; }
    }
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme === "night" ? "dark" : "light";
    const setHead = (selector, tag, key, keyValue, attribute, value) => {
      const nodes = document.head.querySelectorAll(selector);
      const node = nodes[0] || document.createElement(tag);
      node.setAttribute(key, keyValue);
      if (node.getAttribute(attribute) !== value) node.setAttribute(attribute, value);
      if (!nodes.length) document.head.appendChild(node);
      for (const duplicate of Array.from(nodes).slice(1)) duplicate.remove();
    };
    setHead('meta[name="theme-color"]', "meta", "name", "theme-color", "content", colors[theme]);
    setHead('link[rel="manifest"]', "link", "rel", "manifest", "href", manifests[theme]);
  })();
`;
