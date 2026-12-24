/**
 * Where the StrixCharts Python server is.
 *
 * - Run locally (Start.bat / start.sh, or the Vite dev server): the page and the API share one origin,
 *   so requests stay relative ("/api/..."), exactly as before.
 * - Published on GitHub Pages (*.github.io): the static page has no Python server, so it talks to the
 *   StrixCharts backend on the Oracle server.
 * - Override for testing: open the page with ?api=<base url> (remembered in this browser),
 *   ?api= (empty) forgets it and goes back to the default. Or set window.STRIX_API_BASE before the app loads.
 */
const ORACLE_API = "https://130-61-29-131.sslip.io/strixcharts-api";
const STORE_KEY = "strix-api-base";

function chosen(): string | null {
  try {
    const q = new URLSearchParams(location.search).get("api");
    if (q !== null) {
      if (q.trim() === "") localStorage.removeItem(STORE_KEY);
      else localStorage.setItem(STORE_KEY, q.trim());
    }
    const saved = localStorage.getItem(STORE_KEY);
    if (saved) return saved;
  } catch { /* storage blocked */ }
  const w = (window as unknown as { STRIX_API_BASE?: string }).STRIX_API_BASE;
  return typeof w === "string" && w ? w : null;
}

/** "" for same origin, otherwise an absolute base without a trailing slash. */
export const API_BASE: string = (chosen() ?? (location.hostname.endsWith(".github.io") ? ORACLE_API : "")).replace(/\/+$/, "");

/** Turn an app path such as "/api/symbols" into the URL of the backend. */
export const apiUrl = (path: string): string => API_BASE + path;

/** WebSocket URL of the backend for an app path such as "/api/live/ws". */
export function wsUrl(path: string): URL {
  const u = new URL(API_BASE + path, location.href);
  u.protocol = u.protocol.replace("http", "ws");
  return u;
}
