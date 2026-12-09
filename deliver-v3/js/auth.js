// Worker-owned admin auth. The Worker verifies the password (PBKDF2) and issues
// an opaque, server-revocable session token. No Supabase, no Cloudflare Access.
import { config } from "./config.js";

const KEY = "boztik-deliver-session-v3";
const listeners = new Set();

function read() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "null");
    if (!s?.token || !s.expires_at || Date.parse(s.expires_at) <= Date.now()) return null;
    return s;
  } catch { return null; }
}
function notify() { const s = read(); listeners.forEach(cb => { try { cb(s); } catch (e) { console.error(e); } }); }

export const authToken = () => read()?.token || null;
export const authHeaders = () => (authToken() ? { Authorization: `Bearer ${authToken()}` } : {});

/** Drops the local session (used on sign-out and whenever the Worker says 401). */
export function clearLocalSession() { localStorage.removeItem(KEY); notify(); }

export async function getSession() {
  const s = read();
  if (!s) { localStorage.removeItem(KEY); return null; }
  return { ...s, user: { email: s.email } };
}

export async function signIn(code, password = null) {
  let response;
  try {
    response = await fetch(`${config.apiBaseUrl}/api/auth/login`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(password === null ? { code: String(code || "").replace(/\s/g, "") } : { username: String(code || "").trim(), password })
    });
  } catch { throw new Error("Could not reach the Boztik Deliver server. Check your connection and try again."); }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.token) {
    throw new Error(response.status === 429
      ? "Too many failed attempts. Please wait a few minutes and try again."
      : data?.error || "Sign-in failed.");
  }
  localStorage.setItem(KEY, JSON.stringify({ token: data.token, email: data.user?.email || "admin", expires_at: data.expires_at }));
  notify();
  return getSession();
}

/** Interpret the sign-in mode response. A 404 means the deployed Worker predates
 * the TOTP mode endpoint, so its compatible login flow is the legacy password
 * flow. Other failures must fail closed rather than displaying an unverified
 * authenticator prompt.
 */
export function resolveLoginModeResponse(status, data) {
  if (status === 404) return "password";
  if (status < 200 || status >= 300 || !["password", "totp"].includes(data?.method)) {
    throw new Error("Could not load sign-in configuration.");
  }
  return data.method;
}

export async function getLoginMode() {
  const response = await fetch(`${config.apiBaseUrl}/api/auth/totp/mode`);
  const data = await response.json().catch(() => null);
  return resolveLoginModeResponse(response.status, data);
}

export async function signInWithRecoveryCode(recoveryCode) {
  let response;
  try {
    response = await fetch(`${config.apiBaseUrl}/api/auth/totp/recovery-login`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recovery_code: String(recoveryCode || "").trim() })
    });
  } catch { throw new Error("Could not reach the Boztik Deliver server. Check your connection and try again."); }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.token) throw new Error(response.status === 429 ? "Too many failed attempts. Please wait a few minutes and try again." : data?.error || "Sign-in failed.");
  localStorage.setItem(KEY, JSON.stringify({ token: data.token, email: data.user?.email || "admin", expires_at: data.expires_at }));
  notify();
  return getSession();
}

export async function signOut() {
  const headers = authHeaders();
  localStorage.removeItem(KEY);
  try { await fetch(`${config.apiBaseUrl}/api/auth/logout`, { method: "POST", headers }); } catch { /* server session expires on its own */ }
  notify();
}

export function onAuthChange(callback) {
  listeners.add(callback);
  // Sign-in/out in another tab.
  const onStorage = event => { if (event.key === KEY) callback(read()); };
  window.addEventListener("storage", onStorage);
  return { data: { subscription: { unsubscribe() { listeners.delete(callback); window.removeEventListener("storage", onStorage); } } } };
}

/** Validates the current session with the Worker and applies sliding renewal if extended. */
export async function refreshSession() {
  const s = read();
  if (!s) return null;
  try {
    const response = await fetch(`${config.apiBaseUrl}/api/auth/me`, { headers: authHeaders() });
    if (response.status === 401) { clearLocalSession(); return null; }
    const data = await response.json().catch(() => null);
    if (response.ok && data?.expires_at && data.expires_at !== s.expires_at) {
      localStorage.setItem(KEY, JSON.stringify({ ...s, expires_at: data.expires_at }));
    }
    return getSession();
  } catch {
    return getSession();
  }
}

async function authPost(path, body) {
  let response;
  try {
    response = await fetch(`${config.apiBaseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify(body ?? {}),
    });
  } catch {
    throw new Error("Could not reach the Boztik Deliver server. Check your connection and try again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error || `Request failed (HTTP ${response.status}).`);
    error.status = response.status;
    error.code = data?.code;
    throw error;
  }
  return data ?? {};
}

export const requestPasswordReset = email => authPost("/api/auth/forgot-password", { email });

export async function validateResetToken(token) {
  let data;
  try {
    data = await authPost("/api/auth/reset-password/validate", { token });
  } catch (error) {
    if (error?.status === 400) error.code = "invalid_reset_token";
    throw error;
  }
  if (!data?.valid) {
    const error = new Error(data?.error || "This recovery link is invalid or has expired.");
    error.status = 400;
    error.code = "invalid_reset_token";
    throw error;
  }
  return true;
}

export const confirmPasswordReset = (token, password) => authPost("/api/auth/reset-password", { token, password });
export const recoverWithBackupCode = (code, password) => authPost("/api/auth/backup-recovery", { code, password });
export const regenerateBackupCode = () => authPost("/api/auth/backup-code/regenerate", {});
export const beginTotpEnrollment = () => authPost("/api/auth/totp/enrollment", {});
export const confirmTotpEnrollment = code => authPost("/api/auth/totp/enrollment/confirm", { code });
export const getTotpStatus = async () => {
  const response = await fetch(`${config.apiBaseUrl}/api/auth/totp/status`, { headers: authHeaders() });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || "Could not load two-factor sign-in status.");
  return data;
};

export async function getBackupCodeStatus() {
  const response = await fetch(`${config.apiBaseUrl}/api/auth/backup-code`, { headers: authHeaders() });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || "Could not load backup code status.");
  return data;
}
