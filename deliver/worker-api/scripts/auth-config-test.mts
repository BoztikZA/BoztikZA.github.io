import assert from "node:assert/strict";
import { boundedIntegerSetting, loginFailureLimit, sessionLifetimeHours } from "../src/lib/auth.ts";

const env = (values: Record<string, string | undefined>) => values as never;

assert.equal(boundedIntegerSetting(undefined, 8, 1, 100), 8);
assert.equal(boundedIntegerSetting("", 8, 1, 100), 8);
assert.equal(boundedIntegerSetting("not-a-number", 8, 1, 100), 8);
assert.equal(boundedIntegerSetting("8.5", 8, 1, 100), 8);
assert.equal(boundedIntegerSetting("9007199254740992", 8, 1, 100), 8);
assert.equal(boundedIntegerSetting("-4", 8, 1, 100), 1);
assert.equal(boundedIntegerSetting("999", 8, 1, 100), 100);
assert.equal(boundedIntegerSetting("12", 8, 1, 100), 12);

assert.equal(sessionLifetimeHours(env({})), 24);
assert.equal(sessionLifetimeHours(env({ SESSION_HOURS: "48" })), 48);
assert.equal(sessionLifetimeHours(env({ SESSION_HOURS: "0" })), 1);
assert.equal(sessionLifetimeHours(env({ SESSION_HOURS: "999" })), 72);
assert.equal(sessionLifetimeHours(env({ SESSION_HOURS: "broken" })), 24);

assert.equal(loginFailureLimit(env({})), 8);
assert.equal(loginFailureLimit(env({ LOGIN_MAX_FAILURES: "5" })), 5);
assert.equal(loginFailureLimit(env({ LOGIN_MAX_FAILURES: "0" })), 1);
assert.equal(loginFailureLimit(env({ LOGIN_MAX_FAILURES: "broken" })), 8);
assert.equal(loginFailureLimit(env({ LOGIN_MAX_FAILURES: "1000" })), 100);

console.log("Authentication configuration tests passed (18 assertions).");
