import { prepareSpotlightImage } from "../image-processing.js";
import { DOWNLOAD_TYPE_META, safeDownloadUrl, cleanDownloadLabel } from "../downloads.js";
import { spotlightV2Available } from "../v2-capability.js";

const API = "https://deliver-api.boztik.com/api/public/spotlight/submit";
const form = document.querySelector("#sp-submit-form");
const status = document.querySelector("#sp-submit-status");
const button = form.querySelector('button[type="submit"]');
const mainImage = document.querySelector("#sp-submit-main-image");
const galleryImages = document.querySelector("#sp-submit-showcase-images");
const previews = document.querySelector("#sp-submit-image-preview");
const downloadsList = document.querySelector("#sp-submit-downloads-list");
const SUPPORT_API = "https://deliver-api.boztik.com/api/public/spotlight/support-link";
const editorialToggle = document.querySelector("#sp-editorial-opt-in");
const editorialBody = document.querySelector("#sp-editorial-body");
const editorialImage = document.querySelector("#sp-editorial-image");
const editorialPreview = document.querySelector("#sp-editorial-image-preview");
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
let previewUrls = [];
let editorialPreviewUrl = null;
let submissionInProgress = false;

// ---- Spotlight of the Week (editorial) section ------------------------------------------------------------------
// Fields are only required, validated and submitted while the applicant has opted in.
function editorialFields() { return editorialBody ? Array.from(editorialBody.querySelectorAll("[data-editorial-required]")) : []; }
function syncEditorial() {
  if (!editorialToggle || !editorialBody) return;
  const on = editorialToggle.checked;
  editorialBody.hidden = !on;
  editorialToggle.setAttribute("aria-expanded", String(on));
  editorialFields().forEach(field => { field.required = on; });
  editorialBody.querySelectorAll('input[name="editorial_category"]').forEach(radio => { radio.required = on; });
}
editorialToggle?.addEventListener("change", syncEditorial);
syncEditorial();

// Until the 2.0 Worker is confirmed live, hide the 2.0-only sections (editorial application and support) so the form
// behaves exactly as before and can never collect data the server would silently drop.
const v2Only = [document.querySelector("#sp-editorial-fields"), document.querySelector(".sp-support-panel"), document.querySelector(".sp-donation-nudge-link")].filter(Boolean);
v2Only.forEach(node => { node.hidden = true; });
let v2Live = false;
spotlightV2Available().then(ok => {
  v2Live = ok;
  v2Only.forEach(node => { node.hidden = !ok; });
  if (!ok && editorialToggle) { editorialToggle.checked = false; syncEditorial(); }
});

editorialImage?.addEventListener("change", () => {
  if (editorialPreviewUrl) URL.revokeObjectURL(editorialPreviewUrl);
  editorialPreviewUrl = null;
  editorialPreview.replaceChildren();
  const file = editorialImage.files[0];
  if (!file) return;
  editorialPreviewUrl = URL.createObjectURL(file);
  const figure = document.createElement("figure");
  const image = document.createElement("img");
  image.src = editorialPreviewUrl;
  image.alt = "Preview of editorial photograph";
  const caption = document.createElement("figcaption");
  caption.textContent = "Editorial photograph";
  figure.append(image, caption);
  editorialPreview.append(figure);
});

function createDownloadRow(type = "generic") {
  if (!downloadsList || downloadsList.children.length >= 10) return;
  const row = document.createElement("div");
  row.className = "sp-download-row";

  const typeLabel = document.createElement("label");
  typeLabel.textContent = "Destination type";
  const select = document.createElement("select");
  select.name = "download_type";
  for (const [key, meta] of Object.entries(DOWNLOAD_TYPE_META)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = meta.name;
    if (key === type) opt.selected = true;
    select.append(opt);
  }
  typeLabel.append(select);

  const urlLabel = document.createElement("label");
  urlLabel.textContent = "Download URL (HTTPS)";
  const urlInput = document.createElement("input");
  urlInput.type = "url";
  urlInput.inputMode = "url";
  urlInput.name = "download_url";
  urlInput.maxLength = 500;
  urlInput.required = true;
  urlInput.placeholder = DOWNLOAD_TYPE_META[type]?.placeholder || "https://";
  urlInput.addEventListener("blur", () => { urlInput.value = normaliseWebsite(urlInput.value); });
  urlLabel.append(urlInput);

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "sp-download-remove";
  remove.textContent = "Remove";
  remove.addEventListener("click", () => row.remove());

  const labelWrap = document.createElement("label");
  labelWrap.className = "sp-download-label-field";
  labelWrap.textContent = "Button label (optional)";
  const labelInput = document.createElement("input");
  labelInput.type = "text";
  labelInput.name = "download_label";
  labelInput.maxLength = 48;
  labelInput.placeholder = DOWNLOAD_TYPE_META[type]?.defaultLabel || "Download Now";
  labelWrap.append(labelInput);

  select.addEventListener("change", () => {
    const meta = DOWNLOAD_TYPE_META[select.value] || DOWNLOAD_TYPE_META.generic;
    urlInput.placeholder = meta.placeholder;
    labelInput.placeholder = meta.defaultLabel;
  });

  row.append(typeLabel, urlLabel, remove, labelWrap);
  downloadsList.append(row);
  urlInput.focus();
}

document.querySelectorAll("[data-download-add]").forEach(btn => {
  btn.addEventListener("click", () => createDownloadRow(btn.dataset.downloadAdd));
});

function normaliseWebsite(value) {
  const text = value.trim();
  if (!text) return "";
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : "https://" + text.replace(/^\/+/, "");
}

function showPreviews() {
  previewUrls.forEach(url => URL.revokeObjectURL(url));
  previewUrls = [];
  previews.replaceChildren();
  const files = [mainImage.files[0], ...Array.from(galleryImages.files || [])].filter(Boolean);
  files.forEach((file, index) => {
    const url = URL.createObjectURL(file);
    previewUrls.push(url);
    const item = document.createElement("figure");
    const image = document.createElement("img");
    image.src = url;
    image.alt = index === 0 ? "Preview of main profile image" : "Preview of showcase image " + index;
    const caption = document.createElement("figcaption");
    caption.textContent = index === 0 ? "Main image" : "Showcase " + index;
    item.append(image, caption);
    previews.append(item);
  });
}

mainImage.addEventListener("change", showPreviews);
galleryImages.addEventListener("change", () => {
  if (galleryImages.files.length > 2) {
    galleryImages.value = "";
    status.dataset.kind = "error";
    status.textContent = "Choose no more than two additional images.";
  }
  showPreviews();
});

form.querySelectorAll('input[type="url"]').forEach(input => {
  input.addEventListener("blur", () => { input.value = normaliseWebsite(input.value); });
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  status.textContent = "";
  status.dataset.kind = "";
  form.querySelectorAll('input[type="url"]').forEach(input => { input.value = normaliseWebsite(input.value); });
  if (!form.checkValidity()) {
    const invalid = form.querySelector(":invalid");
    invalid?.focus();
    form.reportValidity();
    return;
  }
  const files = [mainImage.files[0], ...Array.from(galleryImages.files || [])].filter(Boolean);
  if (galleryImages.files.length > 2) {
    status.dataset.kind = "error";
    status.textContent = "Choose no more than two additional images.";
    galleryImages.focus();
    return;
  }
  if (files.length > 3) {
    status.dataset.kind = "error";
    status.textContent = "Choose up to three images in total.";
    return;
  }
  if (files.some(file => !["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 20 * 1024 * 1024)) {
    status.dataset.kind = "error";
    status.textContent = "Choose JPG, PNG or WebP images no larger than 20 MB before optimization.";
    return;
  }
  const website = form.elements.website_url;
  if (website.value && !website.checkValidity()) {
    status.dataset.kind = "error";
    status.textContent = "Enter a valid website address.";
    website.focus();
    return;
  }
  const socialLinks = {};
  for (const key of ["youtube", "twitch", "instagram", "tiktok", "facebook", "linkedin", "x", "spotify", "pinterest"]) {
    const input = form.elements[key];
    if (input.value) {
      if (!input.checkValidity()) {
        status.dataset.kind = "error";
        status.textContent = "Check the " + key + " link or leave it blank.";
        input.focus();
        return;
      }
      socialLinks[key] = input.value;
    }
  }
  const downloadLinks = [];
  if (downloadsList) {
    for (const row of downloadsList.querySelectorAll(".sp-download-row")) {
      const type = row.querySelector('select[name="download_type"]').value;
      const urlInput = row.querySelector('input[name="download_url"]');
      urlInput.value = normaliseWebsite(urlInput.value);
      const url = safeDownloadUrl(type, urlInput.value);
      if (!url) {
        status.dataset.kind = "error";
        status.textContent = DOWNLOAD_TYPE_META[type]?.hint || "Enter a valid HTTPS download URL.";
        urlInput.focus();
        return;
      }
      const label = cleanDownloadLabel(row.querySelector('input[name="download_label"]').value);
      downloadLinks.push(label ? { type, url, label } : { type, url });
    }
  }
  const optedIn = Boolean(v2Live && editorialToggle?.checked);
  const editorialFile = optedIn ? editorialImage?.files[0] : undefined;
  if (optedIn) {
    if (!form.querySelector('input[name="editorial_category"]:checked')) {
      status.dataset.kind = "error";
      status.textContent = "Choose the Spotlight of the Week category that fits you best.";
      editorialBody.querySelector('input[name="editorial_category"]')?.focus();
      return;
    }
    if (editorialFile && (!IMAGE_TYPES.includes(editorialFile.type) || editorialFile.size > MAX_SOURCE_BYTES)) {
      status.dataset.kind = "error";
      status.textContent = "Choose a JPG, PNG or WebP editorial photograph no larger than 20 MB before optimization.";
      editorialImage.focus();
      return;
    }
  }
  const payload = new FormData(form);
  if (!optedIn) {
    // Never send editorial data (or a stray photo) unless the applicant opted in.
    for (const key of Array.from(payload.keys())) {
      if (key.startsWith("story_") || key === "editorial_category" || key === "editorial_consent" || key === "editorial_image") payload.delete(key);
    }
    payload.delete("editorial_opt_in");
  } else {
    payload.set("editorial_opt_in", "1");
    payload.delete("editorial_image");
  }
  payload.set("website_url", website.value);
  payload.set("social_links", JSON.stringify(socialLinks));
  payload.set("download_links", JSON.stringify(downloadLinks));
  if (submissionInProgress) return;
  submissionInProgress = true;
  button.disabled = true;
  status.textContent = "Optimizing images and sending your profile securely for review…";
  const controller = new AbortController();
  let timeout;
  try {
    const optimized = await Promise.all(files.map(prepareSpotlightImage));
    payload.set("main_image", optimized[0], optimized[0].name);
    payload.delete("showcase_images");
    optimized.slice(1).forEach(file => payload.append("showcase_images", file, file.name));
    if (editorialFile) {
      const editorial = await prepareSpotlightImage(editorialFile);
      payload.set("editorial_image", editorial, editorial.name);
    }
    let response;
    timeout = window.setTimeout(() => controller.abort(), 60000);
    try {
      response = await fetch(API, { method: "POST", body: payload, signal: controller.signal });
    } catch (requestError) {
      if (requestError?.name === "AbortError") {
        throw new Error("The submission request timed out. We couldn't confirm whether your application was received. Please don't submit again immediately; check for a confirmation or private status link, or contact boztiktech@gmail.com before retrying.");
      }
      throw new Error("We couldn't confirm whether your application reached Boztik. Please don't submit again immediately; check for a confirmation or private status link, or contact boztiktech@gmail.com before retrying.");
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || "We couldn't submit your profile. Please check your connection and try again.");
    if (!data || typeof data !== "object" || Array.isArray(data) || data.ok !== true) {
      throw new Error("The server did not return a valid submission confirmation. Your application may have been received; please don't submit again immediately. Contact boztiktech@gmail.com if you need help.");
    }
    if (data.duplicate === true) {
      status.dataset.kind = "success";
      status.textContent = data.message || "A recent application with these details has already been received. Please use your saved private status link or contact Boztik for assistance.";
      document.querySelector("#sp-done-message").textContent = status.textContent;
      done.querySelector(".sp-owner-link")?.setAttribute("hidden", "");
      form.hidden = true;
      done.hidden = false;
      done.focus();
      return;
    }
    if (typeof data.owner_token !== "string" || !data.owner_token.trim()) {
      throw new Error("The server did not return your private status link. Your application may have been received; please don't submit again immediately. Contact boztiktech@gmail.com for assistance.");
    }
    form.reset();
    if (downloadsList) downloadsList.replaceChildren();
    showPreviews();
    editorialImage?.dispatchEvent(new Event("change"));
    syncEditorial();
    status.dataset.kind = "success";
    status.textContent = data.message || "Thank you. Your profile and images are queued for human review; nothing is published until approved.";
    showOwnerLink(data.owner_token, status.textContent);
  } catch (error) {
    status.dataset.kind = "error";
    status.textContent = error.message || "We couldn't submit your profile. Please try again.";
  } finally {
    if (timeout !== undefined) window.clearTimeout(timeout);
    submissionInProgress = false;
    button.disabled = false;
  }
});

const done = document.querySelector("#sp-submit-done");
function showOwnerLink(token, message) {
  const url = new URL("../status/", location.href).href + "#t=" + token;
  try { localStorage.setItem("boztik-spotlight-owner", token); } catch { /* storage is a convenience only */ }
  document.querySelector("#sp-done-message").textContent = message;
  const field = document.querySelector("#sp-owner-url");
  field.value = url;
  document.querySelector("#sp-owner-open").href = url;
  form.hidden = true;
  done.hidden = false;
  done.focus();
  document.querySelector("#sp-owner-copy").addEventListener("click", async event => {
    try { await navigator.clipboard.writeText(url); event.target.textContent = "Copied"; }
    catch { field.select(); event.target.textContent = "Press Ctrl+C to copy"; }
  });
}



// Show one low-pressure reminder after the applicant has engaged with
// several fields. It never blocks the form and disappears automatically.
const donationNudge = document.querySelector("#sp-donation-nudge");
const donationNudgeClose = donationNudge?.querySelector(".sp-donation-nudge-close");
const engagedFields = new Set();
let nudgeTimer = null;
let nudgeHideTimer = null;

function hideDonationNudge() {
  if (!donationNudge || donationNudge.hidden) return;
  donationNudge.classList.remove("is-visible");
  window.clearTimeout(nudgeHideTimer);
  nudgeHideTimer = window.setTimeout(() => { donationNudge.hidden = true; }, 360);
}

function showDonationNudge() {
  if (!donationNudge || !donationNudge.hidden || form.hidden) return;
  donationNudge.hidden = false;
  window.requestAnimationFrame(() => donationNudge.classList.add("is-visible"));
  nudgeHideTimer = window.setTimeout(hideDonationNudge, 8500);
}

form.querySelectorAll("input:not([type=hidden]):not([type=checkbox]):not([type=file]), textarea, select").forEach(field => {
  field.addEventListener("change", () => {
    engagedFields.add(field);
    if (engagedFields.size >= 3 && nudgeTimer === null) {
      nudgeTimer = window.setTimeout(showDonationNudge, 1800);
    }
  });
});

donationNudgeClose?.addEventListener("click", hideDonationNudge);

window.addEventListener("pagehide", () => {
  previewUrls.forEach(url => URL.revokeObjectURL(url));
  if (editorialPreviewUrl) URL.revokeObjectURL(editorialPreviewUrl);
});

// ---- Optional voluntary support (PayPal) -----------------------------------------------------------------------
// Entirely separate from the application: nothing here is submitted with the form, no payment is recorded and no
// message ever claims one was received. The server validates the amount and returns the only URL we open.
const supportDialog = document.querySelector("#sp-support-dialog");
const supportAmountText = document.querySelector("#sp-support-dialog-amount");
const supportConfirm = document.querySelector("#sp-support-dialog-confirm");
const supportCustomForm = document.querySelector("#sp-support-custom-form");
const supportCustomInput = document.querySelector("#sp-support-custom-amount");
const supportCustomError = document.querySelector("#sp-support-custom-error");
const supportSkip = document.querySelector("#sp-support-skip");
let pendingSupport = null;

function showSupportError(message) {
  if (!supportCustomError) return;
  supportCustomError.textContent = message;
  supportCustomError.hidden = !message;
}

// Mirrors the server rule (parseSupportAmountUsd): $1 to $500, at most two decimals. The server re-validates.
function parseClientAmount(text) {
  const value = String(text).trim().replace(/^\$/, "");
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(value)) return { error: "Enter an amount in US dollars, for example 5 or 7.50." };
  const cents = Math.round(Number(value) * 100);
  if (cents < 100) return { error: "The minimum contribution is $1." };
  if (cents > 50000) return { error: "The maximum contribution is $500." };
  return { amount: value };
}

async function requestSupportLink(amount) {
  const response = await fetch(SUPPORT_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amount })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || typeof data.url !== "string") throw new Error(data.error || "We couldn't prepare that contribution. Please try again.");
  const url = new URL(data.url);
  if (url.protocol !== "https:" || url.hostname !== "paypal.me") throw new Error("Unexpected payment destination; nothing was opened.");
  return data;
}

function openSupportDialog(amount) {
  if (!supportDialog || typeof supportDialog.showModal !== "function") {
    // No <dialog> support: use a native confirm so the step is never skipped.
    if (window.confirm("Open PayPal in a new tab to contribute $" + amount + " USD once? This is optional and does not affect your application.")) confirmSupport(amount);
    return;
  }
  pendingSupport = amount;
  supportAmountText.textContent = "$" + amount + " USD";
  supportDialog.showModal();
}

async function confirmSupport(amount) {
  try {
    const data = await requestSupportLink(amount);
    const opened = window.open(data.url, "_blank", "noopener,noreferrer");
    if (!opened) showSupportError("Your browser blocked the PayPal tab. Allow pop-ups for this page and try again.");
    else if (supportSkip) supportSkip.hidden = false;
  } catch (error) {
    showSupportError(error.message);
  }
}

document.querySelectorAll("[data-support-amount]").forEach(btn => {
  btn.addEventListener("click", () => {
    showSupportError("");
    const parsed = parseClientAmount(btn.dataset.supportAmount);
    if (parsed.error) { showSupportError(parsed.error); return; }
    openSupportDialog(parsed.amount);
  });
});

supportCustomForm?.addEventListener("submit", event => {
  event.preventDefault();
  const parsed = parseClientAmount(supportCustomInput.value);
  if (parsed.error) { showSupportError(parsed.error); supportCustomInput.focus(); return; }
  showSupportError("");
  openSupportDialog(parsed.amount);
});

supportDialog?.addEventListener("close", () => {
  const confirmed = supportDialog.returnValue === "confirm" && pendingSupport;
  const amount = pendingSupport;
  pendingSupport = null;
  supportDialog.returnValue = "";
  if (confirmed) confirmSupport(amount);
});
supportSkip?.addEventListener("click", () => { supportSkip.hidden = true; showSupportError(""); });
