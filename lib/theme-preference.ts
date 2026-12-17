/** V2 Noc preference contract shared by the app and pre-render bootstrap. */
export type ThemeMode = "night" | "light";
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

export function normalizeThemePreference(saved: string | null | undefined): ThemeMode {
  return saved === "light" ? "light" : DEFAULT_THEME;
}

// Storage can be unavailable (including the localStorage getter itself), or
// read-only. Keep an explicitly stored light choice even when writing fails.
export function migrateThemePreference(getStorage: () => Pick<Storage, "getItem" | "setItem">): ThemeMode {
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

export function applyThemePreference(theme: ThemeMode, doc: Document): void {
  doc.documentElement.dataset.theme = theme;
  doc.documentElement.style.colorScheme = theme === "night" ? "dark" : "light";
  setThemeHead(doc, 'meta[name="theme-color"]', "meta", "name", "theme-color", "content", THEME_COLOR[theme]);
  setThemeHead(doc, 'link[rel="manifest"]', "link", "rel", "manifest", "href", THEME_MANIFEST[theme]);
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
    let theme = ${JSON.stringify(DEFAULT_THEME)};
    try {
      const saved = localStorage.getItem(key);
      theme = saved === "light" ? "light" : ${JSON.stringify(DEFAULT_THEME)};
      if (saved !== theme) {
        try { localStorage.setItem(key, theme); } catch {}
      }
    } catch {}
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
