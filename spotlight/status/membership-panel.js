/**
 * Boztik Spotlight — Owner Dashboard Membership, Edit Review & Campaign Status Panel.
 *
 * Strictly truthful & safe:
 *  - Never exposes owner tokens or sensitive fields in the DOM or console.
 *  - Never simulates successful payments, approvals, receipts, or queue dates.
 *  - Clearly explains the edit-review rule: edits go back to admin review while the
 *    last approved public version remains live.
 *  - Shows honest backend availability states for PR #670 / missing endpoints.
 */
import {
  SPOTLIGHT_DISCLOSURE,
  SPOTLIGHT_MEMBERSHIP_CATALOGUE,
  fetchOwnerPurchaseHistory,
  fetchOwnerWeeklyQueueStatus,
} from "../services/spotlight-api.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

async function mountMembershipPanel(host) {
  if (!host) return;
  const [purchasesRes, queueRes] = await Promise.all([
    fetchOwnerPurchaseHistory(),
    fetchOwnerWeeklyQueueStatus(),
  ]);

  host.replaceChildren();

  const header = el("div");
  header.append(
    el("h2", "", "Membership, editing & promotion"),
    el(
      "p",
      "sp-member-lead",
      "Manage your Spotlight visibility, review pending edit rules, and check eligibility for campaigns and Creator of the Week."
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
      "You will be able to submit profile and gallery updates for review here once the self-service edit endpoint is connected."
    )
  );
  editCard.append(
    el(
      "p",
      "sp-member-note",
      "While updates are pending admin review, your last approved public version stays live and unchanged."
    )
  );
  grid.append(editCard);

  // 3. Purchase history & receipts
  const billingCard = el("article", "sp-member-card");
  billingCard.append(el("h3", "", "Purchases & receipts"));
  billingCard.append(
    el(
      "p",
      "",
      purchasesRes.available
        ? "Your verified purchases are listed below."
        : "Purchase history and receipt downloads are awaiting backend deployment (PR #670)."
    )
  );
  billingCard.append(el("p", "sp-member-note", SPOTLIGHT_DISCLOSURE.noMidTermUpgrade));
  grid.append(billingCard);

  // 4. Promotional campaign & Creator of the Week status
  const promoCard = el("article", "sp-member-card");
  promoCard.append(el("h3", "", "Campaigns & Creator of the Week"));
  promoCard.append(
    el(
      "p",
      "",
      queueRes.available
        ? "Live queue status loaded."
        : "Promotional popup campaign status and Creator of the Week FIFO queue tracking are awaiting backend endpoints."
    )
  );
  const weeklyLink = el("a", "sp-button sp-button-outline", "View Creator of the Week rules ↗");
  weeklyLink.href = "../weekly/";
  promoCard.append(weeklyLink);
  grid.append(promoCard);

  host.append(grid);
  host.hidden = false;
}

const host = document.getElementById("sp-member-panel");
if (host) mountMembershipPanel(host);
