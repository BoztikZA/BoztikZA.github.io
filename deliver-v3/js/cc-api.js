// Small authenticated client for the Command Centre 2.0 modules. Uses the existing Bearer session only.
import { config } from "./config.js";
import { authHeaders, clearLocalSession } from "./auth.js";

export class CcError extends Error {
  constructor(message, status = 0) { super(message); this.name = "CcError"; this.status = status; }
  /** The route does not exist: the deployed Worker is older than this dashboard. */
  get needsWorkerUpdate() { return this.status === 404; }
}

export async function ccApi(path, { method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(`${config.apiBaseUrl}/api/admin/${path}`, {
      method, cache: "no-store",
      headers: { ...authHeaders(), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw new CcError("Could not reach the server. Check your connection and try again."); }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) clearLocalSession(); // expired or revoked: the dashboard returns to sign-in
    throw new CcError(data?.message || data?.error || `Request failed (HTTP ${response.status}).`, response.status);
  }
  return data ?? {};
}

/** Tiny DOM builder. Remote values only ever become text nodes or attributes, never HTML. */
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

/** Runs `fn` whenever the signed-in dashboard becomes visible (first load and every sign-in). */
export function onDashboardShown(fn) {
  const view = document.getElementById("dash-main-view");
  if (!view) return;
  let visible = false;
  const check = () => { const now = !view.hidden; if (now && !visible) fn(); visible = now; };
  new MutationObserver(check).observe(view, { attributes: true, attributeFilter: ["hidden"] });
  check();
}
export const dashboardVisible = () => document.getElementById("dash-main-view")?.hidden === false;

/** Opens a Command Centre section exactly as if its sidebar button had been pressed. */
export const openSection = (name) => document.getElementById(`tab-${name}`)?.click();
