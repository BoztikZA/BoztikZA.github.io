import { beginTotpEnrollment, confirmTotpEnrollment, getSession, getTotpStatus, onAuthChange } from "./auth.js";

const $ = (id) => document.getElementById(id);

function close() { const modal = $("dash-totp-modal"); if (modal) modal.remove(); }

function saveCodes(codes) {
  const text = `Boztik Command Centre recovery codes\nGenerated: ${new Date().toISOString()}\n\n${codes.join("\n")}\n\nKeep offline. Each code works once.\n`;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  link.download = "boztik-command-centre-recovery-codes.txt";
  link.click();
  URL.revokeObjectURL(link.href);
}

async function openEnrollment() {
  const enrollment = await beginTotpEnrollment();
  const modal = document.createElement("div");
  modal.id = "dash-totp-modal";
  modal.style.cssText = "position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.78);display:flex;align-items:center;justify-content:center;padding:16px;";
  modal.innerHTML = `<section style="width:min(100%,540px);max-height:92vh;overflow:auto;background:#121418;border:1px solid #2a303b;border-radius:14px;padding:24px;color:#f3f4f6;">
    <h2 style="margin:0 0 10px">Set up Google Authenticator</h2>
    <p style="color:#cbd5e1;line-height:1.5">In Google Authenticator, tap <strong>+</strong> → <strong>Scan a QR code</strong>, then scan this code. It is generated in this browser and expires in ten minutes.</p>
    <div id="dash-totp-qr" style="display:flex;justify-content:center;background:#fff;padding:14px;border-radius:10px;margin:16px 0"></div>
    <details><summary>Can’t scan it? Enter setup key manually</summary><code style="display:block;word-break:break-all;padding:10px;margin-top:8px;background:#0a0b0d">${enrollment.secret}</code><p style="color:#cbd5e1">Account: your Command Centre email · Time based · 6 digits</p></details>
    <form id="dash-totp-confirm" style="margin-top:18px"><label for="dash-totp-code">Enter the current six-digit code</label><input id="dash-totp-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required style="display:block;width:100%;box-sizing:border-box;margin:8px 0 10px"><button class="dash-btn primary" style="width:100%">Confirm and activate</button><p id="dash-totp-error" class="dash-login-error" hidden role="alert"></p></form>
    <button id="dash-totp-close" class="dash-btn ghost" style="width:100%;margin-top:10px">Cancel</button>
  </section>`;
  document.body.appendChild(modal);
  const holder = $("dash-totp-qr");
  // qrcode-generator is a client-side encoder. It receives the URI only in this page.
  if (typeof window.qrcode !== "function") throw new Error("The local QR encoder did not load. Use the setup key instead.");
  const qr = window.qrcode(0, "M"); qr.addData(enrollment.otpauth_uri); qr.make(); holder.innerHTML = qr.createSvgTag({ scalable: true, margin: 2, cellSize: 4 });
  $("dash-totp-close")?.addEventListener("click", close);
  $("dash-totp-confirm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = $("dash-totp-error"); error.hidden = true;
    try {
      const result = await confirmTotpEnrollment($("dash-totp-code").value);
      if (!Array.isArray(result.codes) || result.codes.length !== 10) throw new Error("The server did not provide all recovery codes.");
      holder.parentElement.innerHTML = `<h2>Two-factor sign-in is active</h2><p style="color:#cbd5e1">Download and store these ten recovery codes offline. They are displayed only now.</p><pre style="white-space:pre-wrap;background:#0a0b0d;padding:12px">${result.codes.join("\n")}</pre><button id="dash-totp-download" class="dash-btn primary" style="width:100%">Download recovery codes</button><button id="dash-totp-finish" class="dash-btn ghost" style="width:100%;margin-top:10px">Done</button>`;
      $("dash-totp-download")?.addEventListener("click", () => saveCodes(result.codes));
      $("dash-totp-finish")?.addEventListener("click", close);
    } catch (err) { error.textContent = err?.message || "Could not confirm the code."; error.hidden = false; }
  });
}

async function addEnrollmentButton() {
  if (!await getSession()) return;
  const status = await getTotpStatus();
  if (status.enrolled || $("dash-totp-setup")) return;
  const anchor = $("dash-logout-link")?.parentElement;
  if (!anchor) return;
  const button = document.createElement("button");
  button.id = "dash-totp-setup"; button.type = "button"; button.className = "dash-btn ghost";
  button.style.cssText = "font-size:12px;padding:6px 10px;border-color:#2a303b;color:#8eff3d;"; button.textContent = "Set up Authenticator";
  button.addEventListener("click", () => { void openEnrollment().catch((err) => alert(err?.message || "Could not start enrollment.")); });
  anchor.insertBefore(button, $("dash-logout-link"));
}

void addEnrollmentButton();
onAuthChange(() => { void addEnrollmentButton(); });
