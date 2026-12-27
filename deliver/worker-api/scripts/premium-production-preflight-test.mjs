import { evaluateProductionPreflight, main, EXPECTED_DATABASE, REQUIRED_MIGRATIONS, REQUIRED_TABLES, REQUIRED_SECRETS } from "./premium-production-preflight.mjs";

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


const accountId = "0123456789abcdef0123456789abcdef";
const commandLog = [];
const fakeSpawn = (_command, args) => {
  const cliArgs = args.slice(1); // runWrangler invokes: npx wrangler <args>
  commandLog.push(cliArgs);
  if (cliArgs[0] === "whoami") return { status: 0, stdout: JSON.stringify({ loggedIn: true, accounts: [{ id: accountId }] }) };
  if (cliArgs[0] === "d1" && cliArgs[1] === "info") return { status: 0, stdout: JSON.stringify({ uuid: EXPECTED_DATABASE.id }) };
  if (cliArgs[0] === "d1" && cliArgs[1] === "execute" && cliArgs.includes("SELECT name FROM d1_migrations ORDER BY id ASC")) {
    return { status: 0, stdout: JSON.stringify([{ results: REQUIRED_MIGRATIONS.map((name) => ({ name })) }]) };
  }
  if (cliArgs[0] === "d1" && cliArgs[1] === "execute" && cliArgs.includes("SELECT name FROM sqlite_master WHERE type = 'table'")) {
    return { status: 0, stdout: JSON.stringify([{ results: REQUIRED_TABLES.map((name) => ({ name })) }]) };
  }
  if (cliArgs[0] === "secret" && cliArgs[1] === "list") return { status: 0, stdout: JSON.stringify(REQUIRED_SECRETS.map((name) => ({ name }))) };
  return { status: 1, stdout: "" };
};
const out = [];
const errors = [];
const code = main({
  env: { CLOUDFLARE_ACCOUNT_ID: accountId },
  cwd: process.cwd(),
  spawn: fakeSpawn,
  out: (value) => out.push(value),
  err: (value) => errors.push(value),
});
check("read-only live preflight accepts complete remote state", code === 0 && errors.length === 0);
check("preflight queries D1 with SELECT statements only", commandLog.filter((args) => args[0] === "d1" && args[1] === "execute").length === 2 &&
  commandLog.every((args) => !(args[0] === "d1" && args[1] === "migrations" && args[2] === "apply")));
check("preflight lists Worker secret names without requesting values", commandLog.some((args) => args[0] === "secret" && args[1] === "list"));

console.log(failed ? `\\n${failed} failed` : "\\nall Premium production preflight tests passed");
process.exit(failed ? 1 : 0);
