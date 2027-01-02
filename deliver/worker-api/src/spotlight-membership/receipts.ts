// Spotlight receipts. One receipt per VERIFIED purchase, issued idempotently.
//
//  * issueReceipt refuses any purchase PayPal has not verified (completed_at is only ever set by server-side verification).
//  * The receipt row stores facts that never change (what was bought, for how much, when). Payment status, approval status
//    and the activation/expiry dates are read live in getReceiptView, so a receipt can never claim an approval that has not
//    happened, and a later refund is visible without rewriting history.
//  * UNIQUE(purchase_id) makes duplicate webhooks harmless: any number of racing callers end up with the same single row.
//  * The view contains no contact details, tokens or internal notes; it is safe to show to the paying customer.
import type { Env } from "../types";
import { HttpError } from "../types";
import { getSpotlightProduct } from "./catalogue";
import { ensureCustomerSerial, formatReceiptNumber, nextCounter } from "./serials";

type Db = Pick<Env, "DB">;

export interface ReceiptRow {
  id: string; receipt_number: string; purchase_id: string; profile_id: string; user_serial: string;
  product: string; product_name: string; amount_cents: number; currency: string; term_days: number;
  paypal_ref: string | null; purchased_at: number; issued_at: number;
}

interface PurchaseRow {
  id: string; profile_id: string; product: string; amount_cents: number; currency: string;
  paypal_capture_id: string | null; status: string; completed_at: number | null; note: string | null;
}

export async function issueReceipt(env: Db, purchaseId: string, now: number = Math.floor(Date.now() / 1000)): Promise<ReceiptRow> {
  const readReceipt = () => env.DB.prepare("SELECT * FROM spotlight_receipts WHERE purchase_id = ?1").bind(purchaseId).first<ReceiptRow>();
  const existing = await readReceipt();
  if (existing) return existing;

  const purchase = await env.DB.prepare("SELECT id, profile_id, product, amount_cents, currency, paypal_capture_id, status, completed_at, note FROM spotlight_purchases WHERE id = ?1")
    .bind(purchaseId).first<PurchaseRow>();
  if (!purchase) throw new HttpError(404, "purchase_not_found", "Purchase not found.");
  const verified = purchase.status === "completed" ||
    (purchase.status === "review" && purchase.note === "duplicate_payment" && purchase.paypal_capture_id != null);
  if (purchase.completed_at == null || !verified || !purchase.paypal_capture_id) {
    throw new HttpError(409, "payment_not_verified", "A receipt is issued only after PayPal has confirmed the payment.");
  }
  // Defence in depth: the verified amount must be the catalogue price for the product. Anything else is a bug or tampering.
  const product = getSpotlightProduct(purchase.product);
  if (purchase.amount_cents !== product.priceCents || purchase.currency !== product.currency) {
    throw new HttpError(409, "amount_mismatch", "The verified amount does not match the product price.");
  }

  const serial = await ensureCustomerSerial(env, purchase.profile_id, now);
  const number = formatReceiptNumber(await nextCounter(env, "receipt"));
  await env.DB.prepare(
    `INSERT OR IGNORE INTO spotlight_receipts
       (id, receipt_number, purchase_id, profile_id, user_serial, product, product_name, amount_cents, currency, term_days, paypal_ref, purchased_at, issued_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
  ).bind(crypto.randomUUID(), number, purchase.id, purchase.profile_id, serial, product.code, product.name, product.priceCents, product.currency, product.termDays, purchase.paypal_capture_id, purchase.completed_at, now).run();
  const winner = await readReceipt();
  if (!winner) throw new Error("receipt_missing");
  return winner;
}

export type ReceiptPaymentStatus = "confirmed" | "partially_refunded" | "refunded" | "reversed" | "under_review";
export type ReceiptApprovalStatus = "pending" | "awaiting_review" | "approved" | "rejected" | "revoked";

export interface ReceiptView {
  receiptNumber: string; userSerial: string; profileName: string;
  product: string; productName: string; amountCents: number; amountDisplay: string; currency: string;
  paymentType: "One-time payment"; termDays: number; paypalRef: string | null;
  purchasedAt: number; issuedAt: number;
  paymentStatus: ReceiptPaymentStatus; approvalStatus: ReceiptApprovalStatus;
  activatedAt: number | null; expiresAt: number | null; resolution: string | null;
}

const PAYMENT_STATUS: Readonly<Record<string, ReceiptPaymentStatus>> = Object.freeze({
  completed: "confirmed", partially_refunded: "partially_refunded", refunded: "refunded", reversed: "reversed", review: "under_review",
});
const APPROVAL_STATUS: Readonly<Record<string, ReceiptApprovalStatus>> = Object.freeze({
  awaiting_review: "awaiting_review", active: "approved", expired: "approved", rejected: "rejected", revoked: "revoked",
});

/** Looks up a receipt only for the owner of its profile. Receipt ids are not access credentials. */
export async function getReceiptView(env: Db, idOrNumber: string, ownerTokenHash?: string): Promise<ReceiptView | null> {
  const ownerJoin = ownerTokenHash ? "JOIN spotlight_profiles owner ON owner.id = r.profile_id AND owner.owner_token_hash = ?2" : "";
  const row = await env.DB.prepare(
    `SELECT r.*, p.status AS payment_status, p.profile_name AS profile_name,
            m.state AS membership_state, m.activated_at AS activated_at, m.expires_at AS expires_at, m.resolution AS resolution
       FROM spotlight_receipts r
       JOIN spotlight_purchases p ON p.id = r.purchase_id
       ${ownerJoin}
       LEFT JOIN spotlight_memberships m ON m.purchase_id = r.purchase_id
      WHERE r.id = ?1 OR r.receipt_number = ?1`,
  ).bind(...(ownerTokenHash ? [idOrNumber, ownerTokenHash] : [idOrNumber])).first<ReceiptRow & { payment_status: string; profile_name: string; membership_state: string | null; activated_at: number | null; expires_at: number | null; resolution: string | null }>();
  if (!row) return null;
  return {
    receiptNumber: row.receipt_number, userSerial: row.user_serial, profileName: row.profile_name,
    product: row.product, productName: row.product_name, amountCents: row.amount_cents,
    amountDisplay: `$${(row.amount_cents / 100).toFixed(2)}`, currency: row.currency,
    paymentType: "One-time payment", termDays: row.term_days, paypalRef: row.paypal_ref,
    purchasedAt: row.purchased_at, issuedAt: row.issued_at,
    paymentStatus: PAYMENT_STATUS[row.payment_status] ?? "under_review",
    approvalStatus: row.membership_state ? (APPROVAL_STATUS[row.membership_state] ?? "pending") : "pending",
    activatedAt: row.activated_at ?? null, expiresAt: row.expires_at ?? null, resolution: row.resolution ?? null,
  };
}
