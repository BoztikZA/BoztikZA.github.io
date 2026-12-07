import assert from "node:assert/strict";
import {
  classifyResetValidationError,
  resolveInitialDashboardState,
} from "../../../deliver-v3/js/recovery-ui-state.mjs";

{
  let hash = "#reset_token=private-token-value";
  let resolveSession;
  const sessionPromise = new Promise((resolve) => {
    resolveSession = resolve;
  });
  const callOrder = [];

  const statePromise = resolveInitialDashboardState(
    () => {
      callOrder.push("session");
      return sessionPromise;
    },
    () => {
      callOrder.push("hash");
      return hash;
    },
  );

  assert.deepEqual(callOrder, ["hash", "session"], "the reset fragment must be inspected synchronously before session resolution");
  hash = "";
  resolveSession({ token: "existing-local-session" });

  const state = await statePromise;
  assert.equal(state.showDashboard, false, "an existing session must not override a reset link after its fragment is removed");
}

{
  const state = await resolveInitialDashboardState(
    async () => ({ token: "existing-local-session" }),
    () => "",
  );
  assert.equal(state.showDashboard, true, "existing dashboard behavior must remain when there is no reset link");
}

assert.equal(classifyResetValidationError({ status: 400 }).kind, "invalid");
assert.equal(classifyResetValidationError({ status: 503 }).kind, "server");
assert.equal(classifyResetValidationError(new Error("network")).kind, "network");
console.log("Auth recovery UI regression tests passed.");
