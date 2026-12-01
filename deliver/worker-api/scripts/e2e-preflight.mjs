// Fail fast with actionable setup guidance before the API E2E suite makes requests.
// The suite must run against a LOCAL Wrangler instance, never the production Worker.
const BASE = (process.env.BASE || "http://localhost:8799").replace(/\/$/, "");
const USER = process.env.E2E_USER;
const PASS = process.env.E2E_PASS;

let baseUrl;
try {
  baseUrl = new URL(BASE);
} catch {
  console.error(`\nInvalid E2E BASE URL: ${BASE}`);
  console.error("Use a local URL such as http://localhost:8799.");
  process.exit(2);
}

if (baseUrl.protocol !== "http:" || !["localhost", "127.0.0.1", "::1"].includes(baseUrl.hostname)) {
  console.error(`\nUnsafe E2E target: ${BASE}`);
  console.error("The E2E suite is destructive and is restricted to local loopback URLs.");
  console.error("Use http://localhost:8799. Production and other network hosts are blocked.");
  process.exit(2);
}

if (!USER || !PASS) {
  console.error("\nE2E setup incomplete: E2E_USER and E2E_PASS are required.");
  console.error("Set them to the LOCAL admin username/password configured in .dev.vars.");
  console.error("PowerShell example:");
  console.error('  $env:BASE = "http://localhost:8799"');
  console.error('  $env:E2E_USER = "admin@boztik.test"');
  console.error('  $env:E2E_PASS = "your-local-test-password"');
  console.error("Then run: npm run test:e2e");
  process.exit(2);
}

let response;
try {
  response = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(3000) });
} catch (error) {
  console.error(`\nE2E server unavailable at ${BASE}.`);
  console.error("Start the LOCAL Worker in a second terminal from deliver/worker-api:");
  console.error("  npx wrangler dev --local --port 8799 --var STORAGE_LIMIT_BYTES:5242880 --var ALLOWED_ORIGINS:http://localhost:8000");
  console.error("Also ensure local D1 migrations are applied: npm run db:migrate:local");
  console.error("The E2E suite cannot target production or any non-local host.");
  console.error(`Connection detail: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

if (!response.ok) {
  console.error(`\nE2E server at ${BASE} returned HTTP ${response.status} for /api/health.`);
  console.error("Check the Wrangler terminal for startup errors before running the suite.");
  process.exit(2);
}

const health = await response.json().catch(() => null);
if (health?.status !== "ok") {
  console.error(`\nE2E server at ${BASE} responded, but its health payload was not { status: "ok" }.`);
  console.error("Check the Wrangler terminal and local Worker configuration.");
  process.exit(2);
}

console.log(`E2E preflight passed: local Worker healthy at ${BASE}`);
