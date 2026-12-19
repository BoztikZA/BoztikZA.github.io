import assert from "node:assert/strict";
// @ts-ignore plain browser module
import { normalizeApprovalNote, weeklyActions } from "../../../deliver-v3/js/spotlight-v2-manager.js";
const t = (n: string, f: () => void) => { f(); console.log("  ok  " + n); };
t("draft without approval: edit, approval, cancel only", () => assert.deepEqual(weeklyActions({ status: "draft", applicant_approved_at: null }), ["edit", "approval", "cancel"]));
t("approved draft can schedule and publish", () => assert.deepEqual(weeklyActions({ status: "draft", applicant_approved_at: 1 }), ["edit", "schedule", "publish", "cancel"]));
t("published can only be cancelled", () => assert.deepEqual(weeklyActions({ status: "published", applicant_approved_at: 1 }), ["cancel"]));
t("archived/cancelled offer nothing", () => { assert.deepEqual(weeklyActions({ status: "archived" }), []); assert.deepEqual(weeklyActions({ status: "cancelled" }), []); });
 t("approval notes are trimmed, capped, and cannot be blank", () => {
  assert.equal(normalizeApprovalNote("  Email approval on 19 Dec 2026  "), "Email approval on 19 Dec 2026");
  assert.equal(normalizeApprovalNote("   "), "");
  assert.equal(normalizeApprovalNote(null), "");
  assert.equal(normalizeApprovalNote("x".repeat(600)).length, 500);
});
console.log("5 spotlight v2 admin UI tests passed");
