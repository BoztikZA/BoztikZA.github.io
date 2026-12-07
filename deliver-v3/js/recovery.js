import {
  confirmPasswordReset,
  getBackupCodeStatus,
  getSession,
  onAuthChange,
  recoverWithBackupCode,
  refreshSession,
  regenerateBackupCode,
  requestPasswordReset,
  validateResetToken,
} from "./auth.js";
import { classifyResetValidationError } from "./recovery-ui-state.mjs";

const $ = (id) => document.getElementById(id);

const PANELS = [
  "dash-login-form",
  "dash-forgot-form",
  "dash-forgot-sent",
  "dash-reset-form",
  "dash-reset-invalid",
  "dash-reset-validation-failed",
  "dash-backup-form",
  "dash-reset-success",
];

function showPanel(activeId) {
  for (const id of PANELS) {
    const el = $(id);
    if (el) el.hidden = id !== activeId;
  }
}

function showError(id, msg) {
  const el = $(id);
  if (!el) return;
  el.textContent = msg || "";
  el.hidden = !msg;
}

let activeResetToken = "";

async function initRecoveryFlow() {
  const rawHash = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : "";
  const hashParams = new URLSearchParams(rawHash);
  const token = (hashParams.get("reset_token") || "").trim();
  if (token) {
    activeResetToken = token;
    // Remove token from URL fragment immediately before making any API requests.
    hashParams.delete("reset_token");
    const nextHash = hashParams.toString() ? `#${hashParams.toString()}` : "";
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}${nextHash}`);

    await validateActiveResetToken();
    return;
  }

  // Validate/refresh existing session on page load.
  await refreshSession();
}

async function validateActiveResetToken() {
  const retryButton = $("dash-reset-validation-retry");
  if (retryButton) {
    retryButton.disabled = true;
    retryButton.textContent = "Checking…";
  }

  showError("dash-reset-validation-error", "");
  try {
    await validateResetToken(activeResetToken);
    showPanel("dash-reset-form");
    $("dash-reset-password")?.focus();
  } catch (error) {
    const result = classifyResetValidationError(error);
    if (result.kind === "invalid") {
      showPanel("dash-reset-invalid");
    } else {
      showPanel("dash-reset-validation-failed");
      showError("dash-reset-validation-error", result.message);
    }
  } finally {
    if (retryButton) {
      retryButton.disabled = false;
      retryButton.textContent = "Try again";
    }
  }
}

function wireEvents() {
  $("dash-forgot-link")?.addEventListener("click", () => {
    showError("dash-forgot-error", "");
    showPanel("dash-forgot-form");
    $("dash-forgot-email")?.focus();
  });

  $("dash-backup-link")?.addEventListener("click", () => {
    showError("dash-backup-error", "");
    showPanel("dash-backup-form");
    $("dash-backup-code")?.focus();
  });

  $("dash-forgot-to-backup")?.addEventListener("click", () => {
    showError("dash-backup-error", "");
    showPanel("dash-backup-form");
    $("dash-backup-code")?.focus();
  });

  $("dash-invalid-retry")?.addEventListener("click", () => {
    showError("dash-forgot-error", "");
    showPanel("dash-forgot-form");
    $("dash-forgot-email")?.focus();
  });

  $("dash-reset-validation-retry")?.addEventListener("click", () => {
    void validateActiveResetToken();
  });

  document.querySelectorAll(".dash-back-signin").forEach((btn) => {
    btn.addEventListener("click", () => {
      showError("dash-login-error", "");
      showPanel("dash-login-form");
      $("dash-email")?.focus();
    });
  });

  $("dash-forgot-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("dash-forgot-btn");
    const email = ($("dash-forgot-email")?.value || "").trim();
    showError("dash-forgot-error", "");
    if (!email) return showError("dash-forgot-error", "Enter your recovery email address.");
    btn.disabled = true;
    btn.textContent = "Sending…";
    try {
      await requestPasswordReset(email);
      showPanel("dash-forgot-sent");
    } catch (err) {
      showError("dash-forgot-error", err?.message || "Could not send recovery email.");
    } finally {
      btn.disabled = false;
      btn.textContent = "Send recovery link";
    }
  });

  $("dash-reset-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("dash-reset-btn");
    const password = $("dash-reset-password")?.value || "";
    const confirm = $("dash-reset-confirm")?.value || "";
    showError("dash-reset-error", "");
    if (password.length < 10) return showError("dash-reset-error", "Password must be at least 10 characters.");
    if (password !== confirm) return showError("dash-reset-error", "Passwords do not match.");
    btn.disabled = true;
    btn.textContent = "Updating…";
    try {
      await confirmPasswordReset(activeResetToken, password);
      activeResetToken = "";
      showPanel("dash-reset-success");
    } catch (err) {
      showError("dash-reset-error", err?.message || "Could not reset password.");
    } finally {
      btn.disabled = false;
      btn.textContent = "Set new password";
    }
  });

  $("dash-backup-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("dash-backup-btn");
    const code = ($("dash-backup-code")?.value || "").trim();
    const password = $("dash-backup-password")?.value || "";
    const confirm = $("dash-backup-confirm")?.value || "";
    showError("dash-backup-error", "");
    if (!code) return showError("dash-backup-error", "Enter your backup recovery code.");
    if (password.length < 10) return showError("dash-backup-error", "Password must be at least 10 characters.");
    if (password !== confirm) return showError("dash-backup-error", "Passwords do not match.");
    btn.disabled = true;
    btn.textContent = "Resetting…";
    try {
      await recoverWithBackupCode(code, password);
      showPanel("dash-reset-success");
    } catch (err) {
      showError("dash-backup-error", err?.message || "Invalid or already used backup recovery code.");
    } finally {
      btn.disabled = false;
      btn.textContent = "Reset password with backup code";
    }
  });
}

function ensureSecurityPanel(session) {
  const existing = $("dash-backup-security-panel");
  if (!session) {
    if (existing) existing.remove();
    return;
  }
  if (existing) return;

  const anchor = $("dash-logout-link")?.parentElement;
  if (!anchor) return;

  const btn = document.createElement("button");
  btn.id = "dash-backup-security-panel";
  btn.type = "button";
  btn.className = "dash-btn ghost";
  btn.style.cssText = "font-size:12px;padding:6px 10px;border-color:#2a303b;color:#8eff3d;";
  btn.textContent = "Backup Code";
  btn.addEventListener("click", openBackupCodeModal);
  anchor.insertBefore(btn, $("dash-logout-link"));
}

async function openBackupCodeModal() {
  let modal = $("dash-backup-modal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "dash-backup-modal";
    modal.style.cssText = "position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.75);display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto;";
    modal.innerHTML = `
      <div style="width:100%;max-width:520px;max-height:90vh;overflow:auto;background:#121418;border:1px solid #242830;border-radius:14px;padding:24px;color:#f3f4f6;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <h2 style="margin:0;font-size:18px;color:#fff;">Backup Recovery Codes</h2>
          <button type="button" id="dash-backup-modal-close" class="dash-btn ghost" style="padding:4px 10px;">Close</button>
        </div>
        <p id="dash-backup-modal-status" style="font-size:14px;color:#9ca3af;margin:0 0 16px;">Checking status…</p>
        <div id="dash-backup-modal-code-box" hidden style="margin:0 0 16px;padding:14px;background:#0a0b0d;border:1px solid #8eff3d;border-radius:8px;">
          <div style="font-size:12px;color:#8eff3d;margin-bottom:8px;font-weight:600;">SAVE ALL 10 CODES NOW. Each code works once. They will not be shown again.</div>
          <pre id="dash-backup-modal-codes" style="white-space:pre-wrap;font:13px/1.8 ui-monospace,monospace;color:#fff;overflow-wrap:anywhere;margin:0 0 12px;"></pre>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" id="dash-backup-modal-copy" class="dash-btn ghost" style="font-size:12px;padding:6px 10px;">Copy all codes</button>
            <button type="button" id="dash-backup-modal-download" class="dash-btn ghost" style="font-size:12px;padding:6px 10px;">Download .txt</button>
          </div>
        </div>
        <button type="button" id="dash-backup-modal-regen" class="dash-btn primary" style="width:100%;">Generate 10 New Backup Codes</button>
      </div>
    `;
    document.body.appendChild(modal);
    $("dash-backup-modal-close")?.addEventListener("click", () => { modal.hidden = true; });
    $("dash-backup-modal-copy")?.addEventListener("click", async () => {
      const text = $("dash-backup-modal-codes")?.textContent || "";
      try {
        await navigator.clipboard.writeText(text);
        $("dash-backup-modal-copy").textContent = "Copied!";
      } catch {
        $("dash-backup-modal-copy").textContent = "Select and copy the codes";
      }
    });
    $("dash-backup-modal-download")?.addEventListener("click", () => {
      const text = $("dash-backup-modal-codes")?.textContent || "";
      if (!text) return;
      const blob = new Blob([`Boztik Command Centre backup recovery codes\\nGenerated: ${new Date().toISOString()}\\n\\n${text}\\n\\nKeep this file private and offline. Each code can be used once.\\n`], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "boztik-command-centre-backup-codes.txt";
      link.click();
      URL.revokeObjectURL(url);
    });
    $("dash-backup-modal-regen")?.addEventListener("click", async () => {
      const regenBtn = $("dash-backup-modal-regen");
      regenBtn.disabled = true;
      regenBtn.textContent = "Generating…";
      try {
        const res = await regenerateBackupCode();
        if (!Array.isArray(res.codes) || res.codes.length !== 10) throw new Error("The server did not return the complete set of 10 codes. Please check status before trying again.");
        $("dash-backup-modal-codes").textContent = res.codes.join("\\n");
        $("dash-backup-modal-code-box").hidden = false;
        $("dash-backup-modal-status").textContent = "10 new single-use codes are active. All previous unused codes have been invalidated. Save or download this set before closing.";
      } catch (err) {
        $("dash-backup-modal-status").textContent = err?.message || "Failed to generate backup codes.";
      } finally {
        regenBtn.disabled = false;
        regenBtn.textContent = "Generate 10 New Backup Codes";
      }
    });
  }
  modal.hidden = false;
  $("dash-backup-modal-code-box").hidden = true;
  $("dash-backup-modal-codes").textContent = "";
  try {
    const status = await getBackupCodeStatus();
    $("dash-backup-modal-status").textContent = status.active_count > 0
      ? `${status.active_count} unused backup code(s) are active (created ${new Date(status.created_at).toLocaleString()}). Generating a new set will invalidate every unused code in the current set.`
      : "No active backup codes are configured. Generate a set of 10 and store them securely offline.";
  } catch (err) {
    $("dash-backup-modal-status").textContent = err?.message || "Could not load backup code status.";
  }
}

wireEvents();
initRecoveryFlow();
getSession().then(ensureSecurityPanel);
onAuthChange(ensureSecurityPanel);
