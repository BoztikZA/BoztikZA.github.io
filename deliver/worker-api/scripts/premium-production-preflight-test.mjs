import { evaluateProductionPreflight, EXPECTED_DATABASE, REQUIRED_MIGRATIONS, REQUIRED_TABLES, REQUIRED_SECRETS } from "./premium-production-preflight.mjs";

let failed = 0;
function check(name, condition) {
  console.log(`${condition ? "ok  " : "FAIL"} ${name}`);
  if (!condition) failed += 1;
}
const valid = {
  accountId: "0123456789abcdef0123456789abcdef",
  whoami: { loggedIn: true, accounts: [{ id: "0123456789abcdef0123456789abcdef" }] },
  databaseInfo: { uuid: EXPECTED_DATABASE.id },
  migrationRows: REQUIRED_MIGRATIONS.map((name) => ({ name })),
  tableRows: REQUIRED_TABLES.map((name) => ({ name })),
  secretList: REQUIRED_SECRETS.map((name) => ({ name })),
};
check("accepts the exact production account, database, Premium migrations, schema and secrets", evaluateProductionPreflight(valid).ok);
check("rejects a different authenticated Cloudflare account", !evaluateProductionPreflight({ ...valid, whoami: { loggedIn: true, accounts: [{ id: "ffffffffffffffffffffffffffffffff" }] } }).ok);
check("rejects an unexpected D1 database identity", !evaluateProductionPreflight({ ...valid, databaseInfo: { uuid: "ffffffff-ffff-ffff-ffff-ffffffffffff" } }).ok);
check("rejects a missing Premium migration", !evaluateProductionPreflight({ ...valid, migrationRows: valid.migrationRows.slice(1) }).ok);
check("rejects missing Premium schema tables", !evaluateProductionPreflight({ ...valid, tableRows: valid.tableRows.slice(1) }).ok);
check("rejects missing Supabase service-role Worker secret", !evaluateProductionPreflight({ ...valid, secretList: valid.secretList.filter((x) => x.name !== "SUPABASE_SERVICE_ROLE_KEY") }).ok);
check("rejects a missing Cloudflare account ID", !evaluateProductionPreflight({ ...valid, accountId: "" }).ok);
check("rejects an unauthenticated Wrangler identity", !evaluateProductionPreflight({ ...valid, whoami: { loggedIn: false, accounts: [] } }).ok);
console.log(failed ? `\\n${failed} failed` : "\\nall Premium production preflight tests passed");
process.exit(failed ? 1 : 0);
