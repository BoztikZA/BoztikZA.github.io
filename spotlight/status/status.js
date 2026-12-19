// Private applicant status page. The secret token lives in the URL fragment (never sent to servers or logs as a
// path/query) and is only ever sent in POST bodies. All text is rendered with textContent.
const API = "https://deliver-api.boztik.com/api/public/spotlight/owner";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const $ = id => document.getElementById(id);
const STEPS = ["Received", "In review", "Approved", "Live"];
const STAGES = new Set(["received", "in_review", "info_needed", "approved", "live", "declined", "expired"]);
const COPY = {
  received: ["We have your application.", "A person will start reviewing it soon. Reviews usually take up to 72 hours."],
  in_review: ["Your application is being reviewed.", "We will email you if we need anything else."],
  info_needed: ["We need a little more information.", "Reply below so we can finish the review."],
  approved: ["Approved. We are preparing your profile.", "Your profile will be published manually. You will not need to do anything."],
  live: ["Your profile is live.", "Thanks for being part of Boztik Spotlight."],
  declined: ["We could not publish this application.", "The reason is below. You are welcome to apply again."],
  expired: ["This application has expired.", "You are welcome to apply again."],
};
const STEP_INDEX = { received: 0, in_review: 1, info_needed: 1, approved: 2, live: 3 };
let ownerToken = "";
let loadInProgress = false;
let replyInProgress = false;
let perfRequest = 0;
let perfToken = "";
let perfDays = 30;

function readToken() {
  const match = /(?:^#|&)t=([A-Za-z0-9_-]{43})(?:&|$)/.exec(location.hash);
  if (match && TOKEN_PATTERN.test(match[1])) return match[1];
  try {
    const stored = localStorage.getItem("boztik-spotlight-owner") || "";
    return TOKEN_PATTERN.test(stored) ? stored : "";
  } catch { return ""; }
}

async function call(path, body, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(API + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
    const data = await response.json().catch(() => null);
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { ok: false, status: response.status, data: { error: "The server returned an invalid response. Please try again." } };
    }
    return { ok: response.ok && data.ok === true, status: response.status, data };
  } catch (error) {
    if (error && error.name === "AbortError") throw new Error("The request took too long. Check your connection and try again.");
    throw new Error("We could not reach the server. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
}

function validApplication(app) {
  return Boolean(app && typeof app === "object" && !Array.isArray(app)
    && typeof app.display_name === "string" && app.display_name.trim()
    && STAGES.has(app.stage));
}
function date(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return "";
  const parsed = new Date(value * 1000);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}
function safeCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

function render(app) {
  $("sp-status-state").hidden = true;
  $("sp-status-card").hidden = false;
  $("sp-status-name").textContent = app.display_name;
  const [headline, detail] = COPY[app.stage] || COPY.received;
  $("sp-status-headline").textContent = headline;
  const lines = [detail];
  if (app.stage === "declined" && typeof app.decline_reason === "string" && app.decline_reason) lines.push("Reason: " + app.decline_reason);
  const reviewDate = date(app.review_expires_at);
  const listingDate = date(app.listing_expires_at);
  if (reviewDate && ["received", "in_review", "info_needed"].includes(app.stage)) lines.push("Review window ends " + reviewDate + ".");
  if (listingDate) lines.push("Your listing runs until " + listingDate + ".");
  $("sp-status-detail").textContent = lines.join(" ");

  const steps = $("sp-status-steps");
  steps.replaceChildren();
  if (app.stage in STEP_INDEX) {
    const current = STEP_INDEX[app.stage];
    STEPS.forEach((label, index) => {
      const li = document.createElement("li");
      li.textContent = label;
      li.dataset.state = index < current || (app.stage === "live" && index === 3) ? "done" : index === current ? "current" : "todo";
      if (index === current) li.setAttribute("aria-current", "step");
      steps.append(li);
    });
  } else {
    const li = document.createElement("li");
    li.textContent = app.stage === "declined" ? "Not published" : "Expired";
    li.dataset.state = "problem";
    steps.append(li);
  }

  const reply = $("sp-status-reply");
  const info = app.info_request && typeof app.info_request === "object" ? app.info_request : null;
  const awaiting = Boolean(info && info.awaiting_reply === true);
  reply.hidden = !awaiting;
  if (awaiting) $("sp-info-note").textContent = typeof info.note === "string" ? info.note : "";
  if (info && !awaiting && info.reply) {
    const replied = date(info.replied_at);
    if (replied) $("sp-status-detail").textContent += " Your reply was sent on " + replied + ".";
  }
  const link = $("sp-status-public");
  const publicUrl = typeof app.public_url === "string" ? app.public_url : "";
  let safePublicUrl = "";
  try {
    const parsed = new URL(publicUrl);
    if (parsed.protocol === "https:" && parsed.hostname === "www.boztik.com" && parsed.pathname === "/spotlight/profile.html") safePublicUrl = parsed.href;
  } catch { /* malformed public link stays hidden */ }
  link.hidden = !safePublicUrl || app.stage !== "live";
  if (safePublicUrl && app.stage === "live") link.href = safePublicUrl;
}

function showLoadError(message, allowRetry = true) {
  const state = $("sp-status-state");
  state.replaceChildren(document.createTextNode(message));
  if (allowRetry) {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "sp-button sp-button-primary sp-status-retry";
    retry.textContent = "Try again";
    retry.addEventListener("click", load);
    state.append(document.createTextNode(" "), retry);
  }
  state.hidden = false;
  $("sp-status-card").hidden = true;
  $("sp-perf").hidden = true;
}

async function loadPerformance() {
  if (!perfToken) return;
  const requestId = ++perfRequest;
  const panel = $("sp-perf");
  const note = panel.querySelector(".sp-perf-note");
  try {
    const result = await call("/analytics", { token: perfToken, days: perfDays });
    if (requestId !== perfRequest) return;
    if (!result.ok || !result.data.analytics || typeof result.data.analytics !== "object") {
      panel.hidden = true;
      return;
    }
    const a = result.data.analytics;
    if (!a.totals || typeof a.totals !== "object" || !Array.isArray(a.series) || !Array.isArray(a.sources)) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    panel.querySelectorAll("[data-days]").forEach(b => b.setAttribute("aria-pressed", String(Number(b.dataset.days) === Number(a.range_days))));
    const stats = $("sp-perf-stats");
    stats.replaceChildren();
    for (const [key, label, description] of [
      ["featured_impressions", "Featured impressions", "Times you were on screen as a featured profile"],
      ["views", "Profile views", "Visits to your profile page"],
      ["link_clicks", "Link clicks", null],
      ["player_interactions", "Player plays", "Visitors who pressed play on the Featured page"],
      ["completed_plays", "Completed plays", "YouTube only"],
    ]) {
      const box = document.createElement("div");
      const dt = document.createElement("dt"); dt.textContent = label;
      const dd = document.createElement("dd"); dd.textContent = safeCount(a.totals[key]).toLocaleString();
      const detail = key === "link_clicks"
        ? "Website " + safeCount(a.totals.website_clicks) + " · Social " + safeCount(a.totals.social_clicks) + " · Media " + safeCount(a.totals.media_clicks)
        : key === "views" ? safeCount(a.totals.unique_views).toLocaleString() + " unique visitor-days" : description;
      if (detail) { const small = document.createElement("small"); small.textContent = detail; dd.append(small); }
      box.append(dt, dd); stats.append(box);
    }
    const series = a.series.filter(day => day && typeof day.day === "string").slice(-Number(a.range_days || perfDays));
    const max = Math.max(1, ...series.map(day => safeCount(day.views)));
    const bars = $("sp-perf-bars");
    bars.replaceChildren(...series.map(day => {
      const count = safeCount(day.views);
      const bar = document.createElement("i");
      bar.style.height = Math.round((count / max) * 100) + "%";
      bar.title = day.day + ": " + count + " view" + (count === 1 ? "" : "s");
      if (!count) bar.dataset.zero = "1";
      return bar;
    }));
    bars.setAttribute("aria-label", "Profile views per day over the last " + safeCount(a.range_days) + " days: " + safeCount(a.totals.views) + " in total");
    const names = { direct: "Direct or unknown", directory: "Spotlight directory", featured: "Featured page", search: "Search engines", social: "Social platforms", other: "Other websites" };
    $("sp-perf-sources").replaceChildren(...a.sources.filter(source => source && safeCount(source.views) > 0).map(source => {
      const li = document.createElement("li");
      const name = document.createElement("span"); name.textContent = names[source.source] || "Other";
      const count = document.createElement("b"); count.textContent = safeCount(source.views).toLocaleString();
      li.append(name, count); return li;
    }));
    if (!$("sp-perf-sources").children.length) {
      const li = document.createElement("li"); li.textContent = "No visits in this period yet."; $("sp-perf-sources").append(li);
    }
    if (note) note.textContent = "Numbers come from real visits to your public profile and the Featured page. Admin previews and automated traffic are excluded. Completed plays are only available for YouTube videos.";
  } catch {
    if (requestId !== perfRequest) return;
    panel.hidden = false;
    if (note) note.textContent = "Performance data is temporarily unavailable. Your application status is not affected; refresh to try again.";
  }
}

document.querySelectorAll("#sp-perf [data-days]").forEach(button => button.addEventListener("click", () => {
  const days = Number(button.dataset.days);
  if ([7, 30, 90].includes(days)) { perfDays = days; loadPerformance(); }
}));

$("sp-status-reply").addEventListener("submit", async event => {
  event.preventDefault();
  if (replyInProgress || !ownerToken) return;
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const button = form.querySelector("button");
  const output = $("sp-reply-status");
  replyInProgress = true;
  button.disabled = true;
  output.textContent = "Sending…";
  try {
    const sent = await call("/respond", { token: ownerToken, message: form.elements.message.value }, 30000);
    if (!sent.ok || !validApplication(sent.data.application)) {
      throw new Error(sent.data.error || "We could not confirm your reply. Refresh the page to check its status before trying again.");
    }
    form.reset();
    output.textContent = "";
    render(sent.data.application);
  } catch (error) {
    output.textContent = error.message + " Your message has been kept in the form.";
  } finally {
    replyInProgress = false;
    button.disabled = false;
  }
});

async function load() {
  if (loadInProgress) return;
  if (!ownerToken) ownerToken = readToken();
  if (!ownerToken) {
    showLoadError("Open the private status link you saved when you applied.", false);
    return;
  }
  loadInProgress = true;
  const state = $("sp-status-state");
  state.textContent = "Loading your application…";
  state.hidden = false;
  $("sp-status-card").hidden = true;
  state.setAttribute("aria-busy", "true");
  const retry = state.querySelector("button");
  if (retry) retry.disabled = true;
  try {
    const result = await call("", { token: ownerToken });
    if (!result.ok) {
      if (result.status === 404) {
        showLoadError("We could not find an application for this link. Check you copied the whole link.", false);
      } else {
        showLoadError(result.data.error || "Something went wrong. Please try again.");
      }
      return;
    }
    if (!validApplication(result.data.application)) {
      showLoadError("The server returned an incomplete application status. Please try again.");
      return;
    }
    render(result.data.application);
    perfToken = ownerToken;
    void loadPerformance();
  } catch (error) {
    showLoadError(error.message || "We could not load your application. Please try again.");
  } finally {
    loadInProgress = false;
    state.setAttribute("aria-busy", "false");
  }
}

load();
