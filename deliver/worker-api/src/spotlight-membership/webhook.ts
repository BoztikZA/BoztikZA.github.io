import type { Env } from "../types";
import { HttpError } from "../types";
import { getSpotlightPaypalConfig } from "./config";
import { spotlightVerifySignature } from "./paypal-transport";
import { reconcileSpotlightPurchase, parsePayPalAmount } from "./reconcile";

interface SpotlightWebhookEvent {
  id: string;
  event_type: string;
  resource?: {
    id?: string;
    custom_id?: string;
    invoice_id?: string;
    seller_transaction_id?: string;
    status?: string;
    amount?: { value?: string; currency_code?: string };
    seller_payable_breakdown?: { total_refunded_amount?: { value?: string; currency_code?: string } };
    supplementary_data?: { related_ids?: { order_id?: string; capture_id?: string } };
    purchase_units?: { reference_id?: string; custom_id?: string; invoice_id?: string }[];
    disputed_transactions?: { seller_transaction_id?: string }[];
  };
}

interface PurchaseRow {
  id: string;
  reference: string;
  paypal_order_id: string | null;
  paypal_capture_id: string | null;
  status: string;
  amount_cents: number;
  currency: string;
  refunded_cents: number;
}

interface EventReference {
  reference: string | null;
  referenceId: string | null;
  orderId: string | null;
  captureId: string | null;
  consistent: boolean;
}

interface PurchaseMatch {
  purchase: PurchaseRow;
  captureMismatch: boolean;
}

const RELEVANT_EVENTS = new Set([
  "PAYMENT.CAPTURE.COMPLETED", "CHECKOUT.ORDER.APPROVED",
  "PAYMENT.CAPTURE.REFUNDED", "PAYMENT.CAPTURE.REVERSED",
  "PAYMENT.CAPTURE.DENIED", "PAYMENT.CAPTURE.DECLINED",
  "CUSTOMER.DISPUTE.CREATED", "CUSTOMER.DISPUTE.UPDATED", "CUSTOMER.DISPUTE.RESOLVED",
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readWebhookBody(request: Request): Promise<string> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 256 * 1024) {
      await reader.cancel();
      throw new HttpError(413, "body_too_large", "Request body is too large.");
    }
    chunks.push(value);
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body); }
  catch { throw new HttpError(400, "invalid_utf8", "Invalid UTF-8 request body."); }
}

function validEventShape(value: Record<string, unknown>): boolean {
  if (typeof value.id !== "string" || !value.id || value.id.length > 255 ||
      typeof value.event_type !== "string" || !value.event_type || value.event_type.length > 128) return false;
  if (value.resource === undefined) return true;
  if (!isObject(value.resource)) return false;
  const resource = value.resource;
  for (const key of ["id", "custom_id", "invoice_id", "seller_transaction_id", "status"]) {
    if (resource[key] !== undefined && typeof resource[key] !== "string") return false;
  }
  if (resource.amount !== undefined && (!isObject(resource.amount) ||
      (resource.amount.value !== undefined && typeof resource.amount.value !== "string") ||
      (resource.amount.currency_code !== undefined && typeof resource.amount.currency_code !== "string"))) return false;
  if (resource.seller_payable_breakdown !== undefined && (!isObject(resource.seller_payable_breakdown) ||
      (resource.seller_payable_breakdown.total_refunded_amount !== undefined &&
        (!isObject(resource.seller_payable_breakdown.total_refunded_amount) ||
          (resource.seller_payable_breakdown.total_refunded_amount.value !== undefined && typeof resource.seller_payable_breakdown.total_refunded_amount.value !== "string") ||
          (resource.seller_payable_breakdown.total_refunded_amount.currency_code !== undefined &&
            typeof resource.seller_payable_breakdown.total_refunded_amount.currency_code !== "string"))))) return false;
  const supplementary = resource.supplementary_data;
  if (supplementary !== undefined) {
    if (!isObject(supplementary)) return false;
    const related = supplementary.related_ids;
    if (related !== undefined) {
      if (!isObject(related) || ["order_id", "capture_id"].some(key =>
        related[key] !== undefined && typeof related[key] !== "string")) return false;
    }
  }
  if (resource.purchase_units !== undefined && (!Array.isArray(resource.purchase_units) ||
      resource.purchase_units.length > 1 ||
      !resource.purchase_units.every(unit => isObject(unit) &&
        ["reference_id", "custom_id", "invoice_id"].every(key => unit[key] === undefined || typeof unit[key] === "string")))) return false;
  if (resource.disputed_transactions !== undefined && (!Array.isArray(resource.disputed_transactions) ||
      resource.disputed_transactions.length > 1 || !resource.disputed_transactions.every(transaction =>
        isObject(transaction) && (transaction.seller_transaction_id === undefined || typeof transaction.seller_transaction_id === "string")))) return false;
  return true;
}

function webhookReference(event: SpotlightWebhookEvent): EventReference {
  const resource = event.resource ?? {};
  const unit = resource.purchase_units?.[0];
  const suppliedReferences = [resource.custom_id, resource.invoice_id, unit?.custom_id, unit?.invoice_id]
    .filter((value): value is string => typeof value === "string" && value.length > 0);
  const orderValues = [
    resource.supplementary_data?.related_ids?.order_id,
    event.event_type.startsWith("CHECKOUT.ORDER.") ? resource.id : undefined,
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  const captureValues = [
    resource.supplementary_data?.related_ids?.capture_id,
    event.event_type.startsWith("PAYMENT.CAPTURE.") ? resource.id : undefined,
    resource.seller_transaction_id,
    resource.disputed_transactions?.[0]?.seller_transaction_id,
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  return {
    reference: suppliedReferences[0] ?? null,
    referenceId: unit?.reference_id ?? null,
    orderId: orderValues[0] ?? null,
    captureId: captureValues[0] ?? null,
    consistent: new Set(suppliedReferences).size <= 1 && new Set(orderValues).size <= 1 && new Set(captureValues).size <= 1,
  };
}

async function findPurchase(env: Env, event: SpotlightWebhookEvent): Promise<PurchaseMatch | null> {
  const ref = webhookReference(event);
  if (!ref.consistent) return null;
  if (!ref.reference && !ref.orderId && !ref.captureId) return null;
  const clauses: string[] = [];
  const args: string[] = [];
  if (ref.reference) { clauses.push("reference=?"); args.push(ref.reference); }
  if (ref.orderId) { clauses.push("paypal_order_id=?"); args.push(ref.orderId); }
  if (ref.captureId) { clauses.push("paypal_capture_id=?"); args.push(ref.captureId); }
  const rows = await env.DB.prepare(
    `SELECT id,reference,paypal_order_id,paypal_capture_id,status,amount_cents,currency,refunded_cents
       FROM spotlight_purchases WHERE ${clauses.join(" OR ")}`,
  ).bind(...args).all<PurchaseRow>();
  const candidates = rows.results ?? [];
  const identityMatches = candidates.filter(purchase =>
    (!ref.reference || purchase.reference === ref.reference) &&
    (!ref.referenceId || purchase.id === ref.referenceId) &&
    (!ref.orderId || purchase.paypal_order_id === ref.orderId),
  );
  if (identityMatches.length === 1) {
    const purchase = identityMatches[0]!;
    return { purchase, captureMismatch: !!ref.captureId && !!purchase.paypal_capture_id && purchase.paypal_capture_id !== ref.captureId };
  }
  if (identityMatches.length > 1 || ref.reference || ref.orderId || ref.referenceId || !ref.captureId) return null;
  const captureMatches = candidates.filter(purchase => purchase.paypal_capture_id === ref.captureId);
  return captureMatches.length === 1 ? { purchase: captureMatches[0]!, captureMismatch: false } : null;
}

async function releaseEvent(env: Env, eventId: string, token: string, reason: string): Promise<void> {
  await env.DB.prepare(
    "UPDATE spotlight_paypal_events SET processing_token=NULL,processing_until=NULL,last_error=? WHERE event_id=? AND processing_token=? AND processed_at IS NULL",
  ).bind(reason, eventId, token).run();
}

async function finishEvent(env: Env, eventId: string, token: string, now: number): Promise<boolean> {
  const result = await env.DB.prepare(
    "UPDATE spotlight_paypal_events SET processed_at=?,processing_token=NULL,processing_until=NULL,last_error=NULL WHERE event_id=? AND processing_token=? AND processing_until>? AND processed_at IS NULL",
  ).bind(now, eventId, token, now).run();
  return (result.meta.changes || 0) === 1;
}

async function quarantineCaptureMismatch(env: Env, event: SpotlightWebhookEvent, purchase: PurchaseRow, token: string, now: number): Promise<boolean> {
  const ownership = "EXISTS (SELECT 1 FROM spotlight_paypal_events e WHERE e.event_id=? AND e.processing_token=? AND e.processing_until>? AND e.processed_at IS NULL)";
  const results = await env.DB.batch([
    env.DB.prepare(
      `UPDATE spotlight_purchases SET status=CASE WHEN status IN ('refunded','reversed') THEN status ELSE 'review' END,
        note='capture_event_mismatch',updated_at=? WHERE id=? AND ${ownership}`,
    ).bind(now, purchase.id, event.id, token, now),
    env.DB.prepare(
      `UPDATE spotlight_memberships SET state='revoked',
        resolution=CASE WHEN (SELECT status FROM spotlight_purchases WHERE id=?)='refunded' THEN 'refunded' ELSE 'disputed' END,
        reason='capture_event_mismatch',updated_at=? WHERE purchase_id=? AND ${ownership}`,
    ).bind(purchase.id, now, purchase.id, event.id, token, now),
    env.DB.prepare(
      `INSERT INTO spotlight_membership_events(at,profile_id,membership_id,purchase_id,actor,action,reason)
       SELECT ?,p.profile_id,m.id,p.id,'system:paypal','capture_mismatch','PayPal event capture ID differs from the purchase capture'
        FROM spotlight_purchases p LEFT JOIN spotlight_memberships m ON m.purchase_id=p.id
        WHERE p.id=? AND ${ownership}
          AND NOT EXISTS (SELECT 1 FROM spotlight_membership_events e WHERE e.purchase_id=p.id AND e.action='capture_mismatch')`,
    ).bind(now, purchase.id, event.id, token, now),
    env.DB.prepare(
      "UPDATE spotlight_paypal_events SET processed_at=?,processing_token=NULL,processing_until=NULL,last_error=NULL WHERE event_id=? AND processing_token=? AND processing_until>? AND processed_at IS NULL",
    ).bind(now, event.id, token, now),
  ]);
  return (results[3]?.meta?.changes || 0) === 1;
}

async function finishWithPurchaseUpdates(
  env: Env,
  event: SpotlightWebhookEvent,
  purchase: PurchaseRow,
  token: string,
  now: number,
  financialUpdate: string,
  financialArgs: unknown[],
  resolution: "refunded" | "refund_due" | "disputed",
): Promise<boolean> {
  const eventOwnsLease = `EXISTS (SELECT 1 FROM spotlight_paypal_events e WHERE e.event_id=? AND e.processing_token=? AND e.processing_until>? AND e.processed_at IS NULL)`;
  const eventArgs = [event.id, token, now];
  const membershipUpdate = env.DB.prepare(
    `UPDATE spotlight_memberships
        SET state=CASE WHEN state IN ('active','awaiting_review') THEN 'revoked' ELSE state END,
            resolution=CASE WHEN state IN ('active','awaiting_review','rejected','revoked') THEN
              CASE WHEN (SELECT status FROM spotlight_purchases WHERE id=?)='refunded' THEN 'refunded'
                   WHEN (SELECT status FROM spotlight_purchases WHERE id=?)='reversed' THEN 'disputed'
                   ELSE ? END ELSE resolution END,
            reason=?,updated_at=?
      WHERE purchase_id=? AND ${eventOwnsLease}`,
  ).bind(purchase.id, purchase.id, resolution, resolution === "disputed" ? "payment_disputed" : "refund_review", now, purchase.id, ...eventArgs);
  const eventUpdate = env.DB.prepare(
    "UPDATE spotlight_paypal_events SET processed_at=?,processing_token=NULL,processing_until=NULL,last_error=NULL WHERE event_id=? AND processing_token=? AND processing_until>? AND processed_at IS NULL",
  ).bind(now, event.id, token, now);
  const historyUpdate = env.DB.prepare(
    `INSERT INTO spotlight_membership_events(at,profile_id,membership_id,purchase_id,actor,action,reason)
     SELECT ?,p.profile_id,m.id,p.id,'system:paypal',
       CASE WHEN p.status='refunded' THEN 'refund' WHEN p.status='reversed' THEN 'revoke' ELSE 'refund_review' END,?
       FROM spotlight_purchases p LEFT JOIN spotlight_memberships m ON m.purchase_id=p.id
      WHERE p.id=? AND ${eventOwnsLease}
        AND NOT EXISTS (SELECT 1 FROM spotlight_membership_events e WHERE e.purchase_id=p.id AND e.reason=?)`,
  ).bind(now, `PayPal event ${event.id}`, purchase.id, ...eventArgs, `PayPal event ${event.id}`);
  const purchaseUpdate = env.DB.prepare(financialUpdate).bind(...financialArgs, event.id, token, now);
  const results = await env.DB.batch([purchaseUpdate, membershipUpdate, historyUpdate, eventUpdate]);
  return ((results[3]?.meta?.changes || 0) === 1);
}

function refundResolution(purchase: PurchaseRow, resource: NonNullable<SpotlightWebhookEvent["resource"]>, now: number): {
  sql: string;
  args: unknown[];
  resolution: "refunded" | "refund_due";
} {
  const total = resource.seller_payable_breakdown?.total_refunded_amount;
  const money = total ?? resource.amount;
  const cents = money?.currency_code === purchase.currency ? parsePayPalAmount(money.value) : null;
  const invalid = cents == null || cents <= 0 || cents > purchase.amount_cents;
  if (invalid) {
    return {
      sql: `UPDATE spotlight_purchases SET status='review',note='refund_verification_failed',updated_at=?
             WHERE id=? AND status NOT IN ('refunded','reversed') AND ${"EXISTS (SELECT 1 FROM spotlight_paypal_events e WHERE e.event_id=? AND e.processing_token=? AND e.processing_until>? AND e.processed_at IS NULL)"}`,
      args: [now, purchase.id],
      resolution: "refund_due",
    };
  }
  const isCumulative = total != null;
  const resultingRefunded = isCumulative ? Math.max(purchase.refunded_cents, cents!) : Math.min(purchase.amount_cents, purchase.refunded_cents + cents!);
  const resolution = resultingRefunded >= purchase.amount_cents ? "refunded" : "refund_due";
  const refundedExpression = isCumulative ? "MAX(refunded_cents,?)" : "MIN(amount_cents,refunded_cents+?)";
  const statusExpression = isCumulative
    ? "CASE WHEN MAX(refunded_cents,?)>=amount_cents THEN 'refunded' ELSE 'partially_refunded' END"
    : "CASE WHEN MIN(amount_cents,refunded_cents+?)>=amount_cents THEN 'refunded' ELSE 'partially_refunded' END";
  const noteExpression = isCumulative
    ? "CASE WHEN MAX(refunded_cents,?)>=amount_cents THEN NULL ELSE 'partial_refund_review' END"
    : "CASE WHEN MIN(amount_cents,refunded_cents+?)>=amount_cents THEN NULL ELSE 'partial_refund_review' END";
  return {
    sql: `UPDATE spotlight_purchases
             SET refunded_cents=${refundedExpression},
                 status=CASE WHEN status IN ('reversed','refunded') THEN status ELSE ${statusExpression} END,
                 note=CASE WHEN status IN ('reversed','refunded') THEN note ELSE ${noteExpression} END,
                 refunded_at=?,updated_at=?
           WHERE id=? AND ${"EXISTS (SELECT 1 FROM spotlight_paypal_events e WHERE e.event_id=? AND e.processing_token=? AND e.processing_until>? AND e.processed_at IS NULL)"}`,
    args: [cents, cents, cents, now, now, purchase.id],
    resolution,
  };
}

export async function handleSpotlightPaypalWebhook(
  env: Env,
  request: Request,
  now = Math.floor(Date.now() / 1000),
  clock: () => number = () => Math.floor(Date.now() / 1000),
): Promise<{ handled: boolean; reason?: string }> {
  const cfg = getSpotlightPaypalConfig(env);
  if (!env.PAYPAL_CLIENT_ID || !env.PAYPAL_CLIENT_SECRET || !env.PAYPAL_WEBHOOK_ID) {
    throw new HttpError(503, "paypal_webhook_unavailable", "PayPal webhook verification is not configured.");
  }
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > 256 * 1024) throw new HttpError(413, "body_too_large", "Request body is too large.");
  const raw = await readWebhookBody(request);
  let eventValue: unknown;
  try { eventValue = JSON.parse(raw); } catch { throw new HttpError(400, "invalid_json", "Invalid JSON."); }
  if (!isObject(eventValue) || !validEventShape(eventValue)) {
    throw new HttpError(400, "invalid_event", "Invalid event.");
  }
  const event = eventValue as unknown as SpotlightWebhookEvent;
  if (!(await spotlightVerifySignature(env, cfg, request, raw))) {
    throw new HttpError(401, "invalid_signature", "Signature verification failed.");
  }

  const eventToken = crypto.randomUUID();
  const claimed = await env.DB.prepare(
    `INSERT INTO spotlight_paypal_events(event_id,event_type,order_id,received_at,attempts,processing_token,processing_until)
     VALUES(?,?,?,?,1,?,?)
     ON CONFLICT(event_id) DO UPDATE SET
       event_type=excluded.event_type,order_id=COALESCE(excluded.order_id,spotlight_paypal_events.order_id),
       attempts=spotlight_paypal_events.attempts+1,processing_token=excluded.processing_token,
       processing_until=excluded.processing_until,last_error=NULL
     WHERE spotlight_paypal_events.processed_at IS NULL
       AND (spotlight_paypal_events.processing_until IS NULL OR spotlight_paypal_events.processing_until<=excluded.received_at)
     RETURNING event_id`,
  ).bind(event.id, event.event_type, webhookReference(event).orderId, now, eventToken, now + 300).first<{ event_id: string }>();
  if (!claimed) {
    const prior = await env.DB.prepare("SELECT processed_at FROM spotlight_paypal_events WHERE event_id=?")
      .bind(event.id).first<{ processed_at: number | null }>();
    return { handled: false, reason: prior?.processed_at != null ? "duplicate_event" : "event_in_progress" };
  }

  try {
    const type = event.event_type;
    if (!RELEVANT_EVENTS.has(type)) {
      if (!await finishEvent(env, event.id, eventToken, clock())) return { handled: false, reason: "event_lease_lost" };
      return { handled: false, reason: "ignored_event_type" };
    }
    const match = await findPurchase(env, event);
    if (!match) {
      await releaseEvent(env, event.id, eventToken, "unknown_purchase");
      return { handled: false, reason: "unknown_purchase" };
    }
    const purchase = match.purchase;
    if (match.captureMismatch) {
      const quarantined = await quarantineCaptureMismatch(env, event, purchase, eventToken, clock());
      return { handled: quarantined, reason: "capture_id_mismatch" };
    }

    if (type === "PAYMENT.CAPTURE.COMPLETED" || type === "CHECKOUT.ORDER.APPROVED") {
      if (type === "PAYMENT.CAPTURE.COMPLETED" &&
          (!event.resource?.id || event.resource.amount?.currency_code !== purchase.currency ||
            parsePayPalAmount(event.resource.amount?.value) !== purchase.amount_cents)) {
        const mismatchTime = clock();
        const results = await env.DB.batch([
          env.DB.prepare(
            `UPDATE spotlight_purchases SET status='review',note='capture_event_mismatch',updated_at=?
              WHERE id=? AND status IN ('pending','approved') AND EXISTS
                (SELECT 1 FROM spotlight_paypal_events e WHERE e.event_id=? AND e.processing_token=? AND e.processing_until>? AND e.processed_at IS NULL)`,
          ).bind(mismatchTime, purchase.id, event.id, eventToken, mismatchTime),
          env.DB.prepare(
            "UPDATE spotlight_paypal_events SET processed_at=?,processing_token=NULL,processing_until=NULL,last_error=NULL WHERE event_id=? AND processing_token=? AND processing_until>? AND processed_at IS NULL",
          ).bind(mismatchTime, event.id, eventToken, mismatchTime),
        ]);
        return { handled: (results[1]?.meta?.changes || 0) === 1, reason: "capture_event_mismatch" };
      }
      const result = await reconcileSpotlightPurchase(env, purchase.id, now, clock);
      if (result.status === "reconciliation_in_progress") {
        await releaseEvent(env, event.id, eventToken, "reconciliation_in_progress");
        return { handled: false, reason: result.status };
      }
      if (type === "PAYMENT.CAPTURE.COMPLETED" && event.resource?.id) {
        const fresh = await env.DB.prepare("SELECT paypal_capture_id FROM spotlight_purchases WHERE id=?")
          .bind(purchase.id).first<{ paypal_capture_id: string | null }>();
        if (fresh?.paypal_capture_id && fresh.paypal_capture_id !== event.resource.id) {
          const mismatchTime = clock();
          const ownership = "EXISTS (SELECT 1 FROM spotlight_paypal_events e WHERE e.event_id=? AND e.processing_token=? AND e.processing_until>? AND e.processed_at IS NULL)";
          const results = await env.DB.batch([
            env.DB.prepare(
              `UPDATE spotlight_purchases SET status='review',note='capture_event_mismatch',updated_at=?
                WHERE id=? AND status='completed' AND paypal_capture_id=? AND ${ownership}`,
            ).bind(mismatchTime, purchase.id, fresh.paypal_capture_id, event.id, eventToken, mismatchTime),
            env.DB.prepare(
              `UPDATE spotlight_memberships SET state='revoked',resolution='disputed',reason='capture_event_mismatch',updated_at=?
                WHERE purchase_id=? AND ${ownership}`,
            ).bind(mismatchTime, purchase.id, event.id, eventToken, mismatchTime),
            env.DB.prepare(
              `INSERT INTO spotlight_membership_events(at,profile_id,membership_id,purchase_id,actor,action,reason)
               SELECT ?,p.profile_id,m.id,p.id,'system:paypal','capture_mismatch','verified capture ID differs from the reconciled order'
                 FROM spotlight_purchases p LEFT JOIN spotlight_memberships m ON m.purchase_id=p.id
                WHERE p.id=? AND ${ownership}
                  AND NOT EXISTS (SELECT 1 FROM spotlight_membership_events e WHERE e.purchase_id=p.id AND e.action='capture_mismatch')`,
            ).bind(mismatchTime, purchase.id, event.id, eventToken, mismatchTime),
            env.DB.prepare(
              "UPDATE spotlight_paypal_events SET processed_at=?,processing_token=NULL,processing_until=NULL,last_error=NULL WHERE event_id=? AND processing_token=? AND processing_until>? AND processed_at IS NULL",
            ).bind(mismatchTime, event.id, eventToken, mismatchTime),
          ]);
          return { handled: (results[3]?.meta?.changes || 0) === 1, reason: "capture_id_mismatch" };
        }
      }
      if (!await finishEvent(env, event.id, eventToken, clock())) return { handled: false, reason: "event_lease_lost" };
      return { handled: true, reason: undefined };
    }

    const resource = event.resource ?? {};
    const financialTime = clock();
    const ids = webhookReference(event);
    const eventOwnership = `EXISTS (SELECT 1 FROM spotlight_paypal_events e WHERE e.event_id=? AND e.processing_token=? AND e.processing_until>? AND e.processed_at IS NULL)`;
    if (type === "PAYMENT.CAPTURE.REFUNDED") {
      const refund = refundResolution(purchase, resource, financialTime);
      const ownsCapture = ids.captureId && purchase.paypal_capture_id === ids.captureId;
      if (!ownsCapture) {
        await releaseEvent(env, event.id, eventToken, "capture_id_mismatch");
        return { handled: false, reason: "capture_id_mismatch" };
      }
      const handled = await finishWithPurchaseUpdates(env, event, purchase, eventToken, financialTime, refund.sql, refund.args, refund.resolution);
      return { handled, reason: refund.resolution === "refund_due" ? "partial_refund_review" : undefined };
    }

    if (type === "PAYMENT.CAPTURE.REVERSED") {
      if (!ids.captureId || purchase.paypal_capture_id !== ids.captureId) {
        await releaseEvent(env, event.id, eventToken, "capture_id_mismatch");
        return { handled: false, reason: "capture_id_mismatch" };
      }
      const purchaseUpdate = `UPDATE spotlight_purchases SET status='reversed',reversed_cents=amount_cents,
        note='payment_disputed',reversed_at=?,updated_at=? WHERE id=? AND status<>'refunded' AND ${eventOwnership}`;
      const handled = await finishWithPurchaseUpdates(
        env, event, purchase, eventToken, financialTime, purchaseUpdate,
        [financialTime, financialTime, purchase.id], "disputed",
      );
      return { handled, reason: "payment_disputed" };
    }

    if (type === "CUSTOMER.DISPUTE.CREATED" || type === "CUSTOMER.DISPUTE.UPDATED") {
      if (!ids.captureId || purchase.paypal_capture_id !== ids.captureId) {
        await releaseEvent(env, event.id, eventToken, "capture_id_mismatch");
        return { handled: false, reason: "capture_id_mismatch" };
      }
      // Do not classify an open/updated dispute as a completed reversal or overwrite a final state.
      const purchaseUpdate = env.DB.prepare(
        `UPDATE spotlight_purchases SET status=CASE WHEN status IN ('refunded','reversed') THEN status ELSE 'review' END,
           note=CASE WHEN status IN ('refunded','reversed') THEN note ELSE 'dispute_open' END,
           updated_at=? WHERE id=? AND ${eventOwnership}`,
      ).bind(financialTime, purchase.id, event.id, eventToken, financialTime);
      const historyUpdate = env.DB.prepare(
        `INSERT INTO spotlight_membership_events(at,profile_id,membership_id,purchase_id,actor,action,reason)
         SELECT ?,p.profile_id,m.id,p.id,'system:paypal','dispute_open',?
           FROM spotlight_purchases p LEFT JOIN spotlight_memberships m ON m.purchase_id=p.id
          WHERE p.id=? AND ${eventOwnership}
            AND NOT EXISTS (SELECT 1 FROM spotlight_membership_events e WHERE e.purchase_id=p.id AND e.reason=?)`,
      ).bind(financialTime, `PayPal event ${event.id}`, purchase.id, event.id, eventToken, financialTime, `PayPal event ${event.id}`);
      const eventUpdate = env.DB.prepare(
        "UPDATE spotlight_paypal_events SET processed_at=?,processing_token=NULL,processing_until=NULL,last_error=NULL WHERE event_id=? AND processing_token=? AND processing_until>? AND processed_at IS NULL",
      ).bind(financialTime, event.id, eventToken, financialTime);
      const results = await env.DB.batch([purchaseUpdate, historyUpdate, eventUpdate]);
      return { handled: (results[2]?.meta?.changes || 0) === 1, reason: "dispute_open" };
    }

    if (type === "CUSTOMER.DISPUTE.RESOLVED") {
      if (!ids.captureId || purchase.paypal_capture_id !== ids.captureId) {
        await releaseEvent(env, event.id, eventToken, "capture_id_mismatch");
        return { handled: false, reason: "capture_id_mismatch" };
      }
      const outcomeCode = isObject(resource) && isObject((resource as Record<string, unknown>).dispute_outcome)
        ? String(((resource as Record<string, unknown>).dispute_outcome as Record<string, unknown>).outcome_code ?? "")
        : "";
      if (outcomeCode === "RESOLVED_BUYER_FAVOUR") {
        const purchaseUpdate = `UPDATE spotlight_purchases SET status='reversed',reversed_cents=amount_cents,
          note='payment_disputed',reversed_at=?,updated_at=? WHERE id=? AND status<>'refunded' AND ${eventOwnership}`;
        const handled = await finishWithPurchaseUpdates(
          env, event, purchase, eventToken, financialTime, purchaseUpdate,
          [financialTime, financialTime, purchase.id], "disputed",
        );
        return { handled, reason: "payment_disputed" };
      }
      if (outcomeCode === "RESOLVED_SELLER_FAVOUR" || outcomeCode === "CANCELED_BY_BUYER") {
        const purchaseUpdate = env.DB.prepare(
          `UPDATE spotlight_purchases SET status='completed',note=NULL,updated_at=?
            WHERE id=? AND status='review' AND note IN ('dispute_open','dispute_outcome_review') AND ${eventOwnership}`,
        ).bind(financialTime, purchase.id, event.id, eventToken, financialTime);
        const membershipRestore = env.DB.prepare(
          `UPDATE spotlight_memberships SET state='active',resolution=NULL,reason=NULL,updated_at=?
            WHERE purchase_id=? AND state='revoked' AND reason IN ('payment_disputed','dispute_open')
              AND expires_at IS NOT NULL AND expires_at>? AND ${eventOwnership}`,
        ).bind(financialTime, purchase.id, financialTime, event.id, eventToken, financialTime);
        const historyUpdate = env.DB.prepare(
          `INSERT INTO spotlight_membership_events(at,profile_id,membership_id,purchase_id,actor,action,reason)
           SELECT ?,p.profile_id,m.id,p.id,'system:paypal','dispute_resolved_seller',?
             FROM spotlight_purchases p LEFT JOIN spotlight_memberships m ON m.purchase_id=p.id
            WHERE p.id=? AND ${eventOwnership}
              AND NOT EXISTS (SELECT 1 FROM spotlight_membership_events e WHERE e.purchase_id=p.id AND e.reason=?)`,
        ).bind(financialTime, `PayPal event ${event.id}`, purchase.id, event.id, eventToken, financialTime, `PayPal event ${event.id}`);
        const eventUpdate = env.DB.prepare(
          "UPDATE spotlight_paypal_events SET processed_at=?,processing_token=NULL,processing_until=NULL,last_error=NULL WHERE event_id=? AND processing_token=? AND processing_until>? AND processed_at IS NULL",
        ).bind(financialTime, event.id, eventToken, financialTime);
        const results = await env.DB.batch([purchaseUpdate, membershipRestore, historyUpdate, eventUpdate]);
        return { handled: (results[3]?.meta?.changes || 0) === 1, reason: outcomeCode.toLowerCase() };
      }
      // Unknown or ambiguous dispute outcome: hold for admin review rather than guessing.
      const purchaseUpdate = env.DB.prepare(
        `UPDATE spotlight_purchases SET status=CASE WHEN status IN ('refunded','reversed') THEN status ELSE 'review' END,
           note=CASE WHEN status IN ('refunded','reversed') THEN note ELSE 'dispute_outcome_review' END,
           updated_at=? WHERE id=? AND ${eventOwnership}`,
      ).bind(financialTime, purchase.id, event.id, eventToken, financialTime);
      const historyUpdate = env.DB.prepare(
        `INSERT INTO spotlight_membership_events(at,profile_id,membership_id,purchase_id,actor,action,reason)
         SELECT ?,p.profile_id,m.id,p.id,'system:paypal','dispute_outcome_review',?
           FROM spotlight_purchases p LEFT JOIN spotlight_memberships m ON m.purchase_id=p.id
          WHERE p.id=? AND ${eventOwnership}
            AND NOT EXISTS (SELECT 1 FROM spotlight_membership_events e WHERE e.purchase_id=p.id AND e.reason=?)`,
      ).bind(financialTime, `PayPal event ${event.id}`, purchase.id, event.id, eventToken, financialTime, `PayPal event ${event.id}`);
      const eventUpdate = env.DB.prepare(
        "UPDATE spotlight_paypal_events SET processed_at=?,processing_token=NULL,processing_until=NULL,last_error=NULL WHERE event_id=? AND processing_token=? AND processing_until>? AND processed_at IS NULL",
      ).bind(financialTime, event.id, eventToken, financialTime);
      const results = await env.DB.batch([purchaseUpdate, historyUpdate, eventUpdate]);
      return { handled: (results[2]?.meta?.changes || 0) === 1, reason: "dispute_outcome_review" };
    }

    if (type === "PAYMENT.CAPTURE.DENIED" || type === "PAYMENT.CAPTURE.DECLINED") {
      const failed = await env.DB.prepare(
        `UPDATE spotlight_purchases SET status='failed',updated_at=? WHERE id=? AND status IN ('pending','approved') AND ${eventOwnership}`,
      ).bind(financialTime, purchase.id, event.id, eventToken, financialTime).run();
      if (!await finishEvent(env, event.id, eventToken, financialTime)) return { handled: false, reason: "event_lease_lost" };
      return { handled: true, reason: (failed.meta.changes || 0) === 1 ? undefined : "payment_state_unchanged" };
    }

    if (!await finishEvent(env, event.id, eventToken, financialTime)) return { handled: false, reason: "event_lease_lost" };
    return { handled: false, reason: "ignored_event_type" };
  } catch (error) {
    await releaseEvent(env, event.id, eventToken, "processing_failed");
    throw error;
  }
}
