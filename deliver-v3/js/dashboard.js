// Boztik Deliver — Command Centre
// Drives the tabbed dashboard (Overview / Create / Deliveries / Analytics),
// including the Photoshop Battles delivery type. Talks to the Boztik Deliver Worker only
// through auth.js / api.js / shared.js — no direct network calls here.

import { getLoginMode, getSession, signIn, signInWithRecoveryCode, signOut, onAuthChange } from "./auth.js";
import { resolveInitialDashboardState } from "./recovery-ui-state.mjs";
import {
  listDeliveries,
  createDelivery,
  updateDelivery,
  deleteDelivery,
  duplicateDelivery,
  fetchRedditMetadata,
  fetchStorageUsage,
  cleanExpiredDeliveries,
  reconcileStorage,
  DELIVERY_SOURCES
} from "./api.js?v=deliver-list-2";
import { config } from "./config.js";
import {
  escapeHtml,
  formatBytes,
  formatDate,
  countdown,
  deliveryId,
  deliveryLink,
  isValidFile
} from "./shared.js";
import { getImageDimensions } from "./fileinfo.js";
import { loadInsights, openDeliveryAnalytics } from "./insights.js";
import { initCommandCentre, refreshCommandCentre, refreshAnalyticsExtras, formatRate } from "./command-centre.js?v=an10";
import { StorageLimitError, readStorageUsage, monitorLevel, storageLimitBytes, storageLimitLabel, usagePercent } from "./storage-guard.js";
import { ANIMATION_CATALOG, getAnimation } from "./animations/registry.js";
import { createDeliveryReactionController } from "./animations/reactions.js";

const $ = id => document.getElementById(id);

/* =========================================================
   ELEMENTS
========================================================= */

const els = {
  logoutLink: $("dash-logout-link"),

  loginView: $("dash-login-view"),
  loginForm: $("dash-login-form"),
  code: $("dash-code"),
  legacyFields: $("dash-legacy-fields"),
  totpField: $("dash-totp-field"),
  email: $("dash-email"),
  password: $("dash-password"),
  recoveryForm: $("dash-recovery-form"),
  recoveryCode: $("dash-recovery-code"),
  loginBtn: $("dash-login-btn"),
  loginError: $("dash-login-error"),

  mainView: $("dash-main-view"),
  refreshBtn: $("dash-refresh"),

  tabButtons: Array.from(document.querySelectorAll(".dash-tab[data-tab]")),
  panels: Array.from(document.querySelectorAll(".dash-tab-panel[data-panel]")),
  goTabButtons: Array.from(document.querySelectorAll("[data-go-tab]")),

  overviewCreateBtn: $("dash-overview-create"),
  statActive: $("stat-active"),
  statMonthlyViews: $("stat-monthly-views"),
  statMonthlyDownloads: $("stat-monthly-downloads"),
  statLifetimeViews: $("stat-lifetime-views"),
  statLifetimeDownloads: $("stat-lifetime-downloads"),
  statExpiringSoon: $("stat-expiring-soon"),
  statViewRate: $("stat-view-rate"),
  overviewRecent: $("overview-recent-deliveries"),
  activityStatus: $("dash-activity-status"),
  overviewActivity: $("overview-activity-list"),
  usagePanel: $("dash-usage-panel"),
  usageStatus: $("dash-usage-status"),
  usageBody: $("dash-usage-body"),

  storageMonitor: $("dash-storage-monitor"),
  smTitle: $("dash-sm-title"),
  smFill: $("dash-sm-fill"),
  smLine: $("dash-sm-line"),
  smMeta: $("dash-sm-meta"),
  actionCards: Array.from(document.querySelectorAll(".dash-action-card[data-create-source]")),

  createForm: $("dash-create-form"),
  sourceOptions: Array.from(document.querySelectorAll(".dash-source-option[data-source]")),
  sourceInput: $("dash-source"),
  photoshopNotice: $("dash-photoshop-battles-notice"),
  clientFieldsNote: $("dash-client-fields-note"),
  clientName: $("dash-client-name"),
  projectName: $("dash-project-name"),
  redditFields: $("dash-reddit-fields"),
  redditUrl: $("dash-reddit-url"),
  notes: $("dash-notes"),

  // Reddit Source (Optional) — independent "original post" attribution,
  // available on every delivery type. Not to be confused with
  // `redditFields`/`redditUrl` above, which is the PhotoshopBattles-only
  // reference-link note field.
  redditSourceUrl: $("dash-reddit-source-url"),
  redditSourceFetchBtn: $("dash-reddit-source-fetch"),
  redditSourceStatus: $("dash-reddit-source-status"),
  redditSourcePreview: $("dash-reddit-source-preview"),
  redditSourceSub: $("dash-reddit-source-sub"),
  redditSourceTitle: $("dash-reddit-source-title"),
  redditSourceAuthor: $("dash-reddit-source-author"),
  redditSourceLink: $("dash-reddit-source-link"),
  redditSourceClearBtn: $("dash-reddit-source-clear"),
  uploadZone: $("dash-upload-zone"),
  fileInput: $("dash-file"),
  fileList: $("dash-file-list"),
  fileRowTemplate: $("dash-file-row-template"),
  fileSummary: $("dash-file-summary"),
  battleImagePreview: $("dash-battle-image-preview"),
  battleImagePreviewFrame: $("dash-battle-image-preview-frame"),
  battleImagePreviewImg: $("dash-battle-image-preview-img"),
  expirySelect: $("dash-expiry"),
  battleExpiryNote: $("dash-battle-expiry-note"),
  animationSection: $("dash-animation-section"),
  animation: $("dash-animation"),
  animationSound: $("dash-animation-sound"),
  animationPreviewBtn: $("dash-animation-preview"),
  createSubmit: $("dash-create-submit"),
  createSubmitLabel: $("dash-create-submit-label"),
  createSubmitSpinner: $("dash-create-submit-spinner"),
  createError: $("dash-create-error"),

  deliveriesRefresh: $("dash-deliveries-refresh"),
  deliveriesCreate: $("dash-deliveries-create"),
  deliverySearch: $("dash-delivery-search"),
  sourceFilter: $("dash-delivery-source-filter"),
  statusFilter: $("dash-delivery-status-filter"),
  sortSelect: $("dash-delivery-sort"),
  insightsBody: $("dash-insights-body"),
  deliveryCount: $("dash-delivery-count"),
  deliveryList: $("dash-delivery-list"),

  analyticsMonthlyViews: $("analytics-monthly-views"),
  analyticsMonthlyDownloads: $("analytics-monthly-downloads"),
  analyticsLifetimeViews: $("analytics-lifetime-views"),
  analyticsLifetimeDownloads: $("analytics-lifetime-downloads"),
  battleMonthlyViews: $("battle-monthly-views"),
  battleLifetimeViews: $("battle-lifetime-views"),
  battleMonthlyDownloads: $("battle-monthly-downloads"),
  battleLifetimeDownloads: $("battle-lifetime-downloads"),
  analyticsMonthLabel: $("dash-analytics-month-label"),
  analyticsTableBody: $("dash-analytics-table-body"),

  loadingOverlay: $("dash-loading-overlay"),
  loadingTitle: $("dash-loading-title"),
  loadingMessage: $("dash-loading-message"),

  successModal: $("dash-success-modal"),
  successClose: $("dash-success-close"),
  successMessage: $("dash-success-message"),
  successNormalUrl: $("dash-success-normal-url"),
  successUrl: $("dash-success-url"),
  successCopy: $("dash-success-copy"),
  successBattleUrl: $("dash-success-battle-url"),
  successBattleDirectUrl: $("dash-success-battle-direct-url"),
  successBattleCopy: $("dash-success-battle-copy"),
  successBattleOpen: $("dash-success-battle-open"),
  successDone: $("dash-success-done"),

  animationPreviewModal: $("dash-animation-preview-modal"),
  animationPreviewClose: $("dash-animation-preview-close"),
  animationPreviewTitle: $("dash-animation-preview-title"),
  animationPreviewDescription: $("dash-animation-preview-description"),
  animationPreviewStage: $("dash-animation-preview-stage"),
  animationPreviewReplay: $("dash-animation-preview-replay"),

  editModal: $("dash-edit-modal"),
  editClose: $("dash-edit-close"),
  editForm: $("dash-edit-form"),
  editId: $("dash-edit-id"),
  editClientName: $("dash-edit-client-name"),
  editProjectName: $("dash-edit-project-name"),
  editExpiryChoice: $("dash-edit-expiry-choice"),
  editExpiresAt: $("dash-edit-expires-at"),
  editExpiryCurrent: $("dash-edit-expiry-current"),
  editSource: $("dash-edit-source"),
  editRedditFields: $("dash-edit-reddit-fields"),
  editRedditUrl: $("dash-edit-reddit-url"),
  editNotes: $("dash-edit-notes"),
  editAnimationSection: $("dash-edit-animation-section"),
  editAnimation: $("dash-edit-animation"),
  editAnimationSound: $("dash-edit-animation-sound"),
  editAnimationPreviewBtn: $("dash-edit-animation-preview"),

  editRedditSourceUrl: $("dash-edit-reddit-source-url"),
  editRedditSourceFetchBtn: $("dash-edit-reddit-source-fetch"),
  editRedditSourceStatus: $("dash-edit-reddit-source-status"),
  editRedditSourcePreview: $("dash-edit-reddit-source-preview"),
  editRedditSourceSub: $("dash-edit-reddit-source-sub"),
  editRedditSourceTitle: $("dash-edit-reddit-source-title"),
  editRedditSourceAuthor: $("dash-edit-reddit-source-author"),
  editRedditSourceLink: $("dash-edit-reddit-source-link"),
  editRedditSourceClearBtn: $("dash-edit-reddit-source-clear"),
  editError: $("dash-edit-error"),
  editCancel: $("dash-edit-cancel"),
  editSave: $("dash-edit-save"),

  deleteModal: $("dash-delete-modal"),
  deleteClose: $("dash-delete-close"),
  deleteSummary: $("dash-delete-summary"),
  deleteError: $("dash-delete-error"),
  deleteCancel: $("dash-delete-cancel"),
  deleteConfirm: $("dash-delete-confirm"),

  toast: $("dash-toast"),
  toastIcon: $("dash-toast-icon"),
  toastMessage: $("dash-toast-message")
};

/* =========================================================
   STATE
========================================================= */

let deliveries = [];
let currentTab = "overview";
let editingId = null;
let pendingDeleteId = null;
let createSaving = false;
let editSaving = false;
let deleteWorking = false;
let selectedFiles = [];
let toastTimer = null;

const SOURCE_LABELS = {
  private: "Private Client",
  paid: "Paid Client",
  free: "Free Edit",
  returning: "Returning Client",
  other: "Other",
  reddit: "Reddit",
  photoshop_battles: "PhotoshopBattles"
};

const BATTLE_EXTENSIONS = ["jpg", "jpeg", "png"];

/* =========================================================
   REDDIT SOURCE (OPTIONAL) — "original post" attribution
   Independent of the `source` channel field and of the
   PhotoshopBattles reference-link note (`redditFields`/`redditUrl`
   above). Available on every delivery type. Server-side metadata
   fetch only, via fetchRedditMetadata() — never blocks delivery
   creation/editing on failure; the admin can always save the raw
   URL with no metadata and retry later.

   One controller instance is created for the create form and a
   second for the edit modal so both stay independent, using the
   same behaviour.
========================================================= */

function createRedditSourceController(refs) {
  const {
    urlInput,
    fetchBtn,
    statusEl,
    previewEl,
    subEl,
    titleEl,
    authorEl,
    linkEl,
    clearBtn
  } = refs;

  // The last successfully fetched/loaded metadata for whatever URL is
  // currently in urlInput. Cleared whenever the URL is edited so a stale
  // preview never gets saved against a different link.
  let fetched = null;
  let fetching = false;

  function setStatus(message, tone = "error") {
    if (!statusEl) return;
    if (!message) {
      statusEl.hidden = true;
      statusEl.textContent = "";
      return;
    }
    statusEl.hidden = false;
    statusEl.textContent = message;
    statusEl.dataset.tone = tone;
  }

  function renderPreview() {
    if (!previewEl) return;

    if (!fetched) {
      previewEl.hidden = true;
      return;
    }

    if (subEl) subEl.textContent = fetched.subreddit ? `r/${fetched.subreddit}` : "Reddit";
    if (titleEl) titleEl.textContent = fetched.title || "(title unavailable)";
    if (authorEl) authorEl.textContent = fetched.author ? `Posted by u/${fetched.author}` : "Poster unknown";
    if (linkEl) linkEl.href = fetched.canonicalUrl || fetched.url;

    previewEl.hidden = false;
  }

  function setFetching(state) {
    fetching = state;
    if (fetchBtn) {
      fetchBtn.disabled = state;
      fetchBtn.textContent = state ? "Fetching…" : "Fetch Post Details";
    }
  }

  async function handleFetch() {
    if (fetching) return;

    const raw = urlInput?.value.trim() || "";

    if (!raw) {
      setStatus("Paste a Reddit URL first.");
      return;
    }

    setStatus("");
    setFetching(true);

    try {
      const meta = await fetchRedditMetadata(raw);

      fetched = {
        url: raw,
        canonicalUrl: meta.canonicalUrl || raw,
        subreddit: meta.subreddit || null,
        author: meta.author || null,
        title: meta.title || null
      };

      renderPreview();
      setStatus("");

    } catch (error) {
      fetched = null;
      renderPreview();
      setStatus(
        `${error?.message || "Unable to retrieve Reddit post details."} You can still save the delivery with the source link.`
      );

    } finally {
      setFetching(false);
    }
  }

  function handleClear() {
    fetched = null;
    if (urlInput) urlInput.value = "";
    setStatus("");
    renderPreview();
  }

  // If the admin edits the URL after a successful fetch, the old preview
  // no longer matches — drop it rather than risk saving mismatched data.
  function handleUrlInput() {
    if (fetched && urlInput && urlInput.value.trim() !== fetched.url) {
      fetched = null;
      renderPreview();
    }
    setStatus("");
  }

  function reset() {
    fetched = null;
    if (urlInput) urlInput.value = "";
    setStatus("");
    if (previewEl) previewEl.hidden = true;
  }

  // Loads an existing delivery's reddit_source (or null) into the controls,
  // used when opening the Edit Delivery modal.
  function load(existing) {
    fetched = existing ? { ...existing } : null;
    if (urlInput) urlInput.value = existing?.url || "";
    setStatus("");
    renderPreview();
  }

  // Builds the value to persist. Returns null when the URL field is empty
  // (no Reddit source attached — existing delivery behaviour is unaffected).
  // If a URL is present but was never successfully fetched (or was edited
  // since the last fetch), it still saves the raw link with no metadata,
  // per the "save without metadata" requirement.
  function get() {
    const raw = urlInput?.value.trim() || "";
    if (!raw) return null;

    if (fetched && fetched.url === raw) return fetched;

    return {
      url: raw,
      canonicalUrl: raw,
      subreddit: null,
      author: null,
      title: null
    };
  }

  fetchBtn?.addEventListener("click", handleFetch);
  clearBtn?.addEventListener("click", handleClear);
  urlInput?.addEventListener("input", handleUrlInput);

  return { reset, load, get };
}

const createRedditSource = createRedditSourceController({
  urlInput: els.redditSourceUrl,
  fetchBtn: els.redditSourceFetchBtn,
  statusEl: els.redditSourceStatus,
  previewEl: els.redditSourcePreview,
  subEl: els.redditSourceSub,
  titleEl: els.redditSourceTitle,
  authorEl: els.redditSourceAuthor,
  linkEl: els.redditSourceLink,
  clearBtn: els.redditSourceClearBtn
});

const editRedditSource = createRedditSourceController({
  urlInput: els.editRedditSourceUrl,
  fetchBtn: els.editRedditSourceFetchBtn,
  statusEl: els.editRedditSourceStatus,
  previewEl: els.editRedditSourcePreview,
  subEl: els.editRedditSourceSub,
  titleEl: els.editRedditSourceTitle,
  authorEl: els.editRedditSourceAuthor,
  linkEl: els.editRedditSourceLink,
  clearBtn: els.editRedditSourceClearBtn
});

/* =========================================================
   PHOTOSHOP BATTLES — source <-> UI value mapping
   ---------------------------------------------------------
   A battle delivery is stored as a completely ordinary row:
   source = "reddit", source_meta = { type: "photoshop_battles",
   direct_token, redditUrl? }. This is what the deployed
   photoshop-battles-image edge function already checks for, so
   the create/edit UI just needs to translate its single
   "photoshop_battles" radio value to/from those two real columns.
========================================================= */

function isBattle(delivery) {
  return (
    delivery?.source === "reddit" &&
    delivery?.source_meta?.type === "photoshop_battles"
  );
}

function uiSourceOf(delivery) {
  if (isBattle(delivery)) return "photoshop_battles";
  return delivery?.source || "private";
}

function sourceLabelOf(delivery) {
  return SOURCE_LABELS[uiSourceOf(delivery)] || "Other";
}

function battleDirectUrl(delivery) {
  if (!isBattle(delivery)) return null;

  const token = delivery.source_meta?.direct_token;
  if (!token) return null;

  const fileName =
    delivery.file_name ||
    delivery.delivery_files?.[0]?.file_name ||
    "";

  const rawExt = fileName.split(".").pop()?.toLowerCase() || "jpg";
  const ext = rawExt === "jpeg" ? "jpg" : (BATTLE_EXTENSIONS.includes(rawExt) ? rawExt : "jpg");

  return `${config.apiBaseUrl}/api/public/photoshop-battles-image/${encodeURIComponent(delivery.id)}--${encodeURIComponent(token)}.${ext}`;
}

/* =========================================================
   TOAST
========================================================= */

function showToast(message, kind = "success") {
  if (!els.toast) return;

  clearTimeout(toastTimer);

  els.toast.hidden = false;
  els.toast.classList.remove("is-error", "is-success");
  els.toast.classList.add(kind === "error" ? "is-error" : "is-success");

  if (els.toastIcon) els.toastIcon.textContent = kind === "error" ? "!" : "✓";
  if (els.toastMessage) els.toastMessage.textContent = message;

  requestAnimationFrame(() => els.toast.classList.add("is-visible"));

  toastTimer = setTimeout(() => {
    els.toast.classList.remove("is-visible");
    setTimeout(() => { els.toast.hidden = true; }, 250);
  }, 4200);
}

/* =========================================================
   LOADING OVERLAY
========================================================= */

function showLoading(title = "Working…", message = "Please wait.") {
  if (!els.loadingOverlay) return;
  if (els.loadingTitle) els.loadingTitle.textContent = title;
  if (els.loadingMessage) els.loadingMessage.textContent = message;
  els.loadingOverlay.hidden = false;
  els.loadingOverlay.setAttribute("aria-hidden", "false");
}

function hideLoading() {
  if (!els.loadingOverlay) return;
  els.loadingOverlay.hidden = true;
  els.loadingOverlay.setAttribute("aria-hidden", "true");
}

/* =========================================================
   MODAL HELPERS (plain div overlays, not <dialog>)
========================================================= */

function openModal(modalEl) {
  if (!modalEl) return;
  modalEl.hidden = false;
  modalEl.setAttribute("aria-hidden", "false");
  document.body.classList.add("dash-modal-open");
}

function closeModal(modalEl) {
  if (!modalEl) return;
  modalEl.hidden = true;
  modalEl.setAttribute("aria-hidden", "true");
  document.body.classList.remove("dash-modal-open");
}

function wireModalDismiss(modalEl, closeBtn, onClose) {
  if (!modalEl) return;

  closeBtn?.addEventListener("click", () => onClose());

  const backdrop = modalEl.querySelector(".dash-modal-backdrop");
  backdrop?.addEventListener("click", () => onClose());

  modalEl.addEventListener("keydown", event => {
    if (event.key === "Escape") onClose();
  });
}

/* =========================================================
   AUTH
========================================================= */

function showLoginView() {
  stopStorageMonitor();
  if (els.loginView) els.loginView.hidden = false;
  if (els.mainView) els.mainView.hidden = true;
  if (els.logoutLink) els.logoutLink.hidden = true;
}

function showDashboardView() {
  if (els.loginView) els.loginView.hidden = true;
  if (els.mainView) els.mainView.hidden = false;
  if (els.logoutLink) els.logoutLink.hidden = false;
}

function setLoginError(message = "") {
  if (!els.loginError) return;
  els.loginError.textContent = message;
  els.loginError.hidden = !message;
}

async function handleLoginSubmit(event) {
  event.preventDefault();

  const code = els.code?.value || "";
  const usingPassword = !els.legacyFields?.hidden;

  setLoginError("");

  if (!usingPassword && !/^\d{6}$/.test(code.replace(/\s/g, ""))) {
    setLoginError("Enter the current six-digit code from Google Authenticator.");
    return;
  }

  if (els.loginBtn) {
    els.loginBtn.disabled = true;
    els.loginBtn.textContent = "Signing in…";
  }

  try {
    await signIn(usingPassword ? (els.email?.value || "") : code, usingPassword ? (els.password?.value || "") : null);
    if (els.code) els.code.value = "";
    showDashboardView();
    await bootstrapDashboard();
  } catch (error) {
    console.error("[Boztik Deliver] Sign-in failed:", error);
    setLoginError(
      error?.message || "Sign-in failed. Please try again."
    );
  } finally {
    if (els.loginBtn) {
      els.loginBtn.disabled = false;
      els.loginBtn.textContent = "Sign in";
    }
  }
}

async function handleRecoveryLoginSubmit(event) {
  event.preventDefault();
  const recoveryCode = els.recoveryCode?.value || "";
  setLoginError("");
  try {
    await signInWithRecoveryCode(recoveryCode);
    if (els.recoveryCode) els.recoveryCode.value = "";
    showDashboardView();
    await bootstrapDashboard();
  } catch (error) { setLoginError(error?.message || "Recovery sign-in failed."); }
}

async function handleLogout(event) {
  event.preventDefault();

  try {
    await signOut();
  } catch (error) {
    console.error("[Boztik Deliver] Sign-out failed:", error);
  }

  deliveries = [];
  showLoginView();
}

function setupAuth() {
  els.loginForm?.addEventListener("submit", handleLoginSubmit);
  $("dash-recovery-link")?.addEventListener("click", () => { els.loginForm.hidden = true; els.recoveryForm.hidden = false; els.recoveryCode?.focus(); });
  $("dash-code-link")?.addEventListener("click", () => { els.recoveryForm.hidden = true; els.loginForm.hidden = false; els.code?.focus(); });
  els.logoutLink?.addEventListener("click", handleLogout);

  // Session expiring/being revoked elsewhere (e.g. another tab signs out,
  // or the token can no longer be refreshed) should return to the login
  // screen rather than leaving a dead dashboard on screen.
  onAuthChange(session => {
    if (!session) {
      showLoginView();
    }
  });
}

/* =========================================================
   TABS
========================================================= */

function switchTab(name) {
  if (!els.panels.some(panel => panel.dataset.panel === name)) return;

  currentTab = name;

  els.tabButtons.forEach(btn => {
    const active = btn.dataset.tab === name;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
    btn.tabIndex = active ? 0 : -1;
  });

  els.panels.forEach(panel => {
    panel.hidden = panel.dataset.panel !== name;
    panel.classList.toggle("is-active", panel.dataset.panel === name);
  });
}

function setupTabs() {
  els.tabButtons.forEach(btn => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));

    btn.addEventListener("keydown", event => {
      const currentIndex = els.tabButtons.indexOf(btn);
      let nextIndex = null;

      if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = (currentIndex + 1) % els.tabButtons.length;
      if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = (currentIndex - 1 + els.tabButtons.length) % els.tabButtons.length;
      if (event.key === "Home") nextIndex = 0;
      if (event.key === "End") nextIndex = els.tabButtons.length - 1;
      if (nextIndex === null) return;

      event.preventDefault();
      const next = els.tabButtons[nextIndex];
      switchTab(next.dataset.tab);
      next.focus();
    });
  });

  els.goTabButtons.forEach(btn => {
    btn.addEventListener("click", () => switchTab(btn.dataset.goTab));
  });
}

/* =========================================================
   PREMIUM DELIVERY ANIMATIONS
   Entirely client-side and backend-free by design: nothing here
   is ever sent to the Worker. The chosen animation travels to the
   recipient as a query parameter on the delivery link itself
   (see deliveryLink() in shared.js), so it works on any device
   that opens the link. The small localStorage map below is purely
   a Command Centre convenience — on THIS browser only — so the
   deliveries list / edit modal can remember and re-offer a past
   choice; it is never read by the public delivery page.
========================================================= */
const ANIM_LOCAL_STORE_KEY = "boztik-deliver-local-animations-v1";
const ANIM_SOUND_STORE_KEY = "boztik-deliver-local-animation-sounds-v1";

function readAnimStore() {
  try { return JSON.parse(localStorage.getItem(ANIM_LOCAL_STORE_KEY) || "{}"); }
  catch { return {}; }
}
function getLocalAnimation(deliveryId) {
  return readAnimStore()[deliveryId] || null;
}
function setLocalAnimation(deliveryId, animationId) {
  const store = readAnimStore();
  if (animationId) store[deliveryId] = animationId; else delete store[deliveryId];
  try { localStorage.setItem(ANIM_LOCAL_STORE_KEY, JSON.stringify(store)); }
  catch (error) { console.error("[Boztik Deliver] Could not remember the chosen animation locally:", error); }
}
function readAnimSoundStore() {
  try { return JSON.parse(localStorage.getItem(ANIM_SOUND_STORE_KEY) || "{}"); }
  catch { return {}; }
}
function getLocalSound(deliveryId) { return readAnimSoundStore()[deliveryId] === true; }
function setLocalSound(deliveryId, enabled) {
  const store = readAnimSoundStore();
  if (enabled) store[deliveryId] = true; else delete store[deliveryId];
  try { localStorage.setItem(ANIM_SOUND_STORE_KEY, JSON.stringify(store)); }
  catch (error) { console.error("[Boztik Deliver] Could not remember the sound preference locally:", error); }
}

/** Populates a <select> from the single animation catalog — the Command
 *  Centre never hand-duplicates this list. Called once per select at init. */
function buildAnimationOptions(select) {
  if (!select || select.dataset.animationOptionsBuilt) return;
  const none = document.createElement("option");
  none.value = "none";
  none.textContent = "No reaction";
  select.appendChild(none);
  const groups = new Map();
  const categoryOf = id => {
    if (id === "big-laugh") return "Funny";
    if (id === "halloween") return "Spooky";
    if (["wedding", "anniversary", "with-love"].includes(id)) return "Romantic";
    if (["congratulations", "birthday", "graduation", "achievement", "new-year", "christmas"].includes(id)) return "Celebrations";
    return "Personal moments";
  };
  for (const entry of ANIMATION_CATALOG) {
    const category = categoryOf(entry.id);
    if (!groups.has(category)) {
      const group = document.createElement("optgroup");
      group.label = category;
      groups.set(category, group);
      select.appendChild(group);
    }
    const opt = document.createElement("option");
    opt.value = entry.id;
    opt.textContent = entry.id === "big-laugh" ? "Runaway download" : entry.id === "halloween" ? "Haunted glitch" : entry.name;
    groups.get(category).appendChild(opt);
  }
  select.dataset.animationOptionsBuilt = "1";
}

let activeAnimationPreview = null;

function stopAnimationPreview() {
  activeAnimationPreview?.destroy();
  activeAnimationPreview = null;
}

/** Runs the exact production animation implementation inside the Command
 *  Centre's preview stage — never a separate demo version. Purely local:
 *  no network call, no analytics, no effect on any stored delivery. */
function runAnimationPreview(animationId, soundEnabled = false) {
  const animation = getAnimation(animationId);
  if (!els.animationPreviewModal || !els.animationPreviewStage || !animation) return;

  if (els.animationPreviewTitle) els.animationPreviewTitle.textContent = animation.name;
  if (els.animationPreviewDescription) els.animationPreviewDescription.textContent = animation.description;

  openModal(els.animationPreviewModal);

  const play = () => {
    stopAnimationPreview();
    els.animationPreviewStage.innerHTML = "";
    const demoWrap = document.createElement("div");
    demoWrap.className = "deliver-reaction-preview-wrap";
    const demoButton = document.createElement("button");
    demoButton.type = "button";
    demoButton.className = "deliver-download-all";
    demoButton.textContent = "Download";
    demoButton.setAttribute("aria-label", "Preview download reaction");
    demoWrap.appendChild(demoButton);
    els.animationPreviewStage.appendChild(demoWrap);
    try {
      activeAnimationPreview = createDeliveryReactionController(
        els.animationPreviewStage,
        animationId,
        { soundEnabled: soundEnabled === true }
      );
      activeAnimationPreview.play(demoButton);
    } catch (error) {
      console.error("[Boztik Deliver] Preview failed to play:", error);
    }
  };
  play();

  if (els.animationPreviewReplay) els.animationPreviewReplay.onclick = play;
}

function closeAnimationPreview() {
  closeModal(els.animationPreviewModal);
  stopAnimationPreview();
  if (els.animationPreviewStage) els.animationPreviewStage.innerHTML = "";
}

function setupAnimationPreview() {
  buildAnimationOptions(els.animation);
  buildAnimationOptions(els.editAnimation);

  const refreshPreviewEnabled = () => {
    const enabled = Boolean(els.animation?.value && els.animation.value !== "none");
    if (els.animationPreviewBtn) els.animationPreviewBtn.disabled = !enabled;
    if (els.animationSound) els.animationSound.disabled = !enabled;
  };
  const refreshEditPreviewEnabled = () => {
    const enabled = Boolean(els.editAnimation?.value && els.editAnimation.value !== "none");
    if (els.editAnimationPreviewBtn) els.editAnimationPreviewBtn.disabled = !enabled;
    if (els.editAnimationSound) els.editAnimationSound.disabled = !enabled;
  };
  refreshPreviewEnabled();
  refreshEditPreviewEnabled();
  els.animation?.addEventListener("change", refreshPreviewEnabled);
  els.editAnimation?.addEventListener("change", refreshEditPreviewEnabled);

  els.animationPreviewBtn?.addEventListener("click", () => runAnimationPreview(els.animation?.value, els.animationSound?.checked));
  els.editAnimationPreviewBtn?.addEventListener("click", () => runAnimationPreview(els.editAnimation?.value, els.editAnimationSound?.checked));
  wireModalDismiss(els.animationPreviewModal, els.animationPreviewClose, closeAnimationPreview);
}



function applySource(value) {
  const known = new Set([...DELIVERY_SOURCES, "photoshop_battles"]);
  const source = known.has(value) ? value : "private";

  if (els.sourceInput) els.sourceInput.value = source;

  els.sourceOptions.forEach(btn => {
    const active = btn.dataset.source === source;
    btn.setAttribute("aria-checked", String(active));
    btn.classList.toggle("is-selected", active);
  });

  const isBattleMode = source === "photoshop_battles";

  if (els.photoshopNotice) els.photoshopNotice.hidden = !isBattleMode;
  if (els.redditFields) els.redditFields.hidden = !isBattleMode;
  if (els.battleExpiryNote) els.battleExpiryNote.hidden = !isBattleMode;
  // Photoshop Battles keeps its direct Reddit image URL, while the
  // Boztik-hosted preview supports the same optional reaction experience.
  if (els.animationSection) els.animationSection.hidden = false;

  if (els.clientFieldsNote) {
    els.clientFieldsNote.textContent = isBattleMode
      ? "Optional — for your own reference only"
      : "Required for delivery";
  }

  if (els.clientName) els.clientName.required = !isBattleMode;
  if (els.projectName) {
    els.projectName.required = !isBattleMode;
    els.projectName.placeholder = isBattleMode
      ? "e.g. Old car photo restoration (optional)"
      : "e.g. Wedding Restoration";
  }

  // Switching into Battle mode with more than one file already selected
  // isn't a valid state (Battle mode is single-image only) — trim back to
  // the first file, same as if the user had only ever picked one.
  if (isBattleMode && selectedFiles.length > 1) {
    selectedFiles = selectedFiles.slice(0, 1);
  }

  // Re-validate the currently selected file(s) against the new mode's rules.
  renderFileList();

  if (els.battleImagePreview && !isBattleMode) {
    els.battleImagePreview.hidden = true;
  } else if (isBattleMode && selectedFiles[0]) {
    void renderBattlePreview(selectedFiles[0]);
  }
}

function setupSourceSelection() {
  const handlers = [...els.actionCards, ...els.sourceOptions];

  els.actionCards.forEach(btn => {
    btn.addEventListener("click", () => {
      applySource(btn.dataset.createSource);
      switchTab("create");
    });
  });

  els.sourceOptions.forEach(btn => {
    btn.addEventListener("click", () => applySource(btn.dataset.source));
  });

  applySource("private");
}

/* =========================================================
   CREATE FORM — FILE SELECTION
========================================================= */

function currentSource() {
  return els.sourceInput?.value || "private";
}

function setCreateError(message = "") {
  if (!els.createError) return;
  els.createError.textContent = message;
  els.createError.hidden = !message;
}

// Storage-limit refusals get a clear title + explanation (built with DOM
// nodes / textContent only — no innerHTML).
function setCreateStorageError(error) {
  if (!els.createError) return;
  const title = document.createElement("strong");
  title.textContent = error.title;
  const body = document.createElement("span");
  body.textContent = error.body;
  els.createError.replaceChildren(title, document.createElement("br"), body);
  els.createError.hidden = false;
}

function validateSelectedFile(file, isBattleMode) {
  if (isBattleMode) {
    const ext = file.name.split(".").pop()?.toLowerCase();
    const mimeOk = !file.type || file.type === "image/jpeg" || file.type === "image/png";

    if (!BATTLE_EXTENSIONS.includes(ext) || !mimeOk) {
      setCreateError("PhotoshopBattles only supports JPG or PNG images.");
      return false;
    }

    setCreateError("");
    return true;
  }

  if (!isValidFile(file)) {
    const extension = file.name.split(".").pop()?.toLowerCase();
    const tooLarge = config.allowedExtensions.includes(extension) && file.size > config.maxUploadBytes;
    // "too large" is the most useful, actionable message — the user can see
    // exactly how much headroom remains. Unsupported type is only reported when
    // the size itself was not the problem.
    setCreateError(
      tooLarge
        ? `"${file.name}" is ${formatBytes(file.size)} and exceeds the ${formatBytes(config.maxUploadBytes)} per-file upload limit.`
        : "That file type isn't supported."
    );
    return false;
  }

  setCreateError("");
  return true;
}

async function renderBattlePreview(file) {
  if (!els.battleImagePreview || !els.battleImagePreviewImg) return;

  const url = URL.createObjectURL(file);
  els.battleImagePreviewImg.src = url;
  els.battleImagePreview.hidden = false;

  try {
    await getImageDimensions(url);
  } catch {
    // Non-fatal — the thumbnail itself still renders fine.
  } finally {
    // Release the object URL once the browser has decoded it; a short
    // delay avoids revoking before the <img> paints.
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}

/*
 * Renders the current selectedFiles[] as a list of preview rows (thumbnail
 * for images, icon for everything else — ZIP/PDF/PSD/AI/EPS — plus
 * filename, size, and a remove button per row). Image thumbnails use
 * short-lived object URLs that are revoked once the <img> has painted.
 */
function renderFileList() {
  if (!els.fileList || !els.fileRowTemplate) return;

  els.fileList.innerHTML = "";

  selectedFiles.forEach((file, index) => {
    const row = els.fileRowTemplate.content.firstElementChild.cloneNode(true);

    const nameEl = row.querySelector(".dash-file-row-name");
    const sizeEl = row.querySelector(".dash-file-row-size");
    const removeEl = row.querySelector(".dash-file-row-remove");
    const iconEl = row.querySelector(".dash-file-preview-icon");

    if (nameEl) nameEl.textContent = file.name;
    if (sizeEl) sizeEl.textContent = formatBytes(file.size);

    if (removeEl) {
      removeEl.setAttribute("aria-label", `Remove ${file.name}`);
      removeEl.addEventListener("click", () => removeSelectedFile(index));
    }

    if (iconEl && file.type?.startsWith("image/")) {
      const url = URL.createObjectURL(file);
      const img = document.createElement("img");
      img.src = url;
      img.alt = "";
      img.onload = () => setTimeout(() => URL.revokeObjectURL(url), 4000);
      iconEl.textContent = "";
      iconEl.classList.add("has-thumb");
      iconEl.appendChild(img);
    }

    els.fileList.appendChild(row);
  });

  const hasFiles = selectedFiles.length > 0;
  els.fileList.hidden = !hasFiles;

  if (els.fileSummary) {
    els.fileSummary.hidden = !hasFiles;
    els.fileSummary.textContent = hasFiles
      ? `${selectedFiles.length} image${selectedFiles.length === 1 ? "" : "s"} selected`
      : "";
  }

  if (!hasFiles) {
    if (els.battleImagePreview) els.battleImagePreview.hidden = true;
    if (els.fileInput) els.fileInput.value = "";
  }
}

function removeSelectedFile(index) {
  selectedFiles = selectedFiles.filter((_, i) => i !== index);
  renderFileList();
}

/*
 * Adds newly-picked files to the existing selection (rather than replacing
 * it), so the user can build up a multi-image delivery across several
 * clicks/drops. Each file is validated against the current mode; invalid
 * files are skipped with an error message rather than silently dropped.
 * Battle mode is single-image only, matching its original behavior.
 */
function addFiles(fileList) {
  const incoming = Array.from(fileList || []);
  if (!incoming.length) return;

  const isBattleMode = currentSource() === "photoshop_battles";

  if (isBattleMode) {
    const file = incoming[0];
    if (!validateSelectedFile(file, true)) return;
    selectedFiles = [file];
    renderFileList();
    void renderBattlePreview(file);
    return;
  }

  let rejected = 0;

  for (const file of incoming) {
    if (isValidFile(file)) {
      selectedFiles.push(file);
    } else {
      rejected += 1;
    }
  }

  setCreateError(
    rejected
      ? `${rejected} file${rejected === 1 ? "" : "s"} skipped — not a supported type, or larger than the ${formatBytes(config.maxUploadBytes)} per-file limit.`
      : ""
  );

  renderFileList();
}

function setupFileSelection() {
  els.uploadZone?.addEventListener("click", () => els.fileInput?.click());

  els.uploadZone?.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      els.fileInput?.click();
    }
  });

  els.uploadZone?.addEventListener("dragover", event => {
    event.preventDefault();
    els.uploadZone.classList.add("is-dragover");
  });

  els.uploadZone?.addEventListener("dragleave", () => {
    els.uploadZone.classList.remove("is-dragover");
  });

  els.uploadZone?.addEventListener("drop", event => {
    event.preventDefault();
    els.uploadZone.classList.remove("is-dragover");
    addFiles(event.dataTransfer?.files);
  });

  els.fileInput?.addEventListener("change", () => {
    addFiles(els.fileInput.files);
    // Cleared so selecting the same file(s) again after a remove still
    // fires a change event.
    els.fileInput.value = "";
  });
}

/* =========================================================
   CREATE FORM — SUBMIT
========================================================= */

function setCreateSaving(saving) {
  createSaving = saving;

  if (els.createSubmit) els.createSubmit.disabled = saving;
  if (els.createSubmitLabel) {
    els.createSubmitLabel.textContent = saving ? "Creating…" : "Create Delivery";
  }
  if (els.createSubmitSpinner) els.createSubmitSpinner.hidden = !saving;
}

function resetCreateForm() {
  els.createForm?.reset();
  selectedFiles = [];
  renderFileList();
  setCreateError("");
  applySource("private");
  createRedditSource.reset();
  if (els.animation) els.animation.value = "none";
  if (els.animationPreviewBtn) els.animationPreviewBtn.disabled = true;
  if (els.animationSound) els.animationSound.disabled = true;
}

async function handleCreateSubmit(event) {
  event.preventDefault();

  if (createSaving) return;

  const source = currentSource();
  const isBattleMode = source === "photoshop_battles";

  setCreateError("");

  if (!selectedFiles.length) {
    setCreateError("Please choose at least one file to upload.");
    return;
  }

  if (isBattleMode && selectedFiles.length > 1) {
    setCreateError("PhotoshopBattles deliveries support a single image only.");
    return;
  }

  for (const file of selectedFiles) {
    if (!validateSelectedFile(file, isBattleMode)) {
      return;
    }
  }

  const clientNameRaw = els.clientName?.value.trim() || "";
  const projectNameRaw = els.projectName?.value.trim() || "";
  const notesRaw = els.notes?.value.trim() || "";
  const redditUrlRaw = els.redditUrl?.value.trim() || "";
  const hours = Number(els.expirySelect?.value || config.defaultExpiryHours);

  if (!isBattleMode) {
    if (!clientNameRaw) { setCreateError("Please enter a client name."); return; }
    if (!projectNameRaw) { setCreateError("Please enter a project name."); return; }
  }

  const id = deliveryId();
  // Explicit opt-in only — never inferred from notes — and never sent to
  // the Worker: the animation travels with the delivery link itself.
  const animationId = els.animation?.value && els.animation.value !== "none" ? els.animation.value : null;
  const soundEnabled = Boolean(animationId && els.animationSound?.checked);

  const metadata = {
    id,
    client_name: clientNameRaw || "PhotoshopBattles",
    project_name: projectNameRaw || selectedFiles[0].name.replace(/\.[^.]+$/, ""),
    notes: notesRaw || null,
    expires_at: new Date(Date.now() + hours * 3600000).toISOString()
  };

  if (isBattleMode) {
    metadata.source = "reddit";
    metadata.source_meta = {
      type: "photoshop_battles",
      direct_token: crypto.randomUUID().replace(/-/g, ""),
      ...(redditUrlRaw ? { redditUrl: redditUrlRaw } : {})
    };
  } else {
    metadata.source = source;
    metadata.source_meta = null;
  }

  // Reddit Source (Optional) — independent of the channel/source fields
  // above. null when the field was left empty, so a delivery created
  // without it behaves exactly as before.
  metadata.reddit_source = createRedditSource.get();

  setCreateSaving(true);
  showLoading(
    "Uploading…",
    selectedFiles.length > 1
      ? `Uploading ${selectedFiles.length} images — this may take a moment.`
      : "Uploading your file — this may take a moment."
  );

  try {
    await createDelivery(metadata, selectedFiles, () => {
      showLoading("Finishing up…", "Saving delivery details.");
    });

    const created = {
      ...metadata,
      file_name: selectedFiles[0].name,
      file_size: selectedFiles.reduce((total, file) => total + file.size, 0)
    };
    setLocalAnimation(created.id, animationId);
    setLocalSound(created.id, soundEnabled);
    showSuccessModal(created, animationId, soundEnabled);

    resetCreateForm();
    await loadDeliveries();

  } catch (error) {
    console.error("[Boztik Deliver] createDelivery failed:", error);
    if (error instanceof StorageLimitError) {
      setCreateStorageError(error);
      showToast(`${error.title}. Upload blocked.`, "error");
    } else {
      setCreateError(error?.message || "Could not create this delivery. Please try again.");
    }
  } finally {
    setCreateSaving(false);
    hideLoading();
    // Success, blocked or rolled back: always re-read authoritative usage.
    void refreshStorageMonitor();
  }
}

function setupCreateForm() {
  els.createForm?.addEventListener("submit", handleCreateSubmit);
  els.overviewCreateBtn?.addEventListener("click", () => switchTab("create"));
  els.deliveriesCreate?.addEventListener("click", () => switchTab("create"));
}

/* =========================================================
   SUCCESS MODAL
========================================================= */

function showSuccessModal(delivery, animationId = null, soundEnabled = false) {
  const url = deliveryLink(delivery.id, animationId, soundEnabled);
  const battle = isBattle(delivery);

  if (els.successMessage) {
    els.successMessage.textContent = battle
      ? "Your PhotoshopBattles image is ready. Copy the direct URL below into Reddit."
      : "Your delivery is ready to share.";
  }

  if (els.successUrl) els.successUrl.value = url;
  if (els.successNormalUrl) els.successNormalUrl.hidden = false;

  if (battle) {
    const directUrl = battleDirectUrl(delivery);
    if (els.successBattleDirectUrl) els.successBattleDirectUrl.value = directUrl || "";
    if (els.successBattleOpen) els.successBattleOpen.href = directUrl || "#";
    if (els.successBattleUrl) els.successBattleUrl.hidden = false;
  } else if (els.successBattleUrl) {
    els.successBattleUrl.hidden = true;
  }

  openModal(els.successModal);
}

async function copyToClipboard(value, label = "Link") {
  if (!value) return;

  try {
    await navigator.clipboard.writeText(value);
    showToast(`${label} copied.`);
  } catch (error) {
    console.error("[Boztik Deliver] Clipboard write failed:", error);
    showToast("Could not copy — please copy it manually.", "error");
  }
}

function setupSuccessModal() {
  const close = () => closeModal(els.successModal);

  wireModalDismiss(els.successModal, els.successClose, close);
  els.successDone?.addEventListener("click", close);

  els.successCopy?.addEventListener("click", () => copyToClipboard(els.successUrl?.value, "Delivery link"));
  els.successBattleCopy?.addEventListener("click", () => copyToClipboard(els.successBattleDirectUrl?.value, "Direct image URL"));
}

/* =========================================================
   OVERVIEW / STATS
========================================================= */

function computeTotals(list) {
  return list.reduce((totals, delivery) => {
    totals.monthlyViews += Number(delivery.monthly_views || 0);
    totals.monthlyDownloads += Number(delivery.monthly_downloads || 0);
    totals.lifetimeViews += Number(delivery.lifetime_views || 0);
    totals.lifetimeDownloads += Number(delivery.lifetime_downloads || 0);
    return totals;
  }, { monthlyViews: 0, monthlyDownloads: 0, lifetimeViews: 0, lifetimeDownloads: 0 });
}

function activeCount(list) {
  const now = Date.now();
  return list.filter(d => d.expires_at && new Date(d.expires_at).getTime() > now).length;
}

function expiringSoonCount(list) {
  const now = Date.now();
  const threshold = now + 72 * 3600000;
  return list.filter(delivery => {
    const expiry = new Date(delivery.expires_at || 0).getTime();
    return Number.isFinite(expiry) && expiry > now && expiry <= threshold;
  }).length;
}

// "Downloads per 100 views" is real arithmetic on two real counters (all-time downloads / all-time
// views). It replaces the old "view rate" card, which just repeated the lifetime view count.
// Views include repeat visits, so it is a ratio of events, not a share of people.

// Colour band for the small "N views" chip on each delivery card (the number itself is always shown).
function viewRateLevel(views) {
  const v = Number(views) || 0;
  if (v <= 0) return "rate-empty";
  if (v <= 3) return "rate-poor";
  if (v <= 7) return "rate-low";
  if (v <= 14) return "rate-moderate";
  if (v <= 29) return "rate-good";
  return "rate-strong";
}

/** Lifetime/monthly totals come from the Worker's aggregates so they stay correct
 *  beyond the loaded page of deliveries and after deliveries are deleted. */
let serverOverview = null;
function applyServerTotals(overview) {
  serverOverview = overview || serverOverview;
  const a = serverOverview?.activity;
  if (!a) return;
  if (els.statMonthlyViews) els.statMonthlyViews.textContent = a.month.views;
  if (els.statMonthlyDownloads) els.statMonthlyDownloads.textContent = a.month.downloads;
  if (els.statLifetimeViews) els.statLifetimeViews.textContent = a.lifetime.views;
  if (els.statLifetimeDownloads) els.statLifetimeDownloads.textContent = a.lifetime.downloads;
  if (els.statViewRate) els.statViewRate.textContent = formatRate(a.lifetime.views, a.lifetime.downloads);
}

async function refreshInsights() {
  let overview = null;
  try { overview = await loadInsights(els.insightsBody); applyServerTotals(overview); }
  catch (error) { console.error("[Boztik Deliver] insights failed:", error); }
  let session = null;
  try { session = await getSession(); } catch { /* topbar simply omits the session chip */ }
  try {
    await refreshCommandCentre({ deliveries, overview: overview || serverOverview, session });
    await refreshAnalyticsExtras({ deliveries, overview: overview || serverOverview });
  } catch (error) { console.error("[Boztik Deliver] command centre panels failed:", error); }
}

/** Buttons on the "Needs attention" list. Every action reuses an existing, already-tested code path. */
async function handleAttentionAction(kind, id) {
  const delivery = id ? deliveries.find(d => d.id === id) : null;
  if (kind === "extend" && delivery) { switchTab("deliveries"); openEditModal(delivery, true); return; }
  if (kind === "copy" && delivery) { await copyToClipboard(deliveryLink(delivery.id, getLocalAnimation(delivery.id), getLocalSound(delivery.id)), "Delivery link"); return; }
  if (kind === "deliveries") { if (els.statusFilter) els.statusFilter.value = "active"; if (els.sortSelect) els.sortSelect.value = "expires-asc"; switchTab("deliveries"); renderDeliveryList(); return; }
  if (kind === "cleanup" || kind === "reconcile") { await runUsageAction(kind); return; }
  if (kind === "refresh") { await loadDeliveries(); }
}

function renderOverview() {
  const totals = computeTotals(deliveries);

  if (els.statActive) els.statActive.textContent = activeCount(deliveries);
  if (els.statMonthlyViews) els.statMonthlyViews.textContent = totals.monthlyViews;
  if (els.statMonthlyDownloads) els.statMonthlyDownloads.textContent = totals.monthlyDownloads;
  if (els.statLifetimeViews) els.statLifetimeViews.textContent = totals.lifetimeViews;
  if (els.statLifetimeDownloads) els.statLifetimeDownloads.textContent = totals.lifetimeDownloads;
  if (els.statExpiringSoon) els.statExpiringSoon.textContent = expiringSoonCount(deliveries);
  if (els.statViewRate) els.statViewRate.textContent = formatRate(totals.lifetimeViews, totals.lifetimeDownloads);

  renderRecentDeliveries();
  renderActivity();
  applyServerTotals(null); // prefer the Worker's aggregates once we have them
}

function emptyState(icon, title, body) {
  const el = document.createElement("div");
  el.className = "dash-empty-state compact";
  el.innerHTML = `
    <span class="dash-empty-icon">${icon}</span>
    ${title ? `<h4>${escapeHtml(title)}</h4>` : ""}
    <p>${escapeHtml(body)}</p>
  `;
  return el;
}

function renderRecentDeliveries() {
  if (!els.overviewRecent) return;
  els.overviewRecent.innerHTML = "";

  if (!deliveries.length) {
    els.overviewRecent.append(emptyState("▣", "", "No deliveries yet."));
    return;
  }

  deliveries.slice(0, 5).forEach(delivery => {
    const row = document.createElement("div");
    row.className = "dash-recent-item";

    const expiresAt = delivery.expires_at ? new Date(delivery.expires_at).getTime() : 0;
    const expired = expiresAt && expiresAt <= Date.now();
    const expiring = !expired && expiresAt && expiresAt - Date.now() <= 72 * 3600000;
    const state = expired ? ["is-expired", "Expired"] : expiring ? ["is-expiring", "Expiring soon"] : ["is-active", "Active"];

    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.innerHTML = `
      <div class="dash-recent-item-main">
        <strong>${escapeHtml(delivery.project_name || "Untitled")}</strong>
        <span>${escapeHtml([delivery.client_name, sourceLabelOf(delivery)].filter(Boolean).join(" · "))}</span>
      </div>
      <span class="dash-status-pill ${state[0]}">${state[1]}</span>
    `;

    row.addEventListener("click", () => {
      switchTab("deliveries");
      if (els.deliverySearch) {
        els.deliverySearch.value = delivery.project_name || delivery.client_name || "";
        renderDeliveryList();
      }
    });

    row.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); row.click(); } });
    els.overviewRecent.append(row);
  });
}

function renderActivity() {
  if (!els.overviewActivity) return;
  els.overviewActivity.innerHTML = "";

  const events = [];

  for (const delivery of deliveries) {
    if (delivery.last_viewed_at) {
      events.push({ type: "view", delivery, at: delivery.last_viewed_at });
    }
    if (delivery.last_downloaded_at) {
      events.push({ type: "download", delivery, at: delivery.last_downloaded_at });
    }
  }

  events.sort((a, b) => new Date(b.at) - new Date(a.at));

  if (els.activityStatus) els.activityStatus.textContent = "Live";

  if (!events.length) {
    els.overviewActivity.append(emptyState("◉", "", "No activity yet."));
    return;
  }

  events.slice(0, 8).forEach(event => {
    const row = document.createElement("div");
    row.className = "dash-activity-item";
    row.innerHTML = `
      <span class="dash-activity-icon">${event.type === "download" ? "↓" : "◉"}</span>
      <div class="dash-activity-item-main">
        <strong>${escapeHtml(event.delivery.project_name || "Untitled")}</strong>
        <span>${event.type === "download" ? "Downloaded" : "Viewed"} · ${formatDate(event.at)}</span>
      </div>
    `;
    els.overviewActivity.append(row);
  });
}

/* =========================================================
   DELIVERIES TAB
========================================================= */

function filteredDeliveries() {
  const query = (els.deliverySearch?.value || "").trim().toLowerCase();
  const sourceFilter = els.sourceFilter?.value || "all";
  const statusFilter = els.statusFilter?.value || "all";
  const now = Date.now();

  return deliveries.filter(delivery => {
    if (query) {
      const haystack = `${delivery.project_name || ""} ${delivery.client_name || ""} ${delivery.id || ""}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    if (sourceFilter !== "all" && uiSourceOf(delivery) !== sourceFilter) return false;

    if (statusFilter !== "all") {
      const expired = delivery.expires_at && new Date(delivery.expires_at).getTime() <= now;
      if (statusFilter === "active" && expired) return false;
      if (statusFilter === "expired" && !expired) return false;
    }

    return true;
  }).sort(compareDeliveries);
}

function compareDeliveries(a, b) {
  const [key, dir] = (els.sortSelect?.value || "created-desc").split("-");
  const value = d => key === "views" ? Number(d.view_count || 0)
    : key === "downloads" ? Number(d.download_count || 0)
    : key === "expires" ? new Date(d.expires_at).getTime()
    : new Date(d.created_at).getTime();
  const diff = value(a) - value(b);
  return dir === "asc" ? diff : -diff;
}

function renderDeliveryList() {
  if (!els.deliveryList) return;

  const list = filteredDeliveries();
  if (els.deliveryCount) els.deliveryCount.textContent = String(list.length);

  els.deliveryList.innerHTML = "";

  if (!list.length) {
    const empty = document.createElement("div");
    empty.className = "dash-empty-state";
    empty.innerHTML = `
      <span class="dash-empty-icon">▣</span>
      <h4>${deliveries.length ? "No matching deliveries" : "No deliveries yet"}</h4>
      <p>${deliveries.length ? "Try adjusting your search or filters." : "Create your first delivery to get started."}</p>
    `;

    if (!deliveries.length) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dash-btn primary";
      btn.textContent = "Create Delivery";
      btn.addEventListener("click", () => switchTab("create"));
      empty.append(btn);
    }

    els.deliveryList.append(empty);
    return;
  }

  list.forEach(delivery => els.deliveryList.append(renderDeliveryCard(delivery)));
}

function renderDeliveryCard(delivery) {
  const expired = delivery.expires_at && new Date(delivery.expires_at).getTime() <= Date.now();
  const expiresSoon = !expired && delivery.expires_at && new Date(delivery.expires_at).getTime() - Date.now() <= 72 * 3600000;
  const battle = isBattle(delivery);
  const cd = !expired && delivery.expires_at ? countdown(delivery.expires_at) : null;
  const fileCount = Array.isArray(delivery.delivery_files) ? (delivery.delivery_files.length || 1) : 1;

  const card = document.createElement("article");
  card.className = `dash-delivery-card${expired ? " is-expired" : ""}${battle ? " is-battle" : ""}`;

  card.innerHTML = `
    <div class="dash-delivery-card-top">
      <div class="dash-delivery-card-heading">
        <strong>${escapeHtml(delivery.project_name || "Untitled delivery")}</strong>
        <span>${escapeHtml(delivery.client_name || "")}</span>
      </div>
      <span class="dash-status-pill ${expired ? "is-expired" : (expiresSoon ? "is-expiring" : "is-active")}">
        ${expired ? "Expired" : (expiresSoon ? "Expiring soon" : "Active")}
      </span>
    </div>

    <div class="dash-delivery-card-meta">
      <span class="dash-source-tag${battle ? " is-battle" : ""}">${escapeHtml(sourceLabelOf(delivery))}</span>
      <span>${fileCount} file${fileCount === 1 ? "" : "s"} · ${formatBytes(delivery.file_size || 0)}</span>
      <span>${expired ? `Expired ${formatDate(delivery.expires_at)}` : `${expiresSoon && cd ? cd.label + " · " : ""}Until ${formatDate(delivery.expires_at)}`}</span>
    </div>

    <div class="dash-delivery-card-stats">
      <span class="dash-card-rate ${viewRateLevel(Number(delivery.lifetime_views || 0))}">${Number(delivery.lifetime_views || 0)} views</span>
      <span class="dash-card-metric"><b>${Number(delivery.lifetime_downloads || 0)}</b> downloads</span>
    </div>

    <div class="dash-delivery-card-actions">
      <button type="button" class="dash-btn dash-compact btn-edit">Edit</button>
      <button type="button" class="dash-btn dash-compact btn-extend">Extend</button>
      <button type="button" class="dash-btn dash-compact btn-copy" ${expired ? "disabled" : ""}>Copy Link</button>
      <button type="button" class="dash-btn dash-compact btn-open" ${expired ? "disabled" : ""}>Open Preview</button>
      ${battle ? `<button type="button" class="dash-btn dash-compact btn-copy-direct" ${expired ? "disabled" : ""}>Copy Direct URL</button>` : ""}
      <button type="button" class="dash-btn dash-compact btn-analytics">Analytics</button>
      <button type="button" class="dash-btn dash-compact btn-duplicate">Duplicate</button>
      <button type="button" class="dash-btn dash-compact danger btn-delete">Delete</button>
    </div>
  `;

  card.querySelector(".btn-edit")?.addEventListener("click", () => openEditModal(delivery));
  card.querySelector(".btn-extend")?.addEventListener("click", () => openEditModal(delivery, true));

  card.querySelector(".btn-copy")?.addEventListener("click", () => copyToClipboard(deliveryLink(delivery.id, getLocalAnimation(delivery.id), getLocalSound(delivery.id)), "Delivery link"));

  card.querySelector(".btn-open")?.addEventListener("click", () => {
    const url = new URL(deliveryLink(delivery.id, getLocalAnimation(delivery.id), getLocalSound(delivery.id)));
    // client.js recognises this admin-only marker and intentionally skips recordView().
    url.searchParams.set("preview", "1");
    window.open(url.href, "_blank", "noopener,noreferrer");
  });

  card.querySelector(".btn-copy-direct")?.addEventListener("click", () => copyToClipboard(battleDirectUrl(delivery), "Direct image URL"));

  card.querySelector(".btn-duplicate")?.addEventListener("click", async event => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const newId = await duplicateDelivery(delivery);
      setLocalAnimation(newId, getLocalAnimation(delivery.id));
      setLocalSound(newId, getLocalSound(delivery.id));
      showToast("Delivery duplicated.");
      await loadDeliveries();
    } catch (error) {
      console.error("[Boztik Deliver] duplicateDelivery failed:", error);
      showToast(error?.message || "Could not duplicate this delivery.", "error");
    } finally {
      btn.disabled = false;
      void refreshStorageMonitor();
    }
  });

  card.querySelector(".btn-analytics")?.addEventListener("click", () => void openDeliveryAnalytics(delivery));
  card.querySelector(".btn-delete")?.addEventListener("click", () => openDeleteModal(delivery));

  return card;
}

function setupDeliveriesTab() {
  els.deliverySearch?.addEventListener("input", renderDeliveryList);
  els.sourceFilter?.addEventListener("change", renderDeliveryList);
  els.statusFilter?.addEventListener("change", renderDeliveryList);
  els.sortSelect?.addEventListener("change", renderDeliveryList);
  els.usageBody?.addEventListener("click", handleUsageAction);
  els.deliveriesRefresh?.addEventListener("click", () => loadDeliveries());
}

/* =========================================================
   EDIT MODAL
========================================================= */

function setEditError(message = "") {
  if (!els.editError) return;
  els.editError.textContent = message;
  els.editError.hidden = !message;
}

function setEditSaving(saving) {
  editSaving = saving;
  if (els.editSave) {
    els.editSave.disabled = saving;
    els.editSave.textContent = saving ? "Saving…" : "Save Changes";
  }
  if (els.editCancel) els.editCancel.disabled = saving;
}

function applyEditSourceFieldVisibility() {
  const battleMode = els.editSource?.value === "photoshop_battles";
  if (els.editRedditFields) els.editRedditFields.hidden = !battleMode;
  if (els.editAnimationSection) els.editAnimationSection.hidden = false;
}

function toDateTimeLocal(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function openEditModal(delivery, extensionMode = false) {
  editingId = delivery.id;
  setEditError("");
  setEditSaving(false);

  if (els.editId) els.editId.value = delivery.id;
  if (els.editClientName) els.editClientName.value = delivery.client_name || "";
  if (els.editProjectName) els.editProjectName.value = delivery.project_name || "";
  if (els.editExpiryChoice) els.editExpiryChoice.value = "custom";
  if (els.editExpiresAt) els.editExpiresAt.value = toDateTimeLocal(delivery.expires_at);
  if (els.editExpiryCurrent) els.editExpiryCurrent.textContent = delivery.expires_at
    ? `Current expiry: ${formatDate(delivery.expires_at)}${new Date(delivery.expires_at).getTime() <= Date.now() ? " (expired)" : ""}. Times use this device's local time.`
    : "Choose when this delivery should expire. Times use this device's local time.";
  if (els.editSource) els.editSource.value = uiSourceOf(delivery);
  if (els.editRedditUrl) els.editRedditUrl.value = delivery.source_meta?.redditUrl || "";
  if (els.editNotes) els.editNotes.value = delivery.notes || "";
  if (els.editAnimation) els.editAnimation.value = getLocalAnimation(delivery.id) || "none";
  if (els.editAnimationSound) {
    els.editAnimationSound.checked = getLocalSound(delivery.id);
    els.editAnimationSound.disabled = (els.editAnimation?.value || "none") === "none";
  }
  if (els.editAnimationPreviewBtn) els.editAnimationPreviewBtn.disabled = (els.editAnimation?.value || "none") === "none";

  editRedditSource.load(delivery.reddit_source || null);

  applyEditSourceFieldVisibility();
  openModal(els.editModal);
  if (extensionMode) els.editExpiryChoice?.focus();
}

function applyExpiryExtension() {
  const hours = Number(els.editExpiryChoice?.value || 0);
  if (!hours || !els.editExpiresAt) return;
  const existing = deliveries.find(d => d.id === editingId);
  const current = new Date(existing?.expires_at || 0).getTime();
  const base = Math.max(Date.now(), Number.isFinite(current) ? current : 0);
  els.editExpiresAt.value = toDateTimeLocal(new Date(base + hours * 3600000).toISOString());
}

function closeEditModal() {
  closeModal(els.editModal);
  editingId = null;
  editRedditSource.reset();
}

async function handleEditSubmit(event) {
  event.preventDefault();
  if (editSaving || !editingId) return;

  const clientNameRaw = els.editClientName?.value.trim() || "";
  const projectNameRaw = els.editProjectName?.value.trim() || "";
  const uiSource = els.editSource?.value || "private";
  const notesRaw = els.editNotes?.value.trim() || "";
  const redditUrlRaw = els.editRedditUrl?.value.trim() || "";
  const expiryValue = els.editExpiresAt?.value || "";

  setEditError("");

  if (!clientNameRaw) { setEditError("Please enter a client name."); return; }
  if (!projectNameRaw) { setEditError("Please enter a project name."); return; }
  if (!expiryValue) { setEditError("Please choose an expiry date and time."); return; }
  const expiresAt = new Date(expiryValue);
  if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
    setEditError("Choose an expiry time in the future so the delivery can be accessed.");
    return;
  }

  const existing = deliveries.find(d => d.id === editingId);

  const updates = {
    client_name: clientNameRaw,
    project_name: projectNameRaw,
    notes: notesRaw || null,
    expires_at: expiresAt.toISOString()
  };

  if (uiSource === "photoshop_battles") {
    updates.source = "reddit";
    updates.source_meta = {
      // Preserve the existing direct_token so the already-shared direct
      // image URL keeps working — only ever generate a new one if this
      // delivery wasn't a battle image before.
      type: "photoshop_battles",
      direct_token: isBattle(existing) ? existing.source_meta.direct_token : crypto.randomUUID().replace(/-/g, ""),
      ...(redditUrlRaw ? { redditUrl: redditUrlRaw } : {})
    };
  } else {
    updates.source = uiSource;
    updates.source_meta = null;
  }

  // Reddit Source (Optional) — null clears it, same as a normal delivery
  // that never had one attached.
  updates.reddit_source = editRedditSource.get();

  const animationId = els.editAnimation?.value && els.editAnimation.value !== "none" ? els.editAnimation.value : null;
  const soundEnabled = Boolean(animationId && els.editAnimationSound?.checked);
  const animationChanged = animationId !== getLocalAnimation(editingId) || soundEnabled !== getLocalSound(editingId);

  setEditSaving(true);

  try {
    const updated = await updateDelivery(editingId, updates);

    const index = deliveries.findIndex(d => d.id === editingId);
    if (index !== -1) deliveries[index] = { ...deliveries[index], ...updated };

    setLocalAnimation(editingId, animationId);
    setLocalSound(editingId, soundEnabled);

    renderOverview();
    renderDeliveryList();
    renderAnalytics();

    // The animation only reaches the recipient through the link itself
    // (see deliveryLink()) — an already-sent link is unaffected, so make
    // that explicit whenever the choice actually changed.
    showToast(animationChanged ? "Delivery updated. Re-copy the link so the client sees the new animation." : "Delivery updated.");
    closeEditModal();

  } catch (error) {
    console.error("[Boztik Deliver] updateDelivery failed:", error);
    setEditError(error?.message || "Could not save changes. Please try again.");
  } finally {
    setEditSaving(false);
  }
}

function setupEditModal() {
  els.editForm?.addEventListener("submit", handleEditSubmit);
  els.editSource?.addEventListener("change", applyEditSourceFieldVisibility);
  els.editExpiryChoice?.addEventListener("change", applyExpiryExtension);
  wireModalDismiss(els.editModal, els.editClose, () => { if (!editSaving) closeEditModal(); });
  els.editCancel?.addEventListener("click", () => { if (!editSaving) closeEditModal(); });
}

/* =========================================================
   DELETE MODAL
========================================================= */

function setDeleteError(message = "") {
  if (!els.deleteError) return;
  els.deleteError.textContent = message;
  els.deleteError.hidden = !message;
}

function openDeleteModal(delivery) {
  pendingDeleteId = delivery.id;
  setDeleteError("");

  if (els.deleteSummary) {
    els.deleteSummary.textContent =
      `${delivery.project_name || "Untitled delivery"} — ${delivery.client_name || "no client name"}`;
  }

  if (els.deleteConfirm) {
    els.deleteConfirm.disabled = false;
    els.deleteConfirm.textContent = "Delete Delivery";
  }

  openModal(els.deleteModal);
}

function closeDeleteModal() {
  closeModal(els.deleteModal);
  pendingDeleteId = null;
}

async function handleDeleteConfirm() {
  if (deleteWorking || !pendingDeleteId) return;

  const delivery = deliveries.find(d => d.id === pendingDeleteId);
  if (!delivery) { closeDeleteModal(); return; }

  deleteWorking = true;
  setDeleteError("");

  if (els.deleteConfirm) {
    els.deleteConfirm.disabled = true;
    els.deleteConfirm.textContent = "Deleting…";
  }

  try {
    const result = await deleteDelivery(delivery);
    showToast(result.status === "already_deleted" ? "Delivery was already deleted." : "Delivery deleted. Storage file(s) and delivery metadata have been removed.");
    closeDeleteModal();
    await loadDeliveries();
  } catch (error) {
    console.error("[Boztik Deliver] deleteDelivery failed:", error);
    setDeleteError(error?.message || "Could not delete this delivery. Please try again.");
    if (els.deleteConfirm) {
      els.deleteConfirm.disabled = false;
      els.deleteConfirm.textContent = "Delete Delivery";
    }
  } finally {
    deleteWorking = false;
    void refreshStorageMonitor();
  }
}

function setupDeleteModal() {
  els.deleteConfirm?.addEventListener("click", handleDeleteConfirm);
  wireModalDismiss(els.deleteModal, els.deleteClose, () => { if (!deleteWorking) closeDeleteModal(); });
  els.deleteCancel?.addEventListener("click", () => { if (!deleteWorking) closeDeleteModal(); });
}

/* =========================================================
   ANALYTICS TAB
========================================================= */

function renderAnalytics() {
  const totals = computeTotals(deliveries);

  if (els.analyticsMonthlyViews) els.analyticsMonthlyViews.textContent = totals.monthlyViews;
  if (els.analyticsMonthlyDownloads) els.analyticsMonthlyDownloads.textContent = totals.monthlyDownloads;
  if (els.analyticsLifetimeViews) els.analyticsLifetimeViews.textContent = totals.lifetimeViews;
  if (els.analyticsLifetimeDownloads) els.analyticsLifetimeDownloads.textContent = totals.lifetimeDownloads;

  const battleDeliveries = deliveries.filter(isBattle);
  const battleTotals = computeTotals(battleDeliveries);

  if (els.battleMonthlyViews) els.battleMonthlyViews.textContent = battleTotals.monthlyViews;
  if (els.battleLifetimeViews) els.battleLifetimeViews.textContent = battleTotals.lifetimeViews;
  if (els.battleMonthlyDownloads) els.battleMonthlyDownloads.textContent = battleTotals.monthlyDownloads;
  if (els.battleLifetimeDownloads) els.battleLifetimeDownloads.textContent = battleTotals.lifetimeDownloads;

  if (els.analyticsMonthLabel) {
    els.analyticsMonthLabel.textContent = new Date().toLocaleDateString(undefined, { month: "long", year: "numeric" });
  }

  renderAnalyticsTable();
}

function renderAnalyticsTable() {
  if (!els.analyticsTableBody) return;

  if (!deliveries.length) {
    els.analyticsTableBody.innerHTML = `
      <tr><td colspan="6" class="dash-table-empty">No deliveries yet.</td></tr>
    `;
    return;
  }

  const rows = [...deliveries]
    .sort((a, b) => Number(b.lifetime_views || 0) - Number(a.lifetime_views || 0))
    .map(delivery => `
      <tr>
        <td>${escapeHtml(delivery.project_name || "Untitled")}</td>
        <td>${escapeHtml(sourceLabelOf(delivery))}</td>
        <td>${Number(delivery.lifetime_views || 0)}</td>
        <td>${Number(delivery.lifetime_downloads || 0)}</td>
        <td>${delivery.last_viewed_at ? formatDate(delivery.last_viewed_at) : "—"}</td>
        <td>${delivery.last_downloaded_at ? formatDate(delivery.last_downloaded_at) : "—"}</td>
      </tr>
    `)
    .join("");

  els.analyticsTableBody.innerHTML = rows;
}

/* =========================================================
   STORAGE & USAGE (Command Centre "Storage & usage" panel)
   Authoritative usage from the server-side `storage-usage`
   Edge Function. Never fabricates values: shows a clear
   loading / error / unavailable state when data can't be read,
   and only enables the quota meter once config.storagePlanBytes
   is set (so a guessed plan can never produce a misleading %).
========================================================= */

function usagePanelState(className) {
  if (els.usagePanel) els.usagePanel.classList.remove("is-loading", "is-error", "has-warning", "has-danger");
  if (className && els.usagePanel) els.usagePanel.classList.add(className);
}

function renderUsageMessage(html, statusText, stateClass) {
  if (els.usageBody) els.usageBody.innerHTML = html;
  if (els.usageStatus) {
    els.usageStatus.textContent = statusText || "";
    els.usageStatus.className = `dash-usage-status${stateClass ? ` ${stateClass}` : ""}`;
  }
  usagePanelState(stateClass === "is-loading" ? "is-loading" : stateClass || "");
}

function renderStorageUsageError(message) {
  renderUsageMessage(`
    <p class="dash-usage-message">${escapeHtml(message)}</p>
    <p class="dash-usage-muted">
      Uploads stay blocked until usage can be verified.
      <button type="button" class="dash-usage-action" data-usage-action="reconcile">Verify against storage</button>
    </p>
  `, "Unavailable", "is-error");
}

async function loadStorageUsage() {
  if (!els.usageBody) return;

  renderUsageMessage(`<p class="dash-usage-message">Loading storage usage…</p>`, "Syncing", "is-loading");

  let result;
  try {
    result = await fetchStorageUsage();
  } catch (error) {
    console.error("[Boztik Deliver] Storage usage could not be loaded:", error);
    renderStorageUsageError((error instanceof Error && error.message) ? error.message : "Could not load storage usage.");
    return;
  }

  const s = result?.storage;
  if (!s || typeof s.used_bytes !== "number" || !s.limit_bytes) {
    renderStorageUsageError("The server did not return usable storage data.");
    return;
  }

  const pct = Math.min(100, s.used_percent ?? 0);
  const meterClass = s.level === "full" || s.level === "critical" ? "is-danger" : s.level === "warning" || s.level === "notice" ? "is-warning" : "";
  const level = (config.storageWarningLevels || []).find(item => pct >= item.minPercent) || { key: "healthy", label: "Healthy" };
  const stateClass = ["over_quota", "critical"].includes(level.key) ? "has-danger" : ["warning", "notice"].includes(level.key) ? "has-warning" : "";
  const files = Number(s.file_count || 0);
  const verified = s.last_reconciled_at ? formatDate(s.last_reconciled_at) : null;

  const remainingHtml = s.remaining_bytes > 0
    ? `${formatBytes(s.remaining_bytes)} remaining`
    : `<span class="dash-usage-exceeded">Storage limit reached — uploads locked</span>`;

  const notes = [];
  if (s.upload_locked) notes.push(`<p class="dash-usage-message">Uploads are locked until space is freed. Delete old deliveries or clean expired ones.</p>`);
  if (s.accounting_uncertain) notes.push(`<p class="dash-usage-message">Storage accounting is being re-verified; uploads pause until it is confirmed.</p>`);
  if (s.reserved_bytes > 0) notes.push(`<p class="dash-usage-muted">${formatBytes(s.reserved_bytes)} reserved by uploads in progress.</p>`);

  renderUsageMessage(`
    <div class="dash-usage-hero">
      <div class="dash-usage-hero-main">
        <span class="dash-usage-label">Storage used</span>
        <strong class="dash-usage-total">${formatBytes(s.used_bytes)}</strong>
        <span class="dash-usage-meta">${files.toLocaleString()} file${files === 1 ? "" : "s"}${verified ? ` · verified ${escapeHtml(verified)}` : ""}</span>
        <p class="dash-usage-source">Source: <strong>Boztik Deliver storage ledger</strong> · reconciled against R2</p>
      </div>
      <div class="dash-usage-meter ${meterClass}">
        <div class="dash-usage-meter-track"><span class="dash-usage-meter-fill" style="width:${pct}%"></span></div>
        <div class="dash-usage-meter-meta"><strong>${pct}%</strong><span>of ${formatBytes(s.limit_bytes)} hard cap</span></div>
        <dl class="dash-usage-rows">
          <div><dt>Limit</dt><dd>${formatBytes(s.limit_bytes)} <em>hard cap</em></dd></div>
          <div><dt>Remaining</dt><dd>${remainingHtml}</dd></div>
        </dl>
      </div>
    </div>
    <div class="dash-usage-section">
      ${notes.join("")}
      <p class="dash-usage-actions">
        <button type="button" class="dash-usage-action" data-usage-action="cleanup">Clean expired deliveries</button>
        <button type="button" class="dash-usage-action" data-usage-action="reconcile">Verify against storage</button>
      </p>
    </div>
  `, level.label, stateClass);
}

async function handleUsageAction(event) {
  const button = event.target.closest?.("[data-usage-action]");
  if (!button || button.disabled) return;
  button.disabled = true;
  try { await runUsageAction(button.dataset.usageAction); } finally { button.disabled = false; }
}

async function runUsageAction(action) {
  try {
    if (action === "cleanup") {
      let cleaned = 0, freed = 0, failed = 0;
      for (let round = 0; round < 10; round += 1) {
        const r = await cleanExpiredDeliveries();
        cleaned += r.cleaned; freed += r.removed_bytes; failed += r.failed;
        if (!r.remaining || r.cleaned === 0) break;
      }
      showToast(failed
        ? `Cleaned ${cleaned} expired deliver${cleaned === 1 ? "y" : "ies"}; ${failed} could not be removed and will be retried.`
        : cleaned ? `Cleaned ${cleaned} expired deliver${cleaned === 1 ? "y" : "ies"} · freed ${formatBytes(freed)}.` : "Nothing to clean — no expired deliveries are waiting.", failed ? "error" : "success");
      await loadDeliveries();
    } else if (action === "reconcile") {
      const r = await reconcileStorage();
      showToast(r.reconcile.deferred
        ? "Uploads were in progress, so verification was postponed. Try again in a moment."
        : r.reconcile.drift_bytes ? `Storage corrected by ${formatBytes(Math.abs(r.reconcile.drift_bytes))}.` : "Storage verified — the ledger matches R2.", "success");
    }
  } catch (error) {
    showToast(error?.message || "That action failed.", "error");
  } finally {
    await loadStorageUsage();
    void refreshStorageMonitor();
  }
}

/* =========================================================
   FLOATING STORAGE MONITOR (same limit + numbers as the Storage & usage panel)
   Same authoritative server-side usage source as the upload
   guard (Worker GET /api/admin/storage). Never estimates in the
   browser: if usage can't be read it says so.
   Refreshes ~every 60 s (only while the tab is visible), and
   after every upload / duplicate / delete attempt.
========================================================= */

let storageMonitorTimer = null;
let storageMonitorSeq = 0;
let storageMonitorLastAt = 0;

function renderStorageMonitor(usage) {
  if (!els.storageMonitor) return;

  if (!usage) {
    els.storageMonitor.dataset.level = "unavailable";
    if (els.smTitle) els.smTitle.textContent = "Storage usage unavailable";
    if (els.smFill) els.smFill.style.width = "0%";
    if (els.smLine) els.smLine.textContent = "Couldn't read usage — will retry";
    if (els.smMeta) els.smMeta.textContent = "Uploads stay blocked until usage can be verified";
    return;
  }

  const limit = storageLimitBytes();
  const level = monitorLevel(usage.usedBytes, limit);
  const rawPercent = (usage.usedBytes / limit) * 100;
  // Same numbers, units and rounding as the "Storage & usage" panel.
  const percent = usagePercent(usage.usedBytes, limit);
  const planLabel = storageLimitLabel();
  const objects = `${usage.objectCount.toLocaleString()} object${usage.objectCount === 1 ? "" : "s"}`;
  const levelWord = level === "warning" ? "Warning · " : level === "critical" ? "Critical · " : "";

  els.storageMonitor.dataset.level = level;
  if (els.smTitle) els.smTitle.textContent = `Storage ${formatBytes(usage.usedBytes)} / ${formatBytes(limit)}`;
  if (els.smFill) els.smFill.style.width = `${Math.min(100, rawPercent).toFixed(1)}%`;
  if (els.smLine) {
    els.smLine.textContent = level === "blocked"
      ? "UPLOADS BLOCKED"
      : `${formatBytes(limit - usage.usedBytes)} remaining`;
  }
  if (els.smMeta) els.smMeta.textContent = `${levelWord}${percent}% of ${formatBytes(limit)}${planLabel ? ` ${planLabel}` : ""} · ${objects}`;
}

async function refreshStorageMonitor() {
  if (!els.storageMonitor || els.storageMonitor.hidden) return;

  // A newer refresh (or a sign-out) supersedes any request still in flight,
  // so a slow stale response can never overwrite fresher data.
  const seq = ++storageMonitorSeq;
  let usage = null;
  try {
    usage = readStorageUsage(await fetchStorageUsage());
  } catch (error) {
    console.warn("[Boztik Deliver] Storage monitor refresh failed:", error);
  }
  if (seq !== storageMonitorSeq) return;
  storageMonitorLastAt = Date.now();
  renderStorageMonitor(usage);
}

function startStorageMonitor() {
  if (!els.storageMonitor) return;
  els.storageMonitor.hidden = false;
  document.body.classList.add("has-storage-monitor");
  void refreshStorageMonitor();

  clearInterval(storageMonitorTimer);
  const every = Number(config.storageMonitorRefreshMs) > 0 ? Number(config.storageMonitorRefreshMs) : 60000;
  storageMonitorTimer = setInterval(() => {
    if (!document.hidden) void refreshStorageMonitor();
  }, every);
}

function stopStorageMonitor() {
  clearInterval(storageMonitorTimer);
  storageMonitorTimer = null;
  storageMonitorSeq += 1; // invalidate any in-flight request
  if (els.storageMonitor) els.storageMonitor.hidden = true;
  document.body.classList.remove("has-storage-monitor");
}

// Coming back to a backgrounded tab: catch up if the last read is stale.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && storageMonitorTimer && Date.now() - storageMonitorLastAt > 30000) {
    void refreshStorageMonitor();
  }
});

/* =========================================================
   DATA LOADING
========================================================= */

async function loadDeliveries() {
  try {
    deliveries = await listDeliveries();
  } catch (error) {
    console.error("[Boztik Deliver] listDeliveries failed:", error);
    // Keep the last successfully loaded list; a failed refresh must never
    // make existing client deliveries appear deleted or replace them with an empty state.
    const message = error?.message || "Could not load deliveries.";
    const status = Number(error?.status);
    showToast(status ? `${message} (HTTP ${status})` : message, "error");
    return;
  }

  renderOverview();
  renderDeliveryList();
  renderAnalytics();
  await refreshInsights();
}

/* =========================================================
   BOOTSTRAP
========================================================= */

let globalRefreshInProgress = false;
async function runGlobalRefresh() {
  if (globalRefreshInProgress) return;
  globalRefreshInProgress = true;
  const button = els.refreshBtn;
  const originalLabel = button?.innerHTML;
  if (button) {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.innerHTML = '<svg class="cc-i" aria-hidden="true" focusable="false"><use href="#i-refresh"/></svg> Refreshing…';
    button.classList.add("is-refreshing");
  }
  try {
    // Refresh all dashboard data in parallel; Spotlight listens for the same
    // event and refreshes both applications and engagement analytics.
    const results = await Promise.allSettled([
      loadDeliveries(),
      loadStorageUsage(),
      refreshStorageMonitor()
    ]);
    window.dispatchEvent(new CustomEvent("boztik:refresh-spotlight"));
    const failed = results.filter(result => result.status === "rejected");
    if (failed.length) console.warn("[Boztik Deliver] Some dashboard refresh tasks failed:", failed);
  } finally {
    globalRefreshInProgress = false;
    if (button) {
      button.disabled = false;
      button.removeAttribute("aria-busy");
      button.classList.remove("is-refreshing");
      button.innerHTML = originalLabel || '<svg class="cc-i" aria-hidden="true" focusable="false"><use href="#i-refresh"/></svg> Refresh';
    }
  }
}
function setupGlobalRefresh() {
  els.refreshBtn?.addEventListener("click", () => { void runGlobalRefresh(); });
}

async function bootstrapDashboard() {
  showLoading("Loading dashboard…", "Fetching your deliveries.");
  try {
    await loadDeliveries();
    void loadStorageUsage();
    startStorageMonitor();
  } finally {
    hideLoading();
  }
}

async function init() {
  setupAuth();
  els.recoveryForm?.addEventListener("submit", handleRecoveryLoginSubmit);
  setupTabs();
  setupSourceSelection();
  setupFileSelection();
  setupCreateForm();
  setupAnimationPreview();
  setupSuccessModal();
  setupDeliveriesTab();
  setupEditModal();
  setupDeleteModal();
  setupGlobalRefresh();
  initCommandCentre({ onAction: handleAttentionAction, labelOf: sourceLabelOf, groupOf: uiSourceOf });

  let session = null;
  let showDashboard = false;

  // Do not default to an authenticator prompt before the server confirms that
  // TOTP is actually enabled. This avoids locking the administrator out when
  // an older Worker has not yet been deployed with the TOTP mode endpoint.
  els.legacyFields.hidden = true;
  els.totpField.hidden = true;
  if (els.code) els.code.required = false;
  if (els.loginBtn) els.loginBtn.disabled = true;

  try {
    const loginMode = await getLoginMode();
    const passwordMode = loginMode === "password";
    els.legacyFields.hidden = !passwordMode;
    els.totpField.hidden = passwordMode;
    if (els.code) els.code.required = !passwordMode;
    if (els.loginBtn) els.loginBtn.disabled = false;
    if (passwordMode) $("dash-login-intro").textContent = "Sign in with your administrator email and password.";
    const state = await resolveInitialDashboardState(getSession, () => window.location.hash);
    session = state.session;
    showDashboard = state.showDashboard;
  } catch (error) {
    console.error("[Boztik Deliver] Could not determine sign-in mode:", error);
    if (els.legacyFields) els.legacyFields.hidden = true;
    if (els.totpField) els.totpField.hidden = true;
    if (els.loginBtn) els.loginBtn.disabled = true;
    if (els.loginError) {
      els.loginError.textContent = "Boztik could not verify the sign-in method. Please refresh the page or contact support. No code has been requested or changed.";
      els.loginError.hidden = false;
    }
  }

  if (session && showDashboard) {
    showDashboardView();
    await bootstrapDashboard();
  } else {
    showLoginView();
  }
}

init();
