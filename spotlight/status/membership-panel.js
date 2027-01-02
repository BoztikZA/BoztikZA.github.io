/**
 * Boztik Spotlight — Owner Dashboard Membership, Edit Review & Campaign Status Panel.
 *
 * Strictly truthful & safe:
 *  - Never exposes owner tokens or sensitive fields in URLs, DOM, or console.
 *  - Never simulates successful payments, approvals, receipts, or queue dates.
 *  - Uses clean, customer-facing copy with no internal engineering references.
 *  - Clearly explains the edit-review rule: pending edits go back to admin review
 *    while the last approved public version remains live.
 */
import {
  OWNER_TOKEN_PATTERN,
  SPOTLIGHT_DISCLOSURE,
  SPOTLIGHT_MEMBERSHIP_CATALOGUE,
  fetchOwnerPurchaseHistory,
  fetchOwnerWeeklyQueueStatus,
} from "../services/spotlight-api.js";

function readOwnerToken() {
  try {
    const match = /(?:^#|&)t=([A-Za-z0-9_-]{43})(?:&|$)/.exec(window.location.hash || "");
    if (match && OWNER_TOKEN_PATTERN.test(match[1])) return match[1];
  } catch { /* ignore hash read errors */ }
  try {
    const stored = localStorage.getItem("boztik-spotlight-owner") || "";
    return OWNER_TOKEN_PATTERN.test(stored) ? stored : "";
  } catch {
    return "";
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

async function mountMembershipPanel(host) {
  if (!host) return;
  const ownerToken = readOwnerToken();
  const [purchasesRes, queueRes] = ownerToken
    ? await Promise.all([
        fetchOwnerPurchaseHistory(ownerToken),
        fetchOwnerWeeklyQueueStatus(ownerToken),
      ])
    : [
        { ok: false, available: false, purchases: [] },
        { ok: false, available: false, application: null },
      ];

  host.replaceChildren();

  const header = el("div");
  header.append(
    el("h2", "", "Membership, editing & promotion"),
    el(
      "p",
      "sp-member-lead",
      "Review Spotlight membership options, how profile edits are handled, and the availability of billing and promotional tracking."
    )
  );
  host.append(header);

  const grid = el("div", "sp-member-grid");

  // 1. Membership & renewal options
  const tierCard = el("article", "sp-member-card");
  tierCard.append(el("h3", "", "Membership options"));
  tierCard.append(
    el(
      "p",
      "",
      `Featured (${SPOTLIGHT_MEMBERSHIP_CATALOGUE.featured.priceLabel} USD / 30 days) and Premium (${SPOTLIGHT_MEMBERSHIP_CATALOGUE.premium.priceLabel} USD / 30 days) are one-time purchases with no automatic renewal.`
    )
  );
  tierCard.append(el("p", "sp-member-note", SPOTLIGHT_DISCLOSURE.termStart));
  const tierLink = el("a", "sp-button sp-button-outline", "Compare memberships ↗");
  tierLink.href = "../#memberships";
  tierCard.append(tierLink);
  grid.append(tierCard);

  // 2. Profile editing & moderation rule
  const editCard = el("article", "sp-member-card");
  editCard.append(el("h3", "", "Editing a published profile"));
  editCard.append(
    el(
      "p",
      "",
      "Self-service profile and gallery editing is not yet enabled on this page. To request an update right now, reply to your confirmation email."
    )
  );
  editCard.append(
    el(
      "p",
      "sp-member-note",
      "When editing is enabled, updates return to admin review while your last approved public version stays live and unchanged."
    )
  );
  grid.append(editCard);

  // 3. Purchase history & receipts
  const billingCard = el("article", "sp-member-card");
  billingCard.append(el("h3", "", "Purchases & receipts"));
  if (!ownerToken) {
    billingCard.append(el("p", "", "Open your private status link to view your verified purchase history and receipts."));
  } else if (!purchasesRes.available) {
    billingCard.append(el("p", "", "Online membership purchases and receipt downloads are not yet open. Once enabled, owner-verified receipts will appear here."));
  } else if (!purchasesRes.ok) {
    billingCard.append(el("p", "", "We could not load your purchase history right now. Please try again later."));
  } else if (!Array.isArray(purchasesRes.purchases) || purchasesRes.purchases.length === 0) {
    billingCard.append(el("p", "", "No verified purchases found for this profile yet."));
  } else {
    const list = el("ul", "sp-member-list");
    for (const purchase of purchasesRes.purchases) {
      const label = purchase.product === "SPOTLIGHT_PREMIUM" ? "Premium Spotlight" : purchase.product === "SPOTLIGHT_FEATURED" ? "Featured Spotlight" : String(purchase.product || "Spotlight");
      const amount = Number.isFinite(Number(purchase.amount_cents)) ? `$${(Number(purchase.amount_cents) / 100).toFixed(2)} ${purchase.currency || "USD"}` : "";
      const status = String(purchase.payment_status || "unknown");
      const when = Number.isFinite(Number(purchase.completed_at || purchase.created_at))
        ? new Date(Number(purchase.completed_at || purchase.created_at) * 1000).toISOString().slice(0, 10)
        : "";
      const parts = [label, amount, status, when].filter(Boolean);
      if (purchase.receipt_reference) parts.push(`Receipt: ${purchase.receipt_reference}`);
      list.append(el("li", "", parts.join(" · ")));
    }
    billingCard.append(list);
  }
  billingCard.append(el("p", "sp-member-note", SPOTLIGHT_DISCLOSURE.noMidTermUpgrade));
  grid.append(billingCard);

  // 4. Promotional campaign & Creator of the Week status
  const promoCard = el("article", "sp-member-card");
  promoCard.append(el("h3", "", "Campaigns & Creator of the Week"));
  if (!ownerToken) {
    promoCard.append(el("p", "", "Open your private status link to check your Creator of the Week queue status."));
  } else if (!queueRes.available) {
    promoCard.append(el("p", "", "Promotional popup campaign tracking and live Creator of the Week queue status are not yet connected to this dashboard."));
  } else if (!queueRes.ok) {
    promoCard.append(el("p", "", "We could not load your Creator of the Week queue status right now. Please try again later."));
  } else if (!queueRes.application) {
    promoCard.append(el("p", "", "No Creator of the Week application is on record for this profile yet."));
  } else {
    const app = queueRes.application;
    const details = [`Status: ${String(app.state || "unknown")}`];
    if (app.queue_position != null) details.push(`Queue position: #${Number(app.queue_position)}`);
    if (app.expected_feature_date) details.push(`Expected week: ${String(app.expected_feature_date)}`);
    promoCard.append(el("p", "", details.join(" · ")));
  }
  const weeklyLink = el("a", "sp-button sp-button-outline", "View Creator of the Week rules ↗");
  weeklyLink.href = "../weekly/";
  promoCard.append(weeklyLink);
  grid.append(promoCard);

  host.append(grid);
  host.hidden = false;
}

const host = document.getElementById("sp-member-panel");
if (host) mountMembershipPanel(host);
