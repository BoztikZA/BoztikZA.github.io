#!/usr/bin/env node
/**
 * Read-only post-restore verifier for an explicitly isolated Premium D1 database.
 * It never imports SQL, applies migrations, writes data, or deploys a Worker.
 *
 * Requires the same exact target/account/backup identity used by the preflight.
 */
import { readFileSync, statSync } from "node:fs";
import { readdirSync } from "node:fs";
import { resolve, relative, isAbsolute } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const WORKER_ROOT = resolve(HERE, "..");
const REPO_ROOT = resolve(HERE, "../../..");
const VERIFY = resolve(HERE, "premium-d1-backup-verify-0056.mjs");
const LATEST = "0056_learning_premium_checkout_recovery.sql";
const PROD = { worker: "boztik-deliver-api", db: "boztik-deliver", id: "280c1ef6-fdd7-4dda-90d9-55686e25ea2f", bucket: "boztik-deliveries", route: "deliver-api.boztik.com" };
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ACCOUNT = /^[a-f0-9]{32}$/i;
const SHA = /^[a-f0-9]{64}$/i;
const MARKER = /(?:^|[-_])(?:staging|stage|test|sandbox|rehearsal|preview|nonprod|non-production)(?:$|[-_])/i;
const REQUIRED_TABLES = [
  "learning_lesson_visits","learning_purchases","learning_entitlements","learning_entitlement_events",
  "learning_premium_events","learning_premium_content","learning_workbook_downloads",
  "learning_premium_exam_attempts","learning_premium_lesson_visits","learning_premium_lesson_checks",
  "learning_premium_lesson_completions","learning_premium_exam_review_unlocks","learning_learners","learning_certificates",
];

function parseArgs(argv) {
  const keys = ["--config","--database-name","--database-id","--confirm-account-id","--backup","--confirm-backup-sha256"];
  if (argv.length !== keys.length * 2) return null;
  const v = {};
  for (let i=0;i<argv.length;i+=2) {
    if (!keys.includes(argv[i]) || v[argv[i]] || !argv[i+1] || argv[i+1].startsWith("--")) return null;
    v[argv[i]]=argv[i+1];
  }
  if (keys.some(k=>!v[k])) return null;
  return { configPath:v[keys[0]], databaseName:v[keys[1]], databaseId:v[keys[2]], accountId:v[keys[3]], backupPath:v[keys[4]], backupSha256:v[keys[5]] };
}

export function inspectConfig(text) {
  let section="root", worker=null, accountId=null;
  const d1=[], r2=[];
  for (const raw of text.split(/\r?\n/)) {
    const line=raw.replace(/\s+#.*$/,"").trim();
    if (!line || line.startsWith("#")) continue;
    if (line==="[[d1_databases]]") { section="d1"; d1.push({}); continue; }
    if (line==="[[r2_buckets]]") { section="r2"; r2.push({}); continue; }
    if (/^\[/.test(line)) { section="other"; continue; }
    const m=/^([\w-]+)\s*=\s*(.*)$/.exec(line); if(!m) continue;
    const value=/^"([^"]*)"/.exec(m[2])?.[1] ?? null;
    if(section==="root" && m[1]==="name") worker=value;
    if(section==="root" && m[1]==="account_id") accountId=value;
    if(section==="d1" && ["database_name","database_id","binding"].includes(m[1])) d1.at(-1)[m[1]]=value;
    if(section==="r2" && m[1]==="bucket_name") r2.at(-1)[m[1]]=value;
  }
  return {worker,accountId,d1,r2,hasRoutes:/^\s*routes\s*=/im.test(text)};
}

function run(args, accountId) {
  const r=spawnSync("npx",["wrangler",...args],{cwd:WORKER_ROOT,encoding:"utf8",env:{...process.env,CLOUDFLARE_ACCOUNT_ID:accountId},shell:process.platform==="win32"});
  return {status:r.status??1,stdout:r.stdout??""};
}
function parseJson(text) { try { return JSON.parse(text); } catch { return null; } }
function rowsFrom(result) {
  if (Array.isArray(result)) return result;
  if (result && typeof result==="object") {
    if (Array.isArray(result.results)) {
      if (result.results.length===1 && Array.isArray(result.results[0]?.results)) return result.results[0].results;
      return result.results;
    }
    if (Array.isArray(result.result)) return result.result;
  }
  return null;
}
function expectedMigrations() {
  return readdirSync(resolve(HERE,"../migrations")).filter(n=>/^\d{4}_.+\.sql$/.test(n)&&n<=LATEST).sort();
}
function query(db, config, account, sql, runner) {
  // All callers below supply constant SELECT statements. No user-controlled SQL is accepted.
  if (!/^\s*SELECT\b/i.test(sql)) throw new Error("internal verifier refused non-SELECT SQL");
  const r=runner(["d1","execute",db,"--remote","--json","--command",sql,"--config",config],{accountId:account});
  if(r.status!==0) throw new Error("read-only D1 query failed");
  const parsed=parseJson(r.stdout);
  const rows=rowsFrom(parsed);
  if(!rows) throw new Error("D1 returned an unrecognised JSON result");
  return rows;
}

export function verifySnapshot({args,configText,backupReport,now=Date.now()}) {
  const errors=[];
  if(!args) return {ok:false,errors:["all six named arguments are required"]};
  if(!UUID.test(args.databaseId)||!ACCOUNT.test(args.accountId)||!SHA.test(args.backupSha256)) errors.push("database UUID, account ID or backup SHA format is invalid");
  if(!MARKER.test(args.databaseName)||args.databaseName===PROD.db||args.databaseId.toLowerCase()===PROD.id) errors.push("production or unmarked D1 target is forbidden");
  const c=inspectConfig(configText);
  if(!c.worker||c.worker===PROD.worker||!MARKER.test(c.worker)) errors.push("Worker must have an explicit non-production marker");
  if(c.accountId&&c.accountId.toLowerCase()!==args.accountId.toLowerCase()) errors.push("Wrangler account_id does not match confirmation");
  if(c.d1.length!==1||c.d1[0].database_name!==args.databaseName||c.d1[0].database_id?.toLowerCase()!==args.databaseId.toLowerCase()) errors.push("exactly one D1 binding must match the confirmed name and UUID");
  if(c.r2.some(x=>!x.bucket_name||x.bucket_name===PROD.bucket||!MARKER.test(x.bucket_name))) errors.push("R2 bindings must be explicitly non-production");
  if(c.hasRoutes||configText.includes(PROD.route)) errors.push("custom routes and production hostname are forbidden");
  if(resolve(args.configPath).toLowerCase()===resolve(WORKER_ROOT,"wrangler.toml").toLowerCase()) errors.push("production Wrangler config is forbidden");
  const rel=relative(REPO_ROOT,resolve(args.backupPath));
  if(!rel.startsWith("..")&&!isAbsolute(rel)) errors.push("backup must be outside the repository");
  try {
    const stat=statSync(args.backupPath);
    if(!stat.isFile()||stat.size===0) errors.push("backup must be a non-empty regular file");
    if(now-stat.mtimeMs>24*60*60*1000) errors.push("backup must be less than 24 hours old");
  } catch { errors.push("backup file is unavailable"); }
  if(!backupReport||backupReport.integrity!=="ok"||backupReport.foreignKeyViolations!==0||backupReport.backup?.latestMigration!==LATEST) errors.push("offline backup verifier must pass through migration 0056");
  if(backupReport?.backup?.sha256?.toLowerCase()!==args.backupSha256.toLowerCase()) errors.push("confirmed backup SHA does not match offline verification");
  return {ok:errors.length===0,errors,config:c};
}

export function main({argv=process.argv.slice(2),runner=run,out=console.log,err=console.error,readFile=readFileSync,verifyBackup=null}={}) {
  const args=parseArgs(argv);
  if(!args){err("REFUSED: all six named arguments are required; no remote operation performed.");return 2;}
  let configText, backupReport;
  try { configText=readFile(args.configPath,"utf8"); }
  catch { err("REFUSED: isolated config unavailable.");return 1; }
  if(verifyBackup) backupReport=verifyBackup(args.backupPath);
  else {
    const backup=spawnSync(process.execPath,[VERIFY,args.backupPath],{cwd:WORKER_ROOT,encoding:"utf8"});
    if(backup.status===0) backupReport=parseJson(backup.stdout);
  }
  const gate=verifySnapshot({args,configText,backupReport});
  if(!gate.ok){err("REFUSED: restore verification blocked; no remote operation performed.");for(const e of gate.errors)err(" - "+e);return 1;}

  const who=runner(["whoami","--json"],{accountId:args.accountId});
  const identity=parseJson(who.stdout);
  const accounts=Array.isArray(identity?.accounts)?identity.accounts.map(x=>x?.id).filter(Boolean):[];
  if(who.status!==0||identity?.loggedIn===false||!accounts.some(x=>x.toLowerCase()===args.accountId.toLowerCase())){err("REFUSED: authenticated Cloudflare account mismatch.");return 1;}
  const info=runner(["d1","info",args.databaseName,"--json","--config",resolve(args.configPath)],{accountId:args.accountId});
  const remote=parseJson(info.stdout);
  if(info.status!==0||remote?.uuid?.toLowerCase()!==args.databaseId.toLowerCase()){err("REFUSED: remote D1 UUID mismatch.");return 1;}

  try {
    const migrations=rowsFrom(parseJson(runner(["d1","execute",args.databaseName,"--remote","--json","--command","SELECT name FROM d1_migrations ORDER BY id ASC","--config",resolve(args.configPath)],{accountId:args.accountId}).stdout));
    if(!migrations) throw new Error("migration ledger query returned invalid JSON");
    const applied=migrations.map(x=>x.name);
    const expected=expectedMigrations();
    const expectedSet=new Set(expected);
    const seen=new Set();
    let previousPrefix=-1;
    for(const name of applied){
      const match=/^(\\d{4})_/.exec(name);
      if(!match||!expectedSet.has(name)||seen.has(name)) throw new Error("remote migration ledger contains an unknown or duplicate migration");
      const prefix=Number(match[1]);
      if(prefix<previousPrefix) throw new Error("remote migration ledger is out of numeric order");
      previousPrefix=prefix;
      seen.add(name);
    }
    if(seen.size!==expectedSet.size||[...expectedSet].some(name=>!seen.has(name))) throw new Error("remote migration ledger does not match repository migrations through 0056");

    const tableRows=query(args.databaseName,resolve(args.configPath),args.accountId,"SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",runner);
    const tableNames=new Set(tableRows.map(x=>x.name));
    const missing=REQUIRED_TABLES.filter(t=>!tableNames.has(t));
    if(missing.length) throw new Error("remote database is missing required Premium tables: "+missing.join(", "));

    const counts={};
    for(const table of REQUIRED_TABLES){
      const rows=query(args.databaseName,resolve(args.configPath),args.accountId,"SELECT COUNT(*) AS count FROM \""+table+"\"",runner);
      if(rows.length!==1||!Number.isSafeInteger(Number(rows[0].count))) throw new Error("invalid aggregate count for "+table);
      counts[table]=Number(rows[0].count);
      const expectedCount=backupReport.tableCounts?.[table];
      if(!Number.isSafeInteger(Number(expectedCount))||counts[table]!==Number(expectedCount)) throw new Error("aggregate count mismatch for "+table);
    }
    out(JSON.stringify({
      status:"ISOLATED_D1_RESTORE_VERIFIED",
      worker:gate.config.worker,
      databaseName:args.databaseName,
      databaseId:args.databaseId,
      backupSha256:backupReport.backup.sha256,
      latestMigration:applied.at(-1),
      migrationCount:applied.length,
      requiredPremiumTablesPresent:true,
      aggregateCountsMatchOfflineBackup:true,
      tableCounts:counts,
      accountConfirmed:true,
      remoteDatabaseIdentityConfirmed:true,
      checksAreReadOnly:true,
      remoteMutationPerformed:false,
      workerHealthAndApplicationSmokeTestsPerformed:false,
      note:"Database identity, migration ledger, required tables and aggregate row counts were checked. This does not verify Worker health, storage bindings, payment flows or learner-facing application behavior."
    },null,2));
    return 0;
  } catch(e) {
    err("FAILED: "+(e?.message||"isolated D1 verification failed")+"; no database mutation was performed.");
    return 1;
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) process.exitCode=main();
