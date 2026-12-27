import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const sourcePath = new URL("../../../learning/js/core.js", import.meta.url);
let source = readFileSync(sourcePath, "utf8");
source = source.replace('import { API_BASE, SITE_ORIGIN } from "./config.js";', 'const API_BASE = "https://api.example.test"; const SITE_ORIGIN = "https://www.example.test";');
source = source.replace(/\bexport\s+(?=(?:async\s+)?(?:function|class|const|let)\b)/g, "");
source = source.replace('window.addEventListener("bzl:session-lost", () => { toast("That private link is no longer valid. Use your recovery code from the dashboard page."); });', "");
source += "\nglobalThis.__learningTest = { api, session, ApiError };";

const values = new Map();
const listeners = new Map();
const localStorage = {
  getItem(key) { return values.has(key) ? values.get(key) : null; },
  setItem(key, value) { values.set(key, String(value)); },
  removeItem(key) { values.delete(key); },
};
const window = {
  addEventListener(type, listener) { listeners.set(type, [...(listeners.get(type) ?? []), listener]); },
  dispatchEvent(event) { for (const listener of listeners.get(event.type) ?? []) listener(event); return true; },
};
class TestCustomEvent { constructor(type) { this.type = type; } }
const context = { localStorage, window, CustomEvent: TestCustomEvent, fetch: null, URL, Response, console, setTimeout, clearTimeout };
vm.runInNewContext(source, context, { filename: "learning/js/core.js" });
const { api, session, ApiError } = context.__learningTest;
let lostEvents = 0;
window.addEventListener("bzl:session-lost", () => { lostEvents++; });
const invalidResponse = () => Response.json({ code: "invalid_session", error: "Invalid session" }, { status: 401 });
const expectApiError = async (promise, status) => {
  await assert.rejects(promise, (error) => error.status === status);
};

console.log("Boztik Learning client session handling");

session.set({ token: "existing-learner-token", ref: "LN-TEST0001", name: "Test Learner" });
let publicRequest;
context.fetch = async (_url, options) => { publicRequest = options; return invalidResponse(); };
await expectApiError(api("GET", "premium/catalogue", undefined, { auth: false }), 401);
assert.equal(session.get().token, "existing-learner-token", "public API errors must preserve an existing learner session");
assert.equal(lostEvents, 0, "public API errors must not dispatch session-lost");
assert.equal(publicRequest.headers.Authorization, undefined, "public requests must not send the learner token");
console.log("  ok  public invalid_session response preserves the saved learner session");

session.set({ token: "valid-learner-token", ref: "LN-TEST0002", name: "Test Learner" });
let authenticatedRequest;
context.fetch = async (_url, options) => { authenticatedRequest = options; return invalidResponse(); };
await expectApiError(api("GET", "me"), 401);
assert.equal(authenticatedRequest.headers.Authorization, "Bearer valid-learner-token");
assert.equal(session.get(), null, "an invalid authenticated token must be cleared");
assert.equal(lostEvents, 1, "an invalid authenticated token must dispatch session-lost exactly once");
console.log("  ok  authenticated invalid_session response clears the invalid token");

session.clear();
context.fetch = async () => invalidResponse();
await expectApiError(api("GET", "me"), 401);
assert.equal(session.get(), null);
assert.equal(lostEvents, 1, "a tokenless request must not dispatch session-lost");
console.log("  ok  tokenless invalid_session response does not dispatch session-lost");

session.set({ token: "still-valid-token", ref: "LN-TEST0003", name: "Test Learner" });
context.fetch = async () => Response.json({ ok: true });
const success = await api("GET", "config", undefined, { auth: false });
assert.equal(success.ok, true);
assert.equal(session.get().token, "still-valid-token");
console.log("  ok  successful public responses preserve session and response parsing");

context.fetch = async () => Response.json({ code: "server_error", error: "Unavailable" }, { status: 500 });
await expectApiError(api("GET", "me"), 500);
assert.equal(session.get().token, "still-valid-token", "non-session API errors must not clear the learner token");
assert.equal(lostEvents, 1);
assert.ok(ApiError);
console.log("  ok  non-session API errors retain existing error handling and learner session");

console.log("\nlearning-client-session: 5 checks passed");
