export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;

  // Vars (wrangler.toml [vars])
  /** Exact Git commit deployed by the gated production workflow. */
  WORKER_BUILD_SHA?: string;
  PUBLIC_ORIGIN: string;
  ALLOWED_ORIGINS: string;
  STORAGE_LIMIT_BYTES: string;
  MAX_UPLOAD_BYTES: string;
  MAX_FILES_PER_DELIVERY: string;
  SESSION_HOURS: string;
  DEFAULT_EXPIRY_HOURS: string;
  ABANDONED_UPLOAD_GRACE_HOURS: string;
  RATE_LIMIT_PUBLIC_PER_MINUTE: string;
  LOGIN_MAX_FAILURES: string;
  PAGE_ANALYTICS_ALLOWED: string;
  /** Calendar offset for analytics buckets, minutes east of UTC (default 120 = SAST). */
  ANALYTICS_UTC_OFFSET_MINUTES?: string;

  // Secrets (wrangler secret put / .dev.vars)
  ADMIN_USERNAME: string;
  ADMIN_PASSWORD_HASH: string;
  /** Optional emergency admin credential; PBKDF2 hash stored only as a Worker secret. */
  ADMIN_MASTER_PASSWORD_HASH?: string;
  AUTH_TOKEN_SALT: string;
  /** 32 random bytes encoded as base64; AES-GCM key for encrypted TOTP secrets. */
  TOTP_ENCRYPTION_KEY?: string;
  ADMIN_RECOVERY_EMAIL?: string;
  INITIAL_BACKUP_RECOVERY_CODE_HASH?: string;

  // Milestone notification emails (backend-only; all optional).
  // MILESTONE_EMAILS_ENABLED  var,   default "1"; set "0" to disable the feature.
  // The rest are secrets, never committed. See README "Email notifications".
  MILESTONE_EMAILS_ENABLED?: string;
  NOTIFY_EMAIL_TO?: string;        // owner / admin recipient address
  NOTIFY_EMAIL_FROM?: string;
  SPOTLIGHT_EMAIL_FROM?: string;      // verified sender address
  EMAIL_PROVIDER_URL?: string;     // outbound email HTTP API endpoint
  EMAIL_PROVIDER_KEY?: string;     // API key for that endpoint

  // Boztik Learning Hub: core lessons and progress work without email settings.
  // Courses 4–6 assessment starts require LEARNING_EMAIL_HMAC_KEY plus the shared
  // EMAIL_PROVIDER_URL, NOTIFY_EMAIL_FROM and EMAIL_PROVIDER_KEY settings.
  // PayPal contributions stay OFF until every PAYPAL_* value is set AND LEARNING_CONTRIBUTIONS_ENABLED="1".
  // PAYPAL_ENV defaults to "sandbox"; "live" must be set deliberately. See docs/learning-hub-runbook.md.
  PAYPAL_CLIENT_ID?: string;       // secret
  PAYPAL_CLIENT_SECRET?: string;   // secret
  PAYPAL_WEBHOOK_ID?: string;      // id of the webhook registered in the PayPal dashboard
  PAYPAL_ENV?: string;             // "sandbox" (default) | "live"
  LEARNING_CONTRIBUTIONS_ENABLED?: string; // "1" to show/accept contributions
  LEARNING_PREMIUM_ENABLED?: string; // "1" to sell and serve Premium courses (also needs the PAYPAL_* values)
  /** Spotlight payments are disabled unless both flags are deliberately enabled. Live is always additionally guarded. */
  SPOTLIGHT_PAYMENTS_ENABLED?: string;
  SPOTLIGHT_PAYMENTS_ALLOW_LIVE?: string;
  LEARNING_EMAIL_DAILY_CAP?: string; // site-wide verification emails per 24 h (default 80)
  LEARNING_EMAIL_HMAC_KEY?: string; // dedicated stable HMAC key for verified-email identity hashes; never commit
  LEARNING_SITE_ORIGIN?: string;   // public origin used in certificate verification URLs (default https://www.boztik.com)
  SUPABASE_URL?: string; // project URL; used only by the Worker for private Premium Storage
  SUPABASE_SERVICE_ROLE_KEY?: string; // secret; never expose to browsers or commit to source control
}

export interface DeliveryRow {
  id: string;
  project_name: string | null;
  client_name: string | null;
  notes: string | null;
  created_at: number;
  expires_at: number;
  files_removed_at: number | null;
  support_enabled: number;
  is_photoshop_battles: number;
  source: string;
  source_meta: string | null;
  reddit_url: string | null;
  reddit_source: string | null;
  view_count: number;
  download_count: number;
  last_viewed_at: number | null;
  last_downloaded_at: number | null;
}

export interface DeliveryFileRow {
  id: string;
  delivery_id: string;
  file_name: string;
  file_size: number;
  content_type: string | null;
  r2_key: string;
  removed_at: number | null;
}

export type UploadState = "reserved" | "uploading" | "stored";

export interface PendingUploadRow {
  upload_id: string;
  delivery_id: string | null;
  file_id: string;
  r2_key: string;
  file_name: string;
  file_size: number;
  content_type: string | null;
  created_at: number;
  confirmed_at: number | null;
  state: UploadState;
  stored_at: number | null;
}

export interface StorageStateRow {
  id: number;
  limit_bytes: number;
  total_bytes: number;
  reserved_bytes: number;
  mutation_seq: number;
  needs_reconcile: number;
  status: string; // 'ok' | 'locked'
  lock_reason: string | null;
  last_reconciled_at: number | null;
  last_mutation_at: number | null;
}

export const DELIVERY_SOURCES = ["reddit", "private", "paid", "free", "returning", "other"] as const;

/** Thrown for any failed authentication / authorisation check. */
export class AuthError extends Error {}

/** Thrown for a request-level failure that should map to a specific HTTP
 *  status + machine-readable code. Never carries secrets or stack traces. */
export class HttpError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
