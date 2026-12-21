import { config } from "./config.js";
import { authHeaders, getSession, onAuthChange } from "./auth.js";
import { prepareSpotlightImage } from "../../spotlight/image-processing.js";
import { DOWNLOAD_TYPE_META, safeDownloadUrl, cleanDownloadLabel, normaliseDownloadLinks } from "../../spotlight/downloads.js";
import { createSpotlightV2Manager } from "./spotlight-v2-manager.js?v=2";
import { attentionReasons, editorialStatusLabel, lifecycle, promotionType } from "./spotlight-insights.js?v=1";
import { createOverview } from "./spotlight-overview.js?v=1";
import { createReportPanel } from "./spotlight-report-panel.js?v=2";
import { renewalDue } from "./spotlight-renewal.js?v=1";
import { createFeaturedPanel } from "./spotlight-featured-panel.js?v=2";
import { spotlightProfileSaveRequest, normaliseWebsiteUrl, validateSpotlightDraft, publishGateState, describeSaveError } from "./spotlight-profile-request.mjs?v=2";

const $ = id => document.getElementById(id);
const list = $("sp-admin-list");
const feedback = $("sp-admin-feedback");
const formStatus = $("sp-admin-form-status");

// Save/publish results are shown right beside the buttons (the page-level status line
// sits above the form and is usually scrolled out of view), and mirrored there too.
function showFormStatus(kind, message) {
  feedback.textContent = message;
  feedback.classList.toggle("sp-admin-feedback-success", kind === "success");
  if (!formStatus) return;
  formStatus.hidden = !message;
  formStatus.textContent = message;
  formStatus.dataset.kind = kind;
  if (message) formStatus.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function clearFormStatus() {
  feedback.classList.remove("sp-admin-feedback-success");
  if (formStatus) { formStatus.hidden = true; formStatus.textContent = ""; }
}
function applyPublishGate(profileId, status) {
  const expired = status === "expired";
  const canPublish = status === "approved" || status === "published";
  const gate = publishGateState(profileId, status === "published" ? "published" : "pending");
  const button = $("sp-admin-publish");
  button.hidden = false;
  button.disabled = gate.disabled || (Boolean(profileId) && (!canPublish || expired));
  button.textContent = expired ? "Listing expired" : profileId && !canPublish ? "Approve application to publish" : gate.label;
}
const publishState = profile => profile.status === "published" && profile.listing_expires_at
  && profile.listing_expires_at * 1000 <= Date.now() ? "expired" : profile.application_status || profile.status;
function updatePublicationEmail(profile) {
  const panel = $("sp-publication-email");
  const available = profile?.status === "published" && profile.contact_email;
  panel.hidden = !available;
  $("sp-publication-email-status").textContent = "";
  if (!available) return;
  const profileUrl = "https://www.boztik.com/spotlight/profile.html?slug=" + encodeURIComponent(profile.slug);
  $("sp-publication-email-to").value = profile.contact_email;
  $("sp-publication-email-subject").value = "Your Boztik Spotlight profile is live";
  $("sp-publication-email-body").value = `Hello ${profile.display_name},\n\nYour profile is now live on Boztik Spotlight. Thank you for sharing your work with our community.\n\nView your profile: ${profileUrl}\n\nYou can share this link with your customers and community. If you would like any changes, reply to this email and our team will be happy to help.\n\nThe Boztik Spotlight team\nwww.boztik.com`;
}
const analytics = $("sp-admin-analytics");
const editForm = $("sp-admin-edit");
const descriptionField = editForm.elements.description;
const descriptionCount = $("sp-description-count");
const DESCRIPTION_MAX_LENGTH = 5000;
function updateDescriptionCount() {
  const length = descriptionField.value.length;
  descriptionCount.textContent = `${length.toLocaleString()} / ${DESCRIPTION_MAX_LENGTH.toLocaleString()} characters`;
  descriptionCount.classList.toggle("is-near-limit", length >= DESCRIPTION_MAX_LENGTH * 0.9);
}
descriptionField.addEventListener("input", updateDescriptionCount);
updateDescriptionCount();
let profiles = [];
let moderation = { unread_count: 0, pending_decision_count: 0, approved_count: 0 };
let galleryPreviewUrls = [];

const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({
  "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
}[c]));

const api = async (path, init = {}) => {
  const response = await fetch(config.apiBaseUrl + path, {
    ...init,
    cache: "no-store",
    headers: { ...authHeaders(), ...(init.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const failure = new Error(data.error || "Spotlight request failed.");
    failure.status = response.status;
    failure.code = data.code || "";
    throw failure;
  }
  return data;
};

/* Queue filters (client-side over the already-loaded profiles; nothing is hidden from the data, only from view). */
const QUEUE_FILTERS = [
  ["all", "All"],
  ["weekly", "★ Feature of the Week"],
  ["attention", "Needs attention"],
  ["expired", "Expired"],
  ["pending", "Pending review"],
  ["community", "Approved community"],
  ["featured", "Currently featured"],
  ["rejected", "Rejected"],
  ["action", "Needs action"],
  ["waiting", "Waiting on applicant"],
  ["approved", "Approved, not live"],
  ["live", "Live"],
  ["closed", "Declined, expired or archived"],
];
let queueFilter = "all";
const isLive = p => p.status === "published" && (!p.listing_expires_at || p.listing_expires_at * 1000 > Date.now());
function matchesQueueFilter(p, filter = queueFilter) {
  switch (filter) {
    case "weekly": return Boolean(p.editorial_opt_in);
    case "attention": return attentionReasons(p).length > 0;
    case "expired": return lifecycle(p).key === "expired";
    case "pending": return ["new", "under_review"].includes(p.application_status);
    case "community": return isLive(p) && !p.featured;
    case "featured": return isLive(p) && Boolean(p.featured);
    case "rejected": return p.application_status === "declined";
    case "action": return (p.application_status === "new" || (p.application_status === "under_review" && !p.awaiting_applicant));
    case "waiting": return Boolean(p.awaiting_applicant);
    case "approved": return p.application_status === "approved" && p.status !== "published";
    case "live": return isLive(p);
    case "closed": return ["declined", "expired"].includes(p.application_status) || p.status === "archived";
    default: return true;
  }
}
const filterBar = document.createElement("div");
filterBar.className = "sp-queue-filters";
filterBar.setAttribute("role", "group");
filterBar.setAttribute("aria-label", "Filter submissions");
list.before(filterBar);
filterBar.addEventListener("click", event => {
  const button = event.target.closest("button[data-filter]");
  if (!button) return;
  queueFilter = button.dataset.filter;
  render();
});
// Homepage featured-creator panel: the only place the main featured creator is changed (preview + confirm).
const featuredPanel = createFeaturedPanel({
  api,
  getProfiles: () => profiles,
  reload: () => load({ silent: true }),
  notify: message => { feedback.textContent = message; },
  anchor: list.closest(".cc-card"),
});
const fetchAdminBlob = async path => {
  const response = await fetch(config.apiBaseUrl + path, { headers: authHeaders(), cache: "no-store" });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "The file could not be generated.");
  return response.blob();
};
const reportPanel = createReportPanel({ api, fetchBlob: fetchAdminBlob });
const overview = createOverview({
  api,
  getProfiles: () => profiles,
  anchor: list.closest(".cc-card"),
  onFilter: filter => { queueFilter = filter; render(); filterBar.scrollIntoView({ behavior: "smooth", block: "start" }); },
  onOpen: id => { const profile = profiles.find(item => item.id === id); if (profile) openReviewModal(profile); },
});
const v2Manager = createSpotlightV2Manager({
  api,
  fetchBlob: async path => {
    const response = await fetch(config.apiBaseUrl + path, { headers: authHeaders(), cache: "no-store" });
    if (!response.ok) throw new Error("Photo could not be loaded.");
    return response.blob();
  },
  getProfiles: () => profiles,
  reload: () => load({ silent: true }),
  anchor: list.closest(".cc-card"),
});
featuredPanel.panel.addEventListener("spotlight-filter", event => { queueFilter = event.detail; render(); list.scrollIntoView({ behavior: "smooth", block: "start" }); });
function renderFilterBar() {
  filterBar.innerHTML = QUEUE_FILTERS.map(([key, label]) => {
    const count = profiles.filter(p => matchesQueueFilter(p, key)).length;
    return `<button type="button" class="cc-btn" data-filter="${key}" aria-pressed="${key === queueFilter}">${esc(label)} <b>${count}</b></button>`;
  }).join("");
}

function render() {
  const pending = profiles.filter(p => ["new", "under_review"].includes(p.application_status));
  const published = profiles.filter(p => p.status === "published" && (!p.listing_expires_at || p.listing_expires_at * 1000 > Date.now()));
  const featured = published.find(p => p.featured);
  $("sp-admin-pending").textContent = Number(moderation.pending_decision_count ?? pending.length).toLocaleString();
  $("sp-admin-unread").textContent = Number(moderation.unread_count || 0).toLocaleString();
  $("sp-admin-approved").textContent = Number(moderation.approved_count ?? profiles.filter(p => p.application_status === "approved").length).toLocaleString();
  const unreadBadge = $("sp-admin-tab-unread");
  unreadBadge.textContent = Number(moderation.unread_count || 0) + " unread";
  unreadBadge.hidden = !moderation.unread_count;
  $("sp-admin-published").textContent = published.length;
  const newProfiles = profiles.filter(p => Date.now() - Number(p.created_at || 0) * 1000 <= 7 * 86400000 && Date.now() - Number(p.created_at || 0) * 1000 >= 0);
  const newKpi = $("sp-admin-new-profiles"); if (newKpi) newKpi.textContent = newProfiles.length.toLocaleString();
  $("sp-admin-featured").textContent = featured ? featured.display_name : "None";
  const overviewCount = $("stat-spotlight-active");
  if (overviewCount) overviewCount.textContent = published.length.toLocaleString();

  const reviewActions = p => {
    if (p.application_status === "new") return p.review_unread
      ? `<button class="cc-btn" data-action="mark-read" data-id="${esc(p.id)}">Mark read</button>`
      : "";
    // The primary Review application action is rendered once in the row below.
    if (p.application_status === "approved" && p.status !== "published") return `<button class="cc-btn sp-approve" data-action="publish" data-id="${esc(p.id)}">Publish</button>`;
    if (p.status === "published" && p.listing_expires_at && p.listing_expires_at * 1000 <= Date.now()) return "<small>Expired listing · cleanup pending</small>";
    if (p.status === "published") return `<button class="cc-btn" data-action="archive" data-id="${esc(p.id)}">Archive</button>`;
    if (p.application_status === "published" && p.status === "archived") return `<button class="cc-btn" data-action="publish" data-id="${esc(p.id)}">Republish</button>`;
    return "";
  };
  renderFilterBar();
  overview.render();
  featuredPanel.render();
  const visible = profiles.filter(p => matchesQueueFilter(p));
  list.innerHTML = visible.length ? visible.map(p => {
    const age = Date.now() - Number(p.created_at || 0) * 1000;
    const isNew = age >= 0 && age <= 7 * 86400000;
    const isUnpublished = p.status !== "published" && p.status !== "archived" && !["declined","expired"].includes(p.application_status);
    const stateLabel = p.status === "published" ? "Published" : p.status === "archived" ? "Archived" : p.application_status === "approved" ? "Approved · not published" : p.application_status === "new" ? "New application" : (p.application_status || p.status || "Draft").replace(/_/g," ");
    const type = promotionType(p), state = lifecycle(p);
    return `
    <article class="sp-admin-row is-state-${state.key}${type.key === "both" ? " is-weekly" : ""}${isNew ? " is-new" : ""}${isUnpublished ? " is-unpublished" : ""}">
      <div class="sp-admin-main">
        <span class="sp-row-flags"><em class="sp-type sp-type-${type.key}">${type.badge}</em><em class="sp-state sp-state-${state.key}">${esc(state.label)}</em>${p.editorial_opt_in ? `<em class="sp-state">Weekly: ${esc(editorialStatusLabel(p))}</em>` : ""}</span>
        <strong>${esc(p.display_name)} <span class="sp-admin-badges">${isNew ? '<b class="sp-admin-state is-new">NEW · 7 DAYS</b>' : ""}${isUnpublished || !isLive(p) ? `<b class="sp-admin-state is-unpublished">${esc(stateLabel)}</b>` : '<b class="sp-admin-state is-live">LIVE</b>'}</span></strong>
        <span>${esc(p.category.replace(/-/g, " "))} · ${esc(p.application_status || p.status)} · ${new Date(p.created_at * 1000).toLocaleDateString()}${p.placement_plan && p.placement_plan !== "free" ? ` · <b class="sp-plan-badge">${esc(p.placement_plan)}</b>` : ""}</span>
        <small>${esc(p.contact_email || "")}</small>
        ${p.application_status === "new" || p.application_status === "under_review" || p.application_status === "approved"
          ? `<small>Decision deadline: ${p.review_expires_at ? new Date(p.review_expires_at * 1000).toLocaleString() : "Not set"}</small>` : ""}
        ${p.status === "published" && p.listing_expires_at ? `<small>Listing expires: ${new Date(p.listing_expires_at * 1000).toLocaleString()}</small>` : ""}
        ${p.decline_reason ? `<small>Decline reason: ${esc(p.decline_reason)}</small>` : ""}
        ${p.awaiting_applicant ? `<small><span class="sp-admin-status-badge is-waiting">Waiting for applicant reply</span></small>` : p.info_response_note && p.application_status === "under_review" ? `<small><span class="sp-admin-status-badge is-replied">Applicant replied · ready to review</span></small>` : ""}
        ${p.invalid_social_links?.length ? `<small class="sp-admin-link-warning">Review invalid ${esc(p.invalid_social_links.join(", "))} link(s) before publishing.</small>` : ""}
        <p>${esc(p.tagline)}</p>
      </div>
      <div class="sp-admin-actions">
        <button class="cc-btn" data-action="review" data-id="${esc(p.id)}">${["new","under_review","approved"].includes(p.application_status) ? "Review application" : "View details"}</button>
        <button class="cc-btn" data-action="edit" data-id="${esc(p.id)}">Edit profile</button>
        <button class="cc-btn" data-action="stats" data-id="${esc(p.id)}">Analytics &amp; report</button>${renewalDue(p) ? `<button class="cc-btn sp-renewal-due" data-action="renewal" data-id="${esc(p.id)}">Renewal email</button>` : ""}
        ${reviewActions(p)}
        ${p.status === "published" && (!p.listing_expires_at || p.listing_expires_at * 1000 > Date.now()) ? (p.featured ? `<button class="cc-btn" data-action="unfeature" data-id="${esc(p.id)}">Remove feature</button>` : `<button class="cc-btn" data-action="feature" data-id="${esc(p.id)}">Preview &amp; feature…</button>`) : ""}
        <button class="cc-btn sp-delete" data-action="delete" data-id="${esc(p.id)}">Delete</button>
      </div>
    </article>`;
  }).join("") : profiles.length ? "<p class='cc-muted'>Nothing matches this filter.</p>" : "<p class='cc-muted'>No submissions yet. New entries will appear here for review.</p>";
}

let spotlightLoadInProgress = false;
let spotlightRefreshQueued = false;
async function load({ silent = false } = {}) {
  if (spotlightLoadInProgress) {
    spotlightRefreshQueued = true;
    return false;
  }
  spotlightLoadInProgress = true;
  const refreshButton = $("sp-admin-refresh");
  if (refreshButton) {
    refreshButton.disabled = true;
    refreshButton.setAttribute("aria-busy", "true");
    refreshButton.textContent = "Refreshing…";
  }
  if (!silent) feedback.textContent = "Refreshing Spotlight profiles and views…";
  try {
    const profilesResponse = await api("/api/admin/spotlight");
    profiles = Array.isArray(profilesResponse.profiles) ? profilesResponse.profiles : [];
    moderation = profilesResponse;
    render();
    // The Overview and notification centre reuse this result instead of polling again.
    window.dispatchEvent(new CustomEvent("boztik:spotlight-data", { detail: { profiles, moderation } }));
    void v2Manager.load();
    void overview.load();

    // Analytics are secondary: keep profile creation and moderation usable if
    // the analytics endpoint is temporarily unavailable.
    let analyticsResponse = { profiles: [] };
    let analyticsUnavailable = false;
    try {
      analyticsResponse = await api("/api/admin/spotlight/analytics");
    } catch (analyticsError) {
      analyticsUnavailable = true;
      analytics.innerHTML = "<p class=\"cc-inline-error\" role=\"status\">Profiles are available. Engagement analytics could not load: " + esc(analyticsError.message) + "</p>";
    }
    const rows = Array.isArray(analyticsResponse.profiles) ? analyticsResponse.profiles : [];
    const views = rows.reduce((total, p) => total + Number(p.views || 0), 0);
    $("sp-admin-views").textContent = views.toLocaleString();
    if (!analyticsUnavailable) {
      const clickRate = p => Number(p.views) > 0 ? (Number(p.outbound_clicks || 0) / Number(p.views) * 100).toFixed(1) + "%" : "—";
      const ranked = [...rows].sort((a,b) => Number(b.views || 0) - Number(a.views || 0));
      analytics.innerHTML = `
        <div class="sp-admin-performance-summary">
          <div><span>Total profile views</span><strong>${views.toLocaleString()}</strong></div>
          <div><span>Outbound link clicks</span><strong>${ranked.reduce((n,p)=>n+Number(p.outbound_clicks||0),0).toLocaleString()}</strong></div>
          <div><span>Featured impressions</span><strong>${ranked.reduce((n,p)=>n+Number(p.featured_impressions||0),0).toLocaleString()}</strong></div>
          <div><span>Player interactions</span><strong>${ranked.reduce((n,p)=>n+Number(p.player_interactions||0),0).toLocaleString()}</strong></div>
        </div>
        <div class="sp-admin-ranking">${ranked.length ? ranked.slice(0,15).map((p,i) => {
          const width = views > 0 ? Math.max(2, Number(p.views || 0) / Math.max(1, ...ranked.map(x=>Number(x.views||0))) * 100) : 0;
          return `<article class="sp-admin-performance-row">
            <div class="sp-admin-performance-heading"><strong><span class="sp-admin-rank">${i+1}</span>${esc(p.display_name)}</strong><span>${Number(p.views||0).toLocaleString()} views</span></div>
            <div class="sp-admin-view-track" aria-label="${Number(p.views||0)} profile views"><i style="width:${width}%"></i></div>
            <div class="sp-admin-performance-facts">
              <span><b>${Number(p.unique_views||0).toLocaleString()}</b> visitor-days</span>
              <span><b>${Number(p.outbound_clicks||0).toLocaleString()}</b> outbound clicks · ${clickRate(p)} click rate</span>
              <span><b>${Number(p.website_clicks||0).toLocaleString()}</b> website</span>
              <span><b>${Number(p.social_clicks||0).toLocaleString()}</b> social</span>
              <span><b>${Number(p.media_clicks||0).toLocaleString()}</b> media</span>
              <span><b>${Number(p.featured_impressions||0).toLocaleString()}</b> featured impressions</span>
              <span><b>${Number(p.player_interactions||0).toLocaleString()}</b> plays · <b>${Number(p.completed_plays||0).toLocaleString()}</b> completed (YouTube)</span>
            </div>
          </article>`;
        }).join("") : "<p class='cc-muted'>Engagement will appear when visitors start exploring profiles.</p>"}</div>`;
    }
    const updatedAt = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    feedback.textContent = analyticsUnavailable
      ? `Spotlight profiles loaded · analytics temporarily unavailable · Updated ${updatedAt}`
      : `Spotlight profiles and views updated · ${updatedAt}`;
    return true;
  } catch (error) {
    feedback.textContent = error.message;
    // Let the Overview distinguish a failed refresh from a genuinely empty Spotlight list.
    window.dispatchEvent(new CustomEvent("boztik:spotlight-error", { detail: { message: error.message } }));
    return false;
  } finally {
    spotlightLoadInProgress = false;
    if (refreshButton) {
      refreshButton.disabled = false;
      refreshButton.removeAttribute("aria-busy");
      refreshButton.textContent = "Refresh";
    }
    if (spotlightRefreshQueued) {
      spotlightRefreshQueued = false;
      void load({ silent: true });
    }
  }
}

function openNewProfile() {
  editForm.reset();
  editForm.elements.id.value = "";
  $("sp-profile-image-preview").textContent = "Save the profile first, then upload its logo or photograph.";
  $("sp-profile-image-status").textContent = "";
  $("sp-gallery-images").value = "";
  $("sp-gallery-image-list").textContent = "Save the profile first, then add showcase images.";
  $("sp-gallery-upload").disabled = true;
  $("sp-gallery-status").textContent = "";
  updatePublicationEmail(null);
  galleryPreviewUrls.forEach(url => URL.revokeObjectURL(url));
  galleryPreviewUrls = [];
  $("sp-profile-feature").checked = false;
  setAdminDownloadRows([]);
  clearFormStatus();
  applyPublishGate("");
  editForm.hidden = false;
  editForm.scrollIntoView({ behavior: "smooth", block: "center" });
}

function openEditor(profile) {
  editForm.elements.id.value = profile.id;
  editForm.elements.display_name.value = profile.display_name || "";
  editForm.elements.tagline.value = profile.tagline || "";
  editForm.elements.description.value = profile.description || "";
  editForm.elements.category.value = profile.category || "other";
  editForm.elements.website_url.value = profile.website_url || "";
  editForm.elements.contact_email.value = profile.contact_email || "";
  editForm.elements.song_url.value = profile.song?.url || "";
  editForm.elements.video_url.value = profile.video?.url || "";
  $("sp-profile-feature").checked = Boolean(profile.featured);
  clearFormStatus();
  applyPublishGate(profile.id, publishState(profile));
  for (const key of ["youtube", "twitch", "instagram", "tiktok", "facebook", "linkedin", "x", "spotify", "pinterest"]) editForm.elements[key].value = profile.social_links?.[key] || "";
  setAdminDownloadRows(normaliseDownloadLinks(profile.download_links));
  editForm.hidden = false;
  const preview = $("sp-profile-image-preview");
  preview.textContent = "Loading image…";
  fetch(config.apiBaseUrl + "/api/admin/spotlight/profile/" + encodeURIComponent(profile.id) + "/image", { headers: authHeaders() })
    .then(async response => {
      if (!response.ok) throw new Error("No image uploaded");
      const blob = await response.blob();
      preview.innerHTML = '<img alt="Current Spotlight profile image" src="' + URL.createObjectURL(blob) + '">';
    })
    .catch(() => { preview.textContent = "No image uploaded"; });
  $("sp-profile-image").value = "";
  $("sp-profile-image-status").textContent = "";
  $("sp-gallery-images").value = "";
  $("sp-gallery-status").textContent = "";
  updatePublicationEmail(profile);
  loadGallery(profile);
  editForm.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function loadGallery(profile) {
  const list = $("sp-gallery-image-list");
  const uploadButton = $("sp-gallery-upload");
  galleryPreviewUrls.forEach(url => URL.revokeObjectURL(url));
  galleryPreviewUrls = [];
  list.replaceChildren();
  uploadButton.disabled = !profile.id;
  if (!profile.id) {
    list.textContent = "Save the profile first, then add showcase images.";
    return;
  }
  const positions = Array.isArray(profile.gallery_positions) ? profile.gallery_positions : [];
  if (!positions.length) {
    list.textContent = "No additional images uploaded.";
    return;
  }
  for (const position of positions) {
    const item = document.createElement("div");
    item.className = "sp-gallery-admin-item";
    item.textContent = "Loading image " + position + "…";
    list.append(item);
    try {
      const response = await fetch(config.apiBaseUrl + "/api/admin/spotlight/profile/" + encodeURIComponent(profile.id) + "/gallery/" + position, { headers: authHeaders() });
      if (!response.ok) throw new Error("Image " + position + " could not be loaded.");
      const url = URL.createObjectURL(await response.blob());
      galleryPreviewUrls.push(url);
      const image = document.createElement("img");
      image.src = url;
      image.alt = "Spotlight showcase image " + position;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "cc-btn";
      remove.textContent = "Remove image " + position;
      remove.addEventListener("click", async () => {
        remove.disabled = true;
        $("sp-gallery-status").textContent = "Removing image…";
        try {
          await api("/api/admin/spotlight/profile/" + encodeURIComponent(profile.id) + "/gallery/" + position, { method: "DELETE" });
          await load();
          const updated = profiles.find(item => item.id === profile.id);
          if (updated) await loadGallery(updated);
          $("sp-gallery-status").textContent = "Image removed and shared storage accounting updated.";
        } catch (error) {
          $("sp-gallery-status").textContent = error.message;
          remove.disabled = false;
        }
      });
      item.replaceChildren(image, remove);
      item.className = "sp-gallery-admin-item";
    } catch (error) {
      item.textContent = error.message;
      item.classList.add("is-error");
    }
  }
}

$("sp-admin-new").addEventListener("click", openNewProfile);

const adminDownloadsList = $("sp-admin-downloads-list");
const adminDownloadsClear = $("sp-admin-downloads-clear");

function syncAdminDownloadControls() {
  if (!adminDownloadsList) return;
  const rows = [...adminDownloadsList.querySelectorAll(".sp-admin-download-row")];
  if (adminDownloadsClear) adminDownloadsClear.hidden = rows.length === 0;
  rows.forEach((row, index) => {
    const up = row.querySelector("[data-dl-up]");
    const down = row.querySelector("[data-dl-down]");
    if (up) up.disabled = index === 0;
    if (down) down.disabled = index === rows.length - 1;
  });
}

function addAdminDownloadRow(item = { type: "generic", url: "", label: "" }) {
  if (!adminDownloadsList || adminDownloadsList.children.length >= 10) return;
  const type = DOWNLOAD_TYPE_META[item?.type] ? item.type : "generic";
  const row = document.createElement("div");
  row.className = "sp-admin-download-row";

  const typeLabel = document.createElement("label");
  typeLabel.textContent = "Destination type";
  const select = document.createElement("select");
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
  urlInput.maxLength = 500;
  urlInput.required = true;
  urlInput.value = item?.url || "";
  urlInput.placeholder = DOWNLOAD_TYPE_META[type].placeholder;
  urlLabel.append(urlInput);

  const labelWrap = document.createElement("label");
  labelWrap.textContent = "Button label (optional)";
  const labelInput = document.createElement("input");
  labelInput.type = "text";
  labelInput.maxLength = 48;
  labelInput.value = item?.label || "";
  labelInput.placeholder = DOWNLOAD_TYPE_META[type].defaultLabel;
  labelWrap.append(labelInput);

  select.addEventListener("change", () => {
    const meta = DOWNLOAD_TYPE_META[select.value] || DOWNLOAD_TYPE_META.generic;
    urlInput.placeholder = meta.placeholder;
    labelInput.placeholder = meta.defaultLabel;
  });

  const controls = document.createElement("div");
  controls.className = "sp-admin-download-controls";
  const up = document.createElement("button");
  up.type = "button";
  up.className = "cc-btn";
  up.dataset.dlUp = "1";
  up.setAttribute("aria-label", "Move download up");
  up.textContent = "↑";
  up.addEventListener("click", () => {
    const prev = row.previousElementSibling;
    if (prev) { adminDownloadsList.insertBefore(row, prev); syncAdminDownloadControls(); }
  });

  const down = document.createElement("button");
  down.type = "button";
  down.className = "cc-btn";
  down.dataset.dlDown = "1";
  down.setAttribute("aria-label", "Move download down");
  down.textContent = "↓";
  down.addEventListener("click", () => {
    const next = row.nextElementSibling;
    if (next) { adminDownloadsList.insertBefore(next, row); syncAdminDownloadControls(); }
  });

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "cc-btn sp-delete";
  remove.textContent = "Remove";
  remove.addEventListener("click", () => { row.remove(); syncAdminDownloadControls(); });

  controls.append(up, down, remove);
  row.append(typeLabel, urlLabel, labelWrap, controls);
  adminDownloadsList.append(row);
  syncAdminDownloadControls();
}

function setAdminDownloadRows(links) {
  if (!adminDownloadsList) return;
  adminDownloadsList.replaceChildren();
  (Array.isArray(links) ? links : []).forEach(item => addAdminDownloadRow(item));
  syncAdminDownloadControls();
}

function collectAdminDownloadLinks() {
  if (!adminDownloadsList) return { links: [], error: "", focus: null };
  const links = [];
  for (const row of adminDownloadsList.querySelectorAll(".sp-admin-download-row")) {
    const select = row.querySelector("select");
    const urlInput = row.querySelector('input[type="url"]');
    const labelInput = row.querySelector('input[type="text"]');
    const type = select.value;
    urlInput.value = normaliseWebsiteUrl(urlInput.value);
    const url = safeDownloadUrl(type, urlInput.value);
    if (!url) {
      return {
        links: [],
        error: DOWNLOAD_TYPE_META[type]?.hint || "Enter a valid HTTPS download URL.",
        focus: urlInput
      };
    }
    const label = cleanDownloadLabel(labelInput.value);
    links.push(label ? { type, url, label } : { type, url });
  }
  return { links, error: "", focus: null };
}

document.querySelectorAll("[data-admin-download-add]").forEach(btn => {
  btn.addEventListener("click", () => {
    addAdminDownloadRow({ type: btn.dataset.adminDownloadAdd, url: "", label: "" });
    adminDownloadsList?.lastElementChild?.querySelector('input[type="url"]')?.focus();
  });
});

adminDownloadsClear?.addEventListener("click", () => {
  setAdminDownloadRows([]);
});

// Accept pasted domains and add HTTPS before validating or saving.
function normaliseProfileUrls() {
  for (const input of editForm.querySelectorAll('input[type="url"]')) input.value = normaliseWebsiteUrl(input.value);
}
editForm.addEventListener("focusout", event => {
  const input = event.target;
  if (input instanceof HTMLInputElement && input.type === "url") input.value = normaliseWebsiteUrl(input.value);
}, true);


/* Private application review dialog: all applicant-supplied content is escaped,
   and external destinations are rendered as explicit HTTPS links. */
const reviewModal = document.createElement("div");
reviewModal.className = "sp-review-modal";
reviewModal.hidden = true;
reviewModal.innerHTML = `
  <div class="sp-review-backdrop" data-review-close></div>
  <section class="sp-review-card" role="dialog" aria-modal="true" aria-labelledby="sp-review-title" tabindex="-1">
    <button type="button" class="sp-review-close" data-review-close aria-label="Close review">×</button>
    <span class="cc-eyebrow">Private application review</span>
    <h2 id="sp-review-title">Review application</h2>
    <div id="sp-review-content" class="sp-review-content">Loading application…</div>
    <div id="sp-review-decline-panel" class="sp-review-decline-panel" hidden>
      <p class="sp-review-note">If an email address is available, confirming opens a pre-filled email draft for you to review and send. If no email is available, the application and its images are deleted after confirmation.</p>
      <label for="sp-review-decline-reason">Reason for declining (at least 10 characters)</label>
      <textarea id="sp-review-decline-reason" rows="4" maxlength="1000" placeholder="Explain why the application cannot be approved."></textarea>
      <div class="sp-review-actions">
        <button type="button" class="cc-btn" data-review-cancel-decline>Back</button>
        <button type="button" class="cc-btn sp-decline" data-review-confirm-decline>Confirm decline</button>
      </div>
    </div>
    <div id="sp-review-info-panel" class="sp-review-decline-panel" hidden>
      <label for="sp-review-info-note">What do you need from the applicant? (at least 10 characters; they will see this and be emailed)</label>
      <textarea id="sp-review-info-note" rows="4" maxlength="1000" placeholder="e.g. Please link a portfolio or confirm the website is yours."></textarea>
      <div class="sp-review-actions">
        <button type="button" class="cc-btn" data-review-cancel-info>Back</button>
        <button type="button" class="cc-btn sp-approve" data-review-confirm-info>Send request</button>
      </div>
    </div>
    <div id="sp-review-actions" class="sp-review-actions">
      <button type="button" class="cc-btn" data-review-close>Close</button>
      <button type="button" class="cc-btn" data-review-info>Request information</button>
      <button type="button" class="cc-btn sp-approve" data-review-approve>Approve application</button>
      <button type="button" class="cc-btn sp-decline" data-review-decline>Decline application</button>
    </div>
    <p id="sp-review-status" role="status" aria-live="polite"></p>
  </section>`;
document.body.append(reviewModal);
const reviewContent = reviewModal.querySelector("#sp-review-content");
const reviewStatus = reviewModal.querySelector("#sp-review-status");
const reviewDeclinePanel = reviewModal.querySelector("#sp-review-decline-panel");
const reviewActionsPanel = reviewModal.querySelector("#sp-review-actions");
const reviewInfoPanel = reviewModal.querySelector("#sp-review-info-panel");
let activeReviewProfile = null;
let reviewObjectUrls = [];
let reviewOpener = null;
let reviewOpenerProfileId = "";
function closeReviewModal() {
  reviewModal.hidden = true;
  reviewObjectUrls.forEach(url => URL.revokeObjectURL(url));
  reviewObjectUrls = [];
  activeReviewProfile = null;
  const opener = reviewOpener?.isConnected
    ? reviewOpener
    : reviewOpenerProfileId
      ? list.querySelector(`button[data-action="review"][data-id="${CSS.escape(reviewOpenerProfileId)}"]`)
      : null;
  reviewOpener = null;
  reviewOpenerProfileId = "";
  if (opener?.isConnected) opener.focus();
  else list.focus?.();
}
function focusReviewRow(profileId) {
  const button = list.querySelector(`button[data-action="review"][data-id="${CSS.escape(profileId)}"]`);
  if (button) button.focus();
  else { list.setAttribute("tabindex", "-1"); list.focus(); }
}
function reviewLink(label, url) {
  if (!url) return "";
  return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>`;
}
const EVENT_LABELS = { submitted: "Application submitted", mark_read: "Marked as read", start_review: "Review started", request_info: "Information requested", info_received: "Applicant replied", approve: "Approved", decline: "Declined", publish: "Published", expire: "Expired" };
/** Terms acceptance and the information-request exchange. All values are escaped. */
function applicantDialogue(profile) {
  const terms = profile.terms_accepted_at
    ? `Accepted terms version ${esc(profile.terms_version || "?")} on ${esc(new Date(profile.terms_accepted_at * 1000).toLocaleString())}`
    : "No terms record (created by an administrator or before terms were recorded)";
  let exchange = "";
  if (profile.info_request_note) {
    exchange = `<p><strong>You asked</strong> (${esc(new Date(profile.info_requested_at * 1000).toLocaleString())}):</p><p class="sp-review-description">${esc(profile.info_request_note)}</p>` +
      (profile.awaiting_applicant ? `<p><span class="sp-admin-status-badge is-waiting">Waiting for applicant reply</span></p>`
        : profile.info_response_note ? `<p><strong>Applicant replied</strong> (${esc(new Date(profile.info_responded_at * 1000).toLocaleString())}):</p><p class="sp-review-description">${esc(profile.info_response_note)}</p>` : "");
  }
  return `<section><h4>Applicant communication</h4><p>${terms}</p>${exchange || "<p>No information has been requested.</p>"}</section>`;
}
async function loadReviewEvents(id) {
  const target = reviewContent.querySelector("#sp-review-events");
  try {
    const data = await api("/api/admin/spotlight/profile/" + encodeURIComponent(id) + "/events");
    const events = (data.events || []).slice().reverse();
    target.replaceChildren(...(events.length ? events : [{ action: "", created_at: 0 }]).map(event => {
      const li = document.createElement("li");
      li.textContent = event.action
        ? new Date(event.created_at * 1000).toLocaleString() + " · " + (EVENT_LABELS[event.action] || event.action) + " · " + event.actor + (event.action === "request_info" || event.action === "decline" ? " · " + (event.reason || "") : "")
        : "No events recorded.";
      return li;
    }));
  } catch { target.textContent = "Audit log unavailable."; }
}
async function openReviewModal(profile) {
  reviewOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  reviewOpenerProfileId = profile.id;
  activeReviewProfile = profile;
  reviewModal.hidden = false;
  reviewContent.innerHTML = "<p>Loading private application details…</p>";
  reviewStatus.textContent = "";
  reviewDeclinePanel.hidden = true;
  reviewInfoPanel.hidden = true;
  reviewActionsPanel.hidden = false;
  reviewObjectUrls.forEach(url => URL.revokeObjectURL(url));
  reviewObjectUrls = [];
  if (profile.application_status === "new") {
    try {
      await api("/api/admin/spotlight/profile/" + encodeURIComponent(profile.id) + "/review", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start_review" })
      });
      await load();
      profile = profiles.find(item => item.id === profile.id) || profile;
      activeReviewProfile = profile;
    } catch (error) {
      reviewStatus.textContent = "Could not mark this application as under review: " + error.message;
    }
  }
  const socials = Object.entries(profile.social_links || {}).map(([key, value]) => reviewLink(key, value)).join("");
  const downloads = normaliseDownloadLinks(profile.download_links).map(item => reviewLink((DOWNLOAD_TYPE_META[item.type]?.name || item.type) + (item.label ? " · " + item.label : ""), item.url)).join("");
  const song = profile.song?.url ? reviewLink("Spotify " + (profile.song.type || "track") + (profile.song.verified === false ? " (unverified: Spotify was unreachable)" : "") + ": " + (profile.song.title || "Open link"), profile.song.url) : "";
  let videoEmbed = "";
  const video = profile.video;
  if (video?.platform === "youtube" && video.kind === "video" && /^[A-Za-z0-9_-]{11}$/.test(video.id || "")) {
    videoEmbed = "https://www.youtube-nocookie.com/embed/" + video.id + "?controls=1&rel=0";
  } else if (video?.platform === "twitch" && video.kind === "channel" && /^[a-z0-9_]{3,25}$/.test(video.id || "")) {
    videoEmbed = "https://player.twitch.tv/?channel=" + encodeURIComponent(video.id) + "&parent=www.boztik.com&autoplay=false";
  } else if (video?.platform === "twitch" && video.kind === "video" && /^\d{5,20}$/.test(video.id || "")) {
    videoEmbed = "https://player.twitch.tv/?video=v" + video.id + "&parent=www.boztik.com&autoplay=false";
  } else if (video?.platform === "twitch" && video.kind === "clip" && /^[A-Za-z0-9_-]{5,80}$/.test(video.id || "")) {
    videoEmbed = "https://clips.twitch.tv/embed?clip=" + encodeURIComponent(video.id) + "&parent=www.boztik.com";
  }
  const videoPreview = videoEmbed ? `<section><h4>Applicant's featured video · ${esc(video.platform.toUpperCase())}</h4><div class="sp-review-video"><iframe title="Private review preview of applicant video" src="${esc(videoEmbed)}" loading="lazy" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></div><p>Review the actual content, audio, quality and suitability before approving this application. Player controls are provided by the platform.</p>${reviewLink("Open original video", video.url)}</section>` : (video?.url ? `<section><h4>Featured video link</h4>${reviewLink("Open submitted video", video.url)}<p>The submitted link could not be embedded. Check it manually before making a decision.</p></section>` : "");
  const type = promotionType(profile), state = lifecycle(profile);
  const when = seconds => seconds ? new Date(seconds * 1000).toLocaleString() : "—";
  const weeklyHistory = (profile.weekly_history || []).map(w => `<li>Feature of the Week: week of ${esc(w.week_start)} (${esc(w.status)})</li>`);
  const earlier = profile.contact_email ? profiles.filter(p => p.id !== profile.id && p.contact_email === profile.contact_email) : [];
  const history = [
    ...weeklyHistory,
    ...(profile.featured_impressions_total ? [`<li>Shown in featured placements ${Number(profile.featured_impressions_total).toLocaleString()} time(s), last on ${esc(profile.featured_last_day || "—")}</li>`] : []),
    ...earlier.map(p => `<li>Other record with the same email: ${esc(p.display_name)} · ${esc(lifecycle(p).label)} · submitted ${esc(when(p.created_at))}</li>`),
  ];
  // A Worker that predates this screen sends no history fields: say so rather than claim there is no history.
  const historyKnown = Array.isArray(profile.weekly_history);
  const historyNote = historyKnown ? "No previous Spotlight history is recorded." : "Weekly and featured history will show once the Worker is updated.";
  reviewContent.innerHTML = `
    <div class="sp-review-banner sp-review-banner-${type.key}">
      <em class="sp-type sp-type-${type.key}">${type.badge}</em><em class="sp-state sp-state-${state.key}">${esc(state.label)}</em>
      <p><strong>Requested: ${esc(type.label)}.</strong> ${type.key === "both" ? `Approving here approves the 30-day listing only. Feature of the Week is ${esc(editorialStatusLabel(profile))}; review it under Editorial candidates.` : "No Feature of the Week consideration was requested."}</p>
    </div>
    <div class="sp-review-identity">
      <div class="sp-review-avatar" id="sp-review-avatar">Loading image…</div>
      <div><h3>${esc(profile.display_name)}</h3><p>${esc(profile.tagline)}</p><span>${esc((profile.category || "other").replace(/-/g," "))} · Submitted ${esc(new Date(profile.created_at * 1000).toLocaleString())}</span></div>
    </div>
    <dl class="sp-review-facts">
      <div><dt>Submitted</dt><dd>${esc(when(profile.created_at))}</dd></div>
      <div><dt>Application status</dt><dd>${esc((profile.application_status || profile.status || "").replace(/_/g, " "))}</dd></div>
      <div><dt>Listing period</dt><dd>${profile.published_at ? esc(when(profile.published_at)) + " to " + esc(when(profile.listing_expires_at)) : profile.listing_expires_at ? "Ends " + esc(when(profile.listing_expires_at)) : "Not published"}</dd></div>
      <div><dt>Featured now</dt><dd>${profile.featured ? "Yes" : "No"}</dd></div>
      <div><dt>Contact email</dt><dd>${profile.contact_email ? `<a href="mailto:${esc(profile.contact_email)}">${esc(profile.contact_email)}</a>` : "Not supplied"}</dd></div>
      <div><dt>Website</dt><dd>${reviewLink(profile.website_url, profile.website_url) || "Not supplied"}</dd></div>
    </dl>
    <section><h4>About the applicant</h4><p class="sp-review-description">${esc(profile.description || "No description supplied.")}</p></section>
    <section><h4>Website and social profiles</h4><div class="sp-review-links">${socials || "<span>No social links supplied.</span>"}${song}</div></section>
    ${downloads ? `<section><h4>Submitted download links</h4><div class="sp-review-links">${downloads}</div></section>` : ""}
    ${videoPreview}
    <section><h4>Previous Spotlight history</h4>${history.length ? `<ul>${history.join("")}</ul>` : ""}${!history.length || !historyKnown ? `<p>${historyNote}</p>` : ""}</section>
    ${applicantDialogue(profile)}
    <section><h4>Showcase images</h4><div id="sp-review-gallery" class="sp-review-gallery"><span>Loading showcase images…</span></div></section>
    <section><h4>Audit log</h4><ol id="sp-review-events" class="sp-review-events"><li>Loading…</li></ol></section>`;
  loadReviewEvents(profile.id);
  const loadPrivateImage = async (path, alt, target) => {
    try {
      const response = await fetch(config.apiBaseUrl + path, { headers: authHeaders() });
      if (!response.ok) throw new Error("Image unavailable");
      const url = URL.createObjectURL(await response.blob());
      reviewObjectUrls.push(url);
      const img = document.createElement("img");
      img.src = url; img.alt = alt;
      target.replaceChildren(img);
    } catch { target.textContent = "Image unavailable"; }
  };
  const avatar = reviewContent.querySelector("#sp-review-avatar");
  const gallery = reviewContent.querySelector("#sp-review-gallery");
  await loadPrivateImage("/api/admin/spotlight/profile/" + encodeURIComponent(profile.id) + "/image", "Applicant logo or profile image", avatar);
  const positions = Array.isArray(profile.gallery_positions) ? profile.gallery_positions : [];
  gallery.replaceChildren();
  if (!positions.length) gallery.textContent = "No additional showcase images supplied.";
  else for (const position of positions) {
    const tile = document.createElement("div");
    tile.className = "sp-review-gallery-item";
    tile.textContent = "Loading…";
    gallery.append(tile);
    await loadPrivateImage("/api/admin/spotlight/profile/" + encodeURIComponent(profile.id) + "/gallery/" + position, "Applicant showcase image " + position, tile);
  }
  reviewModal.querySelector("[data-review-approve]").hidden = !["new","under_review"].includes(profile.application_status);
  reviewModal.querySelector("[data-review-decline]").hidden = !["new","under_review"].includes(profile.application_status);
  reviewModal.querySelector("[data-review-info]").hidden = !["new","under_review"].includes(profile.application_status);
  reviewModal.querySelector(".sp-review-close")?.focus();
}
reviewModal.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeReviewModal();
    return;
  }
  if (event.key !== "Tab") return;
  const focusable = [...reviewModal.querySelectorAll('button:not([disabled]):not([hidden]), a[href], textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter(element => element.getClientRects().length);
  if (!focusable.length) { event.preventDefault(); reviewModal.querySelector(".sp-review-card")?.focus(); return; }
  const first = focusable[0], last = focusable[focusable.length - 1];
  if (event.shiftKey && (document.activeElement === first || !reviewModal.contains(document.activeElement))) {
    event.preventDefault(); last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || !reviewModal.contains(document.activeElement))) {
    event.preventDefault(); first.focus();
  }
});

reviewModal.addEventListener("click", async event => {
  const target = event.target.closest("[data-review-close],[data-review-approve],[data-review-decline],[data-review-cancel-decline],[data-review-confirm-decline],[data-review-info],[data-review-cancel-info],[data-review-confirm-info]");
  if (!target) return;
  if (target.hasAttribute("data-review-close")) { closeReviewModal(); return; }
  if (!activeReviewProfile) return;
  if (target.hasAttribute("data-review-decline")) {
    reviewDeclinePanel.hidden = false; reviewActionsPanel.hidden = true;
    reviewModal.querySelector("#sp-review-decline-reason").focus(); return;
  }
  if (target.hasAttribute("data-review-info")) {
    reviewInfoPanel.hidden = false; reviewActionsPanel.hidden = true;
    reviewModal.querySelector("#sp-review-info-note").focus(); return;
  }
  if (target.hasAttribute("data-review-cancel-info")) {
    reviewInfoPanel.hidden = true; reviewActionsPanel.hidden = false; return;
  }
  if (target.hasAttribute("data-review-confirm-info")) {
    const reviewedProfileId = activeReviewProfile.id;
    const note = reviewModal.querySelector("#sp-review-info-note").value.trim();
    if (note.length < 10) { reviewStatus.textContent = "Please say what you need (at least 10 characters)."; return; }
    target.disabled = true;
    try {
      const result = await api("/api/admin/spotlight/profile/" + encodeURIComponent(activeReviewProfile.id) + "/review", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "request_info", note })
      });
      closeReviewModal(); await load(); focusReviewRow(reviewedProfileId);
      feedback.textContent = result.email_queued ? "Information requested. The applicant has been emailed and can reply from their private status link." : "Information requested. No contact email is on file, so the applicant can only see this on their status link.";
    } catch (error) { reviewStatus.textContent = error.message; } finally { target.disabled = false; }
    return;
  }
  if (target.hasAttribute("data-review-cancel-decline")) {
    reviewDeclinePanel.hidden = true; reviewActionsPanel.hidden = false; return;
  }
  const profile = activeReviewProfile;
  if (target.hasAttribute("data-review-approve")) {
    target.disabled = true;
    try {
      await api("/api/admin/spotlight/profile/" + encodeURIComponent(profile.id) + "/review", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve" })
      });
      closeReviewModal(); await load(); focusReviewRow(profile.id);
      feedback.textContent = "Application approved. Publish it separately within 72 hours.";
    } catch (error) { reviewStatus.textContent = error.message; target.disabled = false; }
    return;
  }
  if (target.hasAttribute("data-review-confirm-decline")) {
    const reason = reviewModal.querySelector("#sp-review-decline-reason").value.trim();
    if (reason.length < 10) { reviewStatus.textContent = "Please provide a reason of at least 10 characters."; return; }
    target.disabled = true;
    try {
      await api("/api/admin/spotlight/profile/" + encodeURIComponent(profile.id) + "/review", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "decline", reason })
      });
      if (profile.contact_email) {
        const subject = "Update on your Boztik Spotlight application";
        const body = `Hello ${profile.display_name},\n\nThank you for applying for Boztik Spotlight. Unfortunately, we are unable to approve your application at this time.\n\nReason: ${reason}\n\nYou are welcome to review your submission and contact us if you have questions.\n\nThe Boztik team\nhttps://www.boztik.com/`;
        window.location.href = "mailto:" + encodeURIComponent(profile.contact_email) + "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
        closeReviewModal(); await load(); focusReviewRow(profile.id);
        feedback.textContent = "Application declined. Your email app should open with the applicant’s address and your reason ready to review and send.";
      } else {
        await api("/api/admin/spotlight/profile/" + encodeURIComponent(profile.id), { method: "DELETE" });
        closeReviewModal(); await load(); focusReviewRow(profile.id);
        feedback.textContent = "Application declined. No email was supplied, so the profile and all its images were permanently deleted.";
      }
    } catch (error) { reviewStatus.textContent = error.message; target.disabled = false; }
  }
});

list.addEventListener("click", async event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;
  const profile = profiles.find(item => item.id === id);
  if (!profile) return;
  if (action === "stats") { reportPanel.open(profile, button); return; }
  if (action === "renewal") { reportPanel.open(profile, button, { renewal: true }); return; }
  if (action === "feature") { featuredPanel.open(id, button); return; }
  if (action === "unfeature") { featuredPanel.remove(id); return; }
  if (action === "edit") { openEditor(profile); return; }
  if (action === "review") { openReviewModal(profile); return; }
  if (action === "delete" && !confirm("Permanently delete this profile and its analytics? This cannot be undone.")) return;

  button.disabled = true;
  feedback.textContent = "Updating profile…";
  try {
    if (action === "delete") {
      await api("/api/admin/spotlight/profile/" + encodeURIComponent(id), { method: "DELETE" });
    } else if (["mark-read", "start-review", "approve"].includes(action)) {
      await api("/api/admin/spotlight/profile/" + encodeURIComponent(id) + "/review", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: action === "mark-read" ? "mark_read" : action === "start-review" ? "start_review" : action,
          
        })
      });
    } else {
      const body = action === "publish" ? { status: "published" }
        : action === "archive" ? { status: "archived" }
        : action === "feature" ? { featured: true } : { featured: false };
      await api("/api/admin/spotlight/profile/" + encodeURIComponent(id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
    }
    await load();
    if (action === "delete") feedback.textContent = "Profile and its images deleted; shared storage accounting was reconciled.";
    else if (action === "start-review") feedback.textContent = "Application marked as under review.";
    else if (action === "approve") feedback.textContent = "Application approved. Publish it separately within 72 hours.";
    else if (action === "mark-read") feedback.textContent = "Application marked as read.";
    else if (action === "publish") feedback.textContent = "✓ Profile is live on the Boztik Spotlight directory for 30 days.";
  } catch (error) {
    feedback.textContent = error.message;
    button.disabled = false;
  }
});

$("sp-admin-publish").addEventListener("click", async () => {
  const id = editForm.elements.id.value;
  if (!id) {
    showFormStatus("error", "Save the profile draft first, then publish it.");
    return;
  }
  const button = $("sp-admin-publish");
  const name = editForm.elements.display_name.value.trim() || "Profile";
  button.disabled = true;
  showFormStatus("info", "Publishing profile…");
  try {
    const result = await api("/api/admin/spotlight/profile/" + encodeURIComponent(id), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      // Publishing never changes who is featured; use the Main featured creator panel for that.
      body: JSON.stringify({ status: "published" })
    });
    if (result?.profile?.status !== "published") throw new Error("The server did not confirm that the profile is live. Refresh and check its status.");
    await load();
    const publishedProfile = profiles.find(item => item.id === id);
    if (publishedProfile) updatePublicationEmail(publishedProfile);
    showFormStatus("success", "✓ " + name + " is now live in the Boztik Spotlight directory. The homepage featured creator was not changed.");
    button.textContent = "Apply live settings";
  } catch (error) {
    showFormStatus("error", "Could not publish: " + describeSaveError(error));
  } finally {
    button.disabled = false;
  }
});

editForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (editForm.dataset.saving === "true") return;
  normaliseProfileUrls();
  const draft = Object.fromEntries(new FormData(editForm).entries());
  const problem = validateSpotlightDraft(draft);
  if (problem) {
    showFormStatus("error", problem);
    return;
  }
  const downloadResult = collectAdminDownloadLinks();
  if (downloadResult.error) {
    showFormStatus("error", downloadResult.error);
    downloadResult.focus?.focus();
    return;
  }
  if (!editForm.checkValidity()) {
    const invalid = editForm.querySelector(":invalid");
    const label = invalid?.closest("label")?.firstChild?.textContent?.trim();
    showFormStatus("error", (label ? label + ": " : "") + (invalid?.validationMessage || "Please complete the required profile fields."));
    editForm.reportValidity();
    invalid?.focus();
    return;
  }
  const id = editForm.elements.id.value;
  const profile = profiles.find(item => item.id === id);
  if (id && !profile) {
    showFormStatus("error", "This profile is no longer in the manager list. Refresh Spotlight and try again.");
    return;
  }
  const form = new FormData(editForm);
  const social = { ...(profile?.social_links || {}) };
  for (const key of ["youtube", "twitch", "instagram", "tiktok", "facebook", "linkedin", "x", "spotify", "pinterest"]) {
    const value = String(form.get(key) || "").trim();
    if (value) social[key] = value;
    else delete social[key];
  }
  const body = {
    song_url: form.get("song_url"),
    video_url: form.get("video_url"),
    display_name: form.get("display_name"),
    tagline: form.get("tagline"),
    description: form.get("description"),
    category: form.get("category"),
    contact_email: form.get("contact_email"),
    website_url: form.get("website_url"),
    social_links: social,
    download_links: downloadResult.links
  };
  const save = editForm.querySelector('button[type="submit"]');
  editForm.dataset.saving = "true";
  save.disabled = true;
  showFormStatus("info", "Saving…");
  try {
    const request = spotlightProfileSaveRequest(id, body);
    const saved = await api(request.path, request.init);
    if (!saved?.profile?.id) throw new Error("The server did not confirm the saved profile. Refresh Spotlight before trying again.");
    const savedIndex = profiles.findIndex(item => item.id === saved.profile.id);
    if (savedIndex === -1) profiles.unshift(saved.profile);
    else profiles[savedIndex] = saved.profile;
    render();
    // The server has confirmed the save (it returned the stored profile), so publishing may unlock.
    editForm.elements.id.value = saved.profile.id;
    applyPublishGate(saved.profile.id, publishState(saved.profile));
    const refreshed = await load();
    const refreshedProfile = profiles.find(item => item.id === saved.profile.id);
    if (refreshedProfile) {
      await loadGallery(refreshedProfile);
      updatePublicationEmail(refreshedProfile);
    }
    showFormStatus("success", id
      ? refreshed ? "✓ Profile changes saved. Publish or apply live settings when ready." : "✓ Profile changes saved, but the list could not refresh. Use Refresh to sync."
      : refreshed ? "✓ Draft saved and added to the list below. Upload its logo or photograph, then select Publish profile when ready."
        : "✓ Draft saved, but the list could not refresh. Use Refresh to sync.");
  } catch (error) {
    showFormStatus("error", "Could not save the draft: " + describeSaveError(error));
  } finally {
    editForm.dataset.saving = "false";
    save.disabled = false;
  }
});


$("sp-profile-image-upload").addEventListener("click", async () => {
  const profileId = editForm.elements.id.value;
  const file = $("sp-profile-image").files[0];
  const status = $("sp-profile-image-status");
  if (!profileId) { status.textContent = "Save or select a profile first."; return; }
  if (!file) { status.textContent = "Choose an image first."; return; }
  if (file.size > 20 * 1024 * 1024) { status.textContent = "Choose a source image no larger than 20 MB."; return; }
  if (!["image/jpeg","image/png","image/webp"].includes(file.type)) { status.textContent = "Choose a JPG, PNG or WebP image."; return; }
  const button = $("sp-profile-image-upload");
  button.disabled = true; status.textContent = "Uploading and checking storage…";
  try {
    status.textContent = "Optimizing image…";
    const optimized = await prepareSpotlightImage(file);
    const response = await fetch(config.apiBaseUrl + "/api/admin/spotlight/profile/" + encodeURIComponent(profileId) + "/image", {
      method: "PUT", headers: { ...authHeaders(), "Content-Type": optimized.type }, body: optimized
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Image upload failed.");
    status.textContent = "Image uploaded. It will appear publicly when the profile is published.";
    const preview = $("sp-profile-image-preview"), url = URL.createObjectURL(optimized);
    preview.innerHTML = '<img alt="Uploaded Spotlight profile image" src="' + url + '">';
    await load();
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
});

$("sp-publication-email-copy").addEventListener("click", async () => {
  const message = $("sp-publication-email-body");
  const status = $("sp-publication-email-status");
  try {
    await navigator.clipboard.writeText([
      "To: " + $("sp-publication-email-to").value,
      "Subject: " + $("sp-publication-email-subject").value,
      "",
      message.value
    ].join("\n"));
    status.textContent = "Publication email copied. Send it manually from your email account.";
  } catch {
    message.focus();
    message.select();
    status.textContent = "Clipboard access was unavailable. The message is selected so you can copy it manually.";
  }
});

$("sp-gallery-upload").addEventListener("click", async () => {
  const profileId = editForm.elements.id.value;
  const files = Array.from($("sp-gallery-images").files || []);
  const status = $("sp-gallery-status");
  if (!profileId) { status.textContent = "Save or select a profile first."; return; }
  if (!files.length) { status.textContent = "Choose one or more images first."; return; }
  if (files.length > 2) { status.textContent = "Choose no more than two images at a time."; return; }
  if (files.some(file => file.size > 20 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(file.type))) {
    status.textContent = "Choose JPG, PNG or WebP source images no larger than 20 MB.";
    return;
  }
  const profile = profiles.find(item => item.id === profileId);
  if (!profile) { status.textContent = "Refresh Spotlight and select the profile again."; return; }
  const occupied = new Set(profile.gallery_positions || []);
  const slots = [1, 2].filter(position => !occupied.has(position));
  if (files.length > slots.length) {
    status.textContent = "This profile has room for " + slots.length + " more showcase image(s). Remove an image first to make space.";
    return;
  }
  const button = $("sp-gallery-upload");
  button.disabled = true;
  status.textContent = "Optimizing images and checking shared storage…";
  let uploaded = 0;
  try {
    for (let index = 0; index < files.length; index += 1) {
      const file = await prepareSpotlightImage(files[index]);
      const response = await fetch(config.apiBaseUrl + "/api/admin/spotlight/profile/" + encodeURIComponent(profileId) + "/gallery/" + slots[index], {
        method: "PUT", headers: { ...authHeaders(), "Content-Type": file.type }, body: file
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Showcase image upload failed.");
      uploaded += 1;
    }
    $("sp-gallery-images").value = "";
    await load();
    const updated = profiles.find(item => item.id === profileId);
    if (updated) await loadGallery(updated);
    status.textContent = uploaded + " showcase image(s) uploaded successfully.";
  } catch (error) {
    status.textContent = uploaded
      ? uploaded + " image(s) uploaded. " + error.message
      : error.message;
    await load();
    const updated = profiles.find(item => item.id === profileId);
    if (updated) await loadGallery(updated);
  } finally {
    button.disabled = false;
  }
});

$("sp-admin-edit-cancel").addEventListener("click", () => {
  editForm.reset();
  setAdminDownloadRows([]);
  editForm.hidden = true;
  clearFormStatus();
  $("sp-admin-publish").hidden = true;
  $("sp-admin-publish").disabled = true;
  galleryPreviewUrls.forEach(url => URL.revokeObjectURL(url));
  galleryPreviewUrls = [];
});
$("sp-admin-refresh").addEventListener("click", () => { void load(); });

// Keep new applications and engagement counts current without requiring a full
// Command Centre page reload. Pause polling in background tabs to avoid wasted calls.
const SPOTLIGHT_LIVE_REFRESH_MS = 30000;
let spotlightLiveRefreshTimer = null;
function startSpotlightLiveRefresh() {
  clearInterval(spotlightLiveRefreshTimer);
  spotlightLiveRefreshTimer = setInterval(() => {
    if (!document.hidden && getSession) void load({ silent: true });
  }, SPOTLIGHT_LIVE_REFRESH_MS);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void load({ silent: true });
});
window.addEventListener("boztik:refresh-spotlight", () => { void load(); });
// Direct navigation from the notification centre or Overview.
window.addEventListener("boztik:open-spotlight", async event => {
  const id = event.detail?.id;
  if (!profiles.some(item => item.id === id)) await load();
  const profile = profiles.find(item => item.id === id);
  if (profile) openReviewModal(profile);
});
startSpotlightLiveRefresh();

let authChangeVersion = 0;
function handleSpotlightAuthChange(session) {
  authChangeVersion += 1;
  if (session) {
    load();
  } else {
    feedback.textContent = "Sign in to manage Spotlight.";
    list.innerHTML = "";
    analytics.innerHTML = "";
    overview.clear();
    reportPanel.close();
    const overviewCount = $("stat-spotlight-active");
    if (overviewCount) overviewCount.textContent = "—";
    editForm.hidden = true;
  }
}

onAuthChange(handleSpotlightAuthChange);

// onAuthChange only subscribes to future changes; it does not emit the current
// session. Initialise the manager for administrators who are already signed in
// when the Command Centre loads.
getSession().then(session => {
  if (authChangeVersion === 0) {
    if (session) load();
    else {
      feedback.textContent = "Sign in to manage Spotlight.";
      list.innerHTML = "";
      analytics.innerHTML = "";
    }
  }
}).catch(error => {
  feedback.textContent = "Could not initialise Spotlight: " + error.message;
});
