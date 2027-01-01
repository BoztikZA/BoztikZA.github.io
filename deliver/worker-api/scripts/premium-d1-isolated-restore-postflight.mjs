#!/usr/bin/env node
/**
 * Read-only post-restore verifier for an isolated Premium D1 rehearsal.
 * It checks account/database identity, migration 0056, required schema and
 * exact aggregate row counts against the independently verified source backup.
 * It never writes to D1, applies migrations, imports SQL, or deploys a Worker.
 *
 * Baselines (selected with the optional --baseline argument):
 *   0056 (default, CURRENT): the source backup already ends at migration 0056 (production was
 *        verified read-only at 0056). The restored ledger, schema and row counts must equal the
 *        backup exactly; no migration is applied after import.
 *   0053 (HISTORICAL): the 2026-12-31 recovery path, where a 0053 backup was imported and
 *        migrations 0054-0056 were then applied. Kept unchanged for traceability.
 */
import { expectedMigrationNames, verifyMigratedBackup0056 } from "./premium-d1-backup-verify-0056.mjs";
import { hasCustomRoutes } from "./premium-d1-isolated-restore-preflight.mjs";
import { rehearsePremiumMigrationsFrom0053 } from "./premium-d1-backup-rehearsal-0053.mjs";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { runWranglerCli } from "./premium-wrangler-runner.mjs";
import { REQUIRED_INDEXES } from "./premium-production-preflight.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const WORKER_ROOT = resolve(HERE, "..");
const REPO_ROOT = resolve(HERE, "../../..");
const PRODUCTION = { worker: "boztik-deliver-api", database: "boztik-deliver", id: "280c1ef6-fdd7-4dda-90d9-55686e25ea2f", bucket: "boztik-deliveries", route: "deliver-api.boztik.com" };
const MARKER = /(?:^|[-_])(?:staging|stage|test|sandbox|rehearsal|recovery|preview|nonprod|non-production)(?:$|[-_])/i;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const HEX32 = /^[a-f0-9]{32}$/i;
const HEX64 = /^[a-f0-9]{64}$/i;
const EXPECTED_BASELINE_MIGRATION = "0053_learning_premium_storage_provider.sql";
const EXPECTED_LATEST_MIGRATION = "0056_learning_premium_checkout_recovery.sql";
const REQUIRED_COLUMNS = {
  learning_purchases: ["id","reference","learner_id","course_slug","amount_cents","currency","status","activation_status","reversed_cents","reversed_at","reconciliation_token","reconciliation_until","checkout_create_token","checkout_create_until","checkout_create_origin"],
  learning_entitlements: ["id","learner_id","course_slug","source","status","revoke_source"],
  learning_premium_content: ["course_slug","kind","r2_key","sha256","size_bytes","version","storage_provider"],
  learning_premium_exam_attempts: ["id","learner_id","course_slug","exam_sha256","pass_mark","started_at","submitted_at","score_percent","passed","option_orders_json"],
  learning_certificates: ["id","certificate_id","learner_id","course_slug","certificate_source","course_sha256","exam_sha256"]
};
const REQUIRED_TABLES = ["d1_migrations","learning_lesson_visits","learning_purchases","learning_entitlements","learning_entitlement_events","learning_premium_events","learning_premium_content","learning_workbook_downloads","learning_premium_exam_attempts","learning_premium_lesson_visits","learning_premium_lesson_checks","learning_premium_lesson_completions","learning_premium_exam_review_unlocks","learning_learners","learning_certificates"];

const BASELINES = ["0056","0053"];
function parseArgs(argv) {
  const required = ["--config","--database-name","--database-id","--confirm-account-id","--backup","--confirm-backup-sha256"];
  const allowed = [...required,"--baseline"];
  const values = {};
  for (let i=0;i<argv.length;i+=2) {
    if (!allowed.includes(argv[i]) || values[argv[i]] || !argv[i+1] || argv[i+1].startsWith("--")) return null;
    values[argv[i]]=argv[i+1];
  }
  if (argv.length%2!==0 || required.some(k=>!values[k])) return null;
  const baseline=values["--baseline"]??"0056";
  if (!BASELINES.includes(baseline)) return null;
  return {configPath:values["--config"],databaseName:values["--database-name"],databaseId:values["--database-id"],accountId:values["--confirm-account-id"],backupPath:values["--backup"],backupSha256:values["--confirm-backup-sha256"],baseline};
}
const CURRENT_MODE="offline-migrated-backup-verify-0056";
const HISTORICAL_MODE="offline-incremental-backup-rehearsal-0053-to-0056";
const MIGRATION_NAME=/^(\d{4})_.+\.sql$/;
/** Exact ledger gate for a backup that already ends at 0056: every repository migration once, in numeric order. */
export function ledgerErrors(ledger, expectedNames) {
  if(!Array.isArray(ledger)||ledger.length===0||ledger.some((n)=>typeof n!=="string"||!MIGRATION_NAME.test(n)))return ["migration ledger is missing or contains malformed names"];
  const errors=[];
  const seen=new Set();
  const duplicates=ledger.filter((n)=>seen.size===seen.add(n).size);
  if(duplicates.length)errors.push("migration ledger contains duplicate entries: "+[...new Set(duplicates)].join(", "));
  const missing=expectedNames.filter((n)=>!seen.has(n));
  if(missing.length)errors.push("migration ledger is missing: "+missing.join(", "));
  const unexpected=ledger.filter((n)=>!expectedNames.includes(n));
  if(unexpected.length)errors.push("migration ledger has unexpected entries: "+[...new Set(unexpected)].join(", "));
  let prev=-1;
  for(const n of ledger){const prefix=Number(MIGRATION_NAME.exec(n)[1]);if(prefix<prev){errors.push("migration ledger is out of order at "+n);break;}prev=prefix;}
  if(ledger.at(-1)!==EXPECTED_LATEST_MIGRATION)errors.push("migration ledger must end at "+EXPECTED_LATEST_MIGRATION);
  return errors;
}
function parseConfig(text) {
  const lines=text.split(/\r?\n/); let section="root", worker=null, accountId=null; const d1=[],r2=[];
  for (const raw of lines) {
    const line=raw.replace(/\s+#.*$/,"").trim(); if(!line||line.startsWith("#")) continue;
    if(line==="[[d1_databases]]"){section="d1";d1.push({});continue;}
    if(line==="[[r2_buckets]]"){section="r2";r2.push({});continue;}
    if(/^\[/.test(line)){section="other";continue;}
    const m=/^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line); if(!m) continue;
    const v=/^"([^"]*)"/.exec(m[2])?.[1]??null;
    if(section==="root"&&m[1]==="name")worker=v;
    if(section==="root"&&m[1]==="account_id")accountId=v;
    if(section==="d1"&&["database_name","database_id"].includes(m[1]))d1.at(-1)[m[1]]=v;
    if(section==="r2"&&m[1]==="bucket_name")r2.at(-1)[m[1]]=v;
  }
  // Reuse the preflight parser so both routes = [...] and [[routes]] are rejected.
  return {worker,accountId,d1,r2,hasRoutes:hasCustomRoutes(text)};
}
function defaultRun(args, accountId) {
  return runWranglerCli(args, { cwd: WORKER_ROOT, accountId });
}
function parseRows(stdout) {
  let value; try { value=JSON.parse(stdout); } catch { return null; }
  if(Array.isArray(value)) {
    for(const item of value) if(Array.isArray(item?.results)) return item.results;
    return null;
  }
  if(Array.isArray(value?.results)) return value.results;
  if(Array.isArray(value?.result?.results)) return value.result.results;
  return null;
}
function quote(name){return '"'+name.replace(/"/g,'""')+'"';}
function quoteLiteral(value){return "'" + value.replace(/'/g, "''") + "'";}
function schemaObjectSignature(item) {
  return JSON.stringify([
    item?.type,
    item?.name,
    item?.tbl_name,
    typeof item?.sql === "string" ? item.sql.trim().replace(/\s+/g, " ") : null,
  ]);
}
export function verifyEvidence({args,configText,backupReport,now=Date.now(),repoMigrations=null}) {
  const errors=[];
  if(!args)return {ok:false,errors:["required named arguments are missing or invalid"]};
  if(!UUID.test(args.databaseId)||!HEX32.test(args.accountId)||!HEX64.test(args.backupSha256))errors.push("database UUID, account ID, or backup SHA-256 is invalid");
  const c=parseConfig(configText);
  if(!c.worker||c.worker===PRODUCTION.worker||!MARKER.test(c.worker))errors.push("Worker name must be explicitly non-production");
  if(!MARKER.test(args.databaseName)||args.databaseName===PRODUCTION.database||args.databaseId.toLowerCase()===PRODUCTION.id)errors.push("production or unmarked D1 target is forbidden");
  if(c.accountId&&c.accountId.toLowerCase()!==args.accountId.toLowerCase())errors.push("Wrangler account_id does not match confirmed account");
  if(c.d1.length!==1||c.d1[0]?.database_name!==args.databaseName||c.d1[0]?.database_id?.toLowerCase()!==args.databaseId.toLowerCase())errors.push("config must contain exactly one matching D1 binding");
  if(c.r2.some(x=>!x.bucket_name||x.bucket_name===PRODUCTION.bucket||!MARKER.test(x.bucket_name)))errors.push("all configured R2 buckets must be explicitly non-production");
  if(c.hasRoutes||configText.includes(PRODUCTION.route))errors.push("custom routes and production hostname are forbidden");
  if(resolve(args.configPath).toLowerCase()===resolve(WORKER_ROOT,"wrangler.toml").toLowerCase())errors.push("production Wrangler config is forbidden");
  const backup=backupReport?.backup;
  const rehearsed=Array.isArray(backupReport?.migrationsRehearsed)?backupReport.migrationsRehearsed:[];
  const expectedLedger=Array.isArray(backupReport?.expectedMigrationLedger)?backupReport.expectedMigrationLedger:[];
  const baseline=args.baseline??"0056";
  if(baseline==="0056") {
    // CURRENT baseline: the backup itself must end at 0056 with the complete repository ledger.
    if(backupReport?.mode!==CURRENT_MODE)errors.push("baseline 0056 requires the offline 0056 backup verifier report");
    if(backupReport?.integrity!=="ok"||backupReport?.foreignKeyViolations!==0)errors.push("source backup integrity or foreign-key verification did not pass");
    if(backup?.latestMigration!==EXPECTED_LATEST_MIGRATION)errors.push("source backup must end at "+EXPECTED_LATEST_MIGRATION+" (stale or incorrect baseline rejected)");
    if(rehearsed.length!==0)errors.push("a 0056 backup must not carry pending-migration replay evidence");
    for(const e of ledgerErrors(expectedLedger,repoMigrations??expectedMigrationNames()))errors.push(e);
    if(backup?.migrationCount!==expectedLedger.length)errors.push("backup migration count does not match the ledger evidence");
  } else if(backupReport?.mode!==HISTORICAL_MODE)errors.push("baseline 0053 requires the historical 0053-to-0056 rehearsal report");
  else if(backupReport?.integrity!=="ok"||backupReport?.foreignKeyViolations!==0||backup?.latestMigration!==EXPECTED_BASELINE_MIGRATION||rehearsed.length!==3||rehearsed.at(-1)?.name!==EXPECTED_LATEST_MIGRATION||expectedLedger.length!==58||expectedLedger.at(-4)!==EXPECTED_BASELINE_MIGRATION||expectedLedger.at(-1)!==EXPECTED_LATEST_MIGRATION||JSON.stringify(expectedLedger.slice(-3))!==JSON.stringify(rehearsed.map((item)=>item.name)))errors.push("fresh source backup must match production baseline 0053 with exact 0054–0056 migration replay and ledger evidence");
  if(backup?.sha256?.toLowerCase()!==args.backupSha256.toLowerCase())errors.push("source backup SHA-256 mismatch");
  const age=now-backupReport?.backupMtimeMs;
  if(!Number.isFinite(age)||age<-(5*60*1000)||age>24*60*60*1000)errors.push("source backup must be timestamped within the last 24 hours");
  const rel=relative(REPO_ROOT,resolve(args.backupPath));
  if(!rel.startsWith("..")&&!isAbsolute(rel))errors.push("backup must be outside the repository");
  if(!backupReport?.tableCounts||typeof backupReport.tableCounts!=="object")errors.push("source backup aggregate counts are missing");
  else {
    for(const table of REQUIRED_TABLES) {
      if(!Object.prototype.hasOwnProperty.call(backupReport.tableCounts,table)) errors.push("source backup is missing aggregate count for required table "+table);
    }
    for(const [table,count] of Object.entries(backupReport.tableCounts)) {
      if(typeof table!=="string"||!Number.isSafeInteger(Number(count))||Number(count)<0) errors.push("source backup contains an invalid aggregate count");
    }
  }
  if(!Array.isArray(backupReport?.schemaObjects)||backupReport.schemaObjects.length===0||
     backupReport.schemaObjects.some((item)=>!item||!["table","index","view","trigger"].includes(item.type)||typeof item.name!=="string"||typeof item.tbl_name!=="string"||!(typeof item.sql==="string"||item.sql===null))) {
    errors.push("verified source schema object manifest is missing or invalid");
  }
  return {ok:errors.length===0,errors,config:c};
}
export async function main({argv=process.argv.slice(2),run=defaultRun,readFile=readFileSync,verifyBackup=null,out=console.log,err=console.error,now=Date.now()}={}) {
  const args=parseArgs(argv);
  if(!args){err("REFUSED: provide the six required named arguments exactly once (optional --baseline 0056|0053, default 0056).");return 2;}
  let configText, backupReport;
  try {
    configText=readFile(args.configPath,"utf8");
    const stat=statSync(args.backupPath);
    if(verifyBackup) backupReport=verifyBackup(args.backupPath);
    else {
      backupReport=args.baseline==="0053"?rehearsePremiumMigrationsFrom0053(args.backupPath):verifyMigratedBackup0056(args.backupPath);
    }
    backupReport.backupMtimeMs=stat.mtimeMs;
  } catch {err("REFUSED: config or source backup could not be independently verified.");return 1;}
  const gate=verifyEvidence({args,configText,backupReport,now});
  if(!gate.ok){err("REFUSED: post-restore verification blocked; no remote query was issued.");for(const e of gate.errors)err(" - "+e);return 1;}
  const who=run(["whoami","--json"],args.accountId); let identity;
  try{identity=JSON.parse(who.stdout);}catch{identity=null;}
  const accountIds=Array.isArray(identity?.accounts)?identity.accounts.map(x=>x?.id).filter(Boolean):[];
  if(who.status!==0||identity?.loggedIn===false||!accountIds.some(x=>x.toLowerCase()===args.accountId.toLowerCase())){err("REFUSED: authenticated Cloudflare account mismatch.");return 1;}
  const info=run(["d1","info",args.databaseName,"--json","--config",resolve(args.configPath)],args.accountId);let remote;
  try{remote=JSON.parse(info.stdout);}catch{remote=null;}
  if(info.status!==0||remote?.uuid?.toLowerCase()!==args.databaseId.toLowerCase()){err("REFUSED: remote D1 UUID mismatch.");return 1;}
  const query=async(sql)=>{const r=run(["d1","execute",args.databaseName,"--remote","--json","--command",sql,"--config",resolve(args.configPath)],args.accountId);if(r.status!==0)throw new Error("read-only D1 query failed");const rows=parseRows(r.stdout);if(!rows)throw new Error("D1 query returned an unrecognised JSON result");return rows;};
  try {
    const ledger=await query("SELECT name FROM d1_migrations ORDER BY id ASC");
    const remoteLedger=ledger.map((row)=>row.name);
    if(JSON.stringify(remoteLedger)!==JSON.stringify(backupReport.expectedMigrationLedger))throw new Error(args.baseline==="0053"?"restored D1 migration ledger does not exactly match the 0053 backup plus 0054–0056":"restored D1 migration ledger does not exactly match the verified 0056 backup ledger");
    const schema=await query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table','index','view','trigger') AND name NOT LIKE 'sqlite_%' AND name != '_cf_KV' ORDER BY type, name");
    const remoteTables=new Set(schema.filter(x=>x.type==="table").map(x=>x.name));
    const backupTables=new Set(Object.keys(backupReport.tableCounts));
    const missing=REQUIRED_TABLES.filter(x=>!remoteTables.has(x));if(missing.length)throw new Error("required tables missing: "+missing.join(", "));
    // Schema-only checks cannot detect a restore that silently omitted or added data tables.
    const backupMissing=[...backupTables].filter(x=>!remoteTables.has(x));
    const unexpected=[...remoteTables].filter(x=>!backupTables.has(x));
    if(backupMissing.length||unexpected.length)throw new Error("restored table set differs from verified backup (missing: "+backupMissing.join(", ")+"; unexpected: "+unexpected.join(", ")+")");
    const expectedObjects=backupReport.schemaObjects.map(schemaObjectSignature).sort();
    const actualObjects=schema.map(schemaObjectSignature).sort();
    if(JSON.stringify(actualObjects)!==JSON.stringify(expectedObjects))throw new Error("restored schema objects differ from the verified backup rehearsal (missing, extra, or altered table/index/view/trigger definition)");
    const columns={};
    for(const [table,required] of Object.entries(REQUIRED_COLUMNS)){
      const rows=await query("SELECT name FROM pragma_table_info("+quoteLiteral(table)+")");
      const actual=new Set(rows.map(x=>x.name));const absent=required.filter(x=>!actual.has(x));
      if(absent.length)throw new Error("required columns missing from "+table+": "+absent.join(", "));
      columns[table]=rows.length;
    }
    const indexNames=REQUIRED_INDEXES.map((item)=>"'"+item.name.replace(/'/g,"''")+"'").join(", ");
    const indexes=await query("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND name IN ("+indexNames+")");
    const indexesByName=new Map(indexes.filter((item)=>typeof item?.name==="string").map((item)=>[item.name,item]));
    const missingIndexes=[];
    for(const required of REQUIRED_INDEXES){
      const actual=indexesByName.get(required.name);
      if(!actual||actual.tbl_name!==required.table||typeof actual.sql!=="string"||!required.pattern.test(actual.sql))missingIndexes.push(required.name);
    }
    if(missingIndexes.length)throw new Error("required integrity indexes missing or altered: "+missingIndexes.join(", "));

    const integrity=await query("PRAGMA quick_check");
    if(integrity.length!==1||integrity[0]?.quick_check!=="ok")throw new Error("remote SQLite quick_check did not return exactly ok");
    const foreignKeys=await query("PRAGMA foreign_key_check");
    if(foreignKeys.length!==0)throw new Error("remote SQLite foreign_key_check found "+foreignKeys.length+" violation(s)");

    const counts={};
    for(const table of Object.keys(backupReport.tableCounts)){
      if(!remoteTables.has(table))throw new Error("source backup table absent after restore: "+table);
      const rows=await query("SELECT COUNT(*) AS count FROM "+quote(table));
      const count=Number(rows[0]?.count);
      if(rows.length!==1||!Number.isSafeInteger(count)||count!==Number(backupReport.tableCounts[table]))throw new Error("aggregate row-count mismatch for table "+table);
      counts[table]=count;
    }
    const report={status:"ISOLATED_RESTORE_VERIFIED",worker:gate.config.worker,databaseName:args.databaseName,databaseId:args.databaseId,sourceBackupSha256:backupReport.backup.sha256,baseline:args.baseline,sourceBackupBaseline:backupReport.backup.latestMigration,migrationsRehearsedThrough:backupReport.migrationsRehearsed?.at(-1)?.name??null,latestMigration:remoteLedger.at(-1),migrationLedgerRowsMatched:remoteLedger.length,requiredTablesPresent:true,schemaObjectsVerified:schema.length,requiredColumnSetsVerified:Object.keys(columns).length,criticalIndexesVerified:REQUIRED_INDEXES.length,quickCheck:"ok",fullIntegrityCheck:"not_available_via_remote_query_api",foreignKeyViolations:0,aggregateTableCountsMatched:Object.keys(counts).length,remoteQueriesReadOnly:true,remoteMutationPerformed:false,restorePerformedByThisScript:false};
    out(JSON.stringify(report,null,2));return 0;
  }catch(e){err("RESTORE VERIFICATION FAILED: "+e.message+"; do not route traffic to this Worker.");return 1;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){main({argv:process.argv.slice(2)}).then(code=>{process.exitCode=code;});}
