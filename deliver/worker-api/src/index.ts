import type { Env } from "./types";
import { handleAdmin } from "./routes/admin";
import { handleAuth } from "./routes/auth";
import { handlePublic } from "./routes/public";
import { handleLearning } from "./learning/routes";
import { handleLearningAdmin } from "./learning/admin-routes";
import { handleDiscoverAdmin, handleDiscoverPublic } from "./routes/discover";
import { handleSpotlightAdmin, handleSpotlightPublic } from "./routes/spotlight";
import { handleReviewsAdmin } from "./routes/reviews";
import { corsHeaders, error, json } from "./routes/util";
import { captureFlags, recordActivity } from "./lib/activity";
import { workerBuildSha } from "./lib/build-info";
import { scheduled as runScheduled } from "./scheduled";
import { handleSpotlightPaypalWebhook } from "./spotlight-membership/webhook";

const API = "/api";

/** First-party analytics ingest endpoints (see corsHeaders "ingest"). */
const INGEST_PATHS = new Set([`${API}/public/pageview`, `${API}/public/traffic-source`, `${API}/public/toolkit-install-click`, `${API}/public/discover/event`]);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const path = new URL(request.url).pathname;
    const scope = INGEST_PATHS.has(path) ? "ingest" : path.startsWith(`${API}/public/`) || path.startsWith(`${API}/learning/`) ? "public" : "admin";

    // CORS preflight: admin/auth answer only for the site's own origins.
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env, scope) });
    }

    // Taken before the route consumes the body; see lib/activity.ts.
    const flags = scope === "admin" ? captureFlags(request) : null;

    let response: Response;
    try {
      if (path === "/sitemap-spotlight.xml" && request.method === "GET") {
        response = await handleSpotlightPublic(request, "sitemap-spotlight.xml", env, ctx);
      } else if (/^\/spotlight\/p\/[a-z0-9-]+\/?$/.test(path) && request.method === "GET") {
        const slug = path.replace(/^\/spotlight\/p\/|\/$/g, "");
        response = await handleSpotlightPublic(request, `p/${slug}`, env, ctx);
      } else if (path === `${API}/spotlight/paypal/webhook` && request.method === "POST") {
        response = json({ ok: true, ...(await handleSpotlightPaypalWebhook(env, request)) });
      } else if (path === `${API}/health` || path === "/health") {
        response = json({ status: "ok", service: "boztik-deliver-api", buildSha: workerBuildSha(env), time: new Date().toISOString() });
      } else if (path.startsWith(`${API}/public/`)) {
        const publicPath = path.slice(`${API}/public/`.length);
        response = publicPath === "discover" || publicPath.startsWith("discover/")
          ? await handleDiscoverPublic(request, publicPath.slice("discover".length).replace(/^\//, ""), env)
          : publicPath.startsWith("spotlight")
            ? await handleSpotlightPublic(request, publicPath.slice("spotlight".length).replace("/", ""), env, ctx)
            : await handlePublic(request, publicPath, env, ctx);
      } else if (path.startsWith(`${API}/learning/`)) {
        // Boztik Learning Hub (learner API; Bearer private-link token, CORS "*" is safe because no cookies are used).
        response = await handleLearning(request, path.slice(`${API}/learning/`.length), env);
      } else if (path.startsWith(`${API}/auth/`)) {
        response = await handleAuth(request, path.slice(`${API}/auth/`.length), env);
      } else if (path.startsWith(`${API}/admin/`)) {
        const adminPath = path.slice(`${API}/admin/`.length);
        response = adminPath === "learning" || adminPath.startsWith("learning/")
          ? await handleLearningAdmin(request, adminPath.slice("learning".length), env)
          : adminPath === "activity" || adminPath === "reviews" || adminPath.startsWith("reviews/")
          ? await handleReviewsAdmin(request, adminPath, env)
          : adminPath.startsWith("discover/")
          ? await handleDiscoverAdmin(request, adminPath.slice("discover/".length), env)
          : adminPath.startsWith("spotlight")
            ? await handleSpotlightAdmin(request, adminPath.slice("spotlight".length).replace("/", ""), env)
            : await handleAdmin(request, adminPath, env, ctx);
      } else {
        response = error("Not found", 404);
      }
    } catch (err) {
      console.error("unhandled", err);
      response = error("Internal server error", 500);
    }
    if (flags && response.ok && request.method !== "GET") {
      const logged = flags.then((f) => recordActivity(env, request.method, path, f));
      if (ctx?.waitUntil) ctx.waitUntil(logged); else await logged;
    }
    return finalize(response, request, env, scope);
  },

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runScheduled(event, env, ctx));
  },
};

/** Adds CORS + security headers. Never overrides what a route already set, and
 *  never falls back to a wildcard for admin/auth responses. */
function finalize(response: Response, request: Request, env: Env, scope: "admin" | "public" | "ingest"): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders(request, env, scope))) if (!headers.has(k)) headers.set(k, v);
  if (!headers.has("X-Content-Type-Options")) headers.set("X-Content-Type-Options", "nosniff");
  if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "no-referrer");
  if (!headers.has("Content-Security-Policy")) headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  if (!headers.has("Strict-Transport-Security")) headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export { runScheduled };
