import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, verifyEvidence, expectedTableCounts } from "./premium-d1-isolated-restore-postflight.mjs";

const dir=mkdtempSync(join(tmpdir(),"boztik-d1-postflight-"));
const configPath=join(dir,"wrangler.rehearsal.toml");
const backupPath=join(dir,"backup.sql");
const ACCOUNT="0123456789abcdef0123456789abcdef";
const DB_ID="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const SHA="a".repeat(64);
const tables=["d1_migrations","learning_lesson_visits","learning_purchases","learning_entitlements","learning_entitlement_events","learning_premium_events","learning_premium_content","learning_workbook_downloads","learning_premium_exam_attempts","learning_premium_lesson_visits","learning_premium_lesson_checks","learning_premium_lesson_completions","learning_premium_exam_review_unlocks","learning_learners","learning_certificates"];
const required={
 learning_purchases:["id","reference","learner_id","course_slug","amount_cents","currency","status","activation_status","reversed_cents","reversed_at","reconciliation_token","reconciliation_until","checkout_create_token","checkout_create_until","checkout_create_origin"],
 learning_entitlements:["id","learner_id","course_slug","source","status","revoke_source"],
 learning_premium_content:["course_slug","kind","r2_key","sha256","size_bytes","version","storage_provider"],
 learning_premium_exam_attempts:["id","learner_id","course_slug","exam_sha256","pass_mark","started_at","submitted_at","score_percent","passed","option_orders_json"],
 learning_certificates:["id","certificate_id","learner_id","course_slug","certificate_source","course_sha256","exam_sha256"]
};
const config=`name = "boztik-deliver-api-rehearsal"
account_id = "${ACCOUNT}"
[[d1_databases]]
binding = "DB"
database_name = "boztik-deliver-rehearsal"
database_id = "${DB_ID}"
[[r2_buckets]]
binding = "BUCKET"
bucket_name = "boztik-deliveries-rehearsal"
`;
writeFileSync(configPath,config);writeFileSync(backupPath,"offline backup fixture");
const args={configPath,databaseName:"boztik-deliver-rehearsal",databaseId:DB_ID,accountId:ACCOUNT,backupPath,backupSha256:SHA};
const tableCounts=Object.fromEntries(tables.map(t=>[t,1]));
const derivedCounts=expectedTableCounts({
 baselineTableCounts:{d1_migrations:41,learning_learners:3},
 newPremiumTableCounts:{learning_purchases:0,learning_entitlements:0},
 migrationsRehearsed
});
assert.equal(derivedCounts.d1_migrations,57,"expected migration ledger count includes the 16 replayed migrations");
assert.equal(derivedCounts.learning_learners,3);
assert.equal(derivedCounts.learning_purchases,0);
const migrationsRehearsed=["0041_learning_lesson_engagement.sql","0042_learning_premium.sql","0043_learning_premium_content.sql","0044_learning_premium_exam.sql","0045_learning_premium_progress.sql","0046_learning_premium_exam_integrity.sql","0047_learning_premium_progress_versions.sql","0048_learning_premium_exam_option_orders.sql","0049_learning_premium_exam_review_unlocks.sql","0050_learning_premium_certificates.sql","0051_learning_premium_payment_reversals.sql","0052_learning_premium_exam_draft_versions.sql","0053_learning_premium_storage_provider.sql","0054_learning_premium_webhook_claims.sql","0055_learning_premium_purchase_claims.sql","0056_learning_premium_checkout_recovery.sql"].map(name=>({name,bytes:1,sha256:SHA}));
const backupReport={integrity:"ok",foreignKeyViolations:0,backup:{sha256:SHA,latestMigration:"0040_spotlight_cleanup_retries.sql"},migrationsRehearsed,backupMtimeMs:Date.now(),tableCounts};
assert.equal(verifyEvidence({args,configText:config,backupReport}).ok,true);
const wrongBaseline={...backupReport,backup:{...backupReport.backup,latestMigration:"0053_learning_premium_storage_provider.sql"}};
assert.equal(verifyEvidence({args,configText:config,backupReport:wrongBaseline}).ok,false);
const incompleteReplay={...backupReport,migrationsRehearsed:migrationsRehearsed.slice(0,-1)};
assert.equal(verifyEvidence({args,configText:config,backupReport:incompleteReplay}).ok,false);
assert.equal(verifyEvidence({args,configText:config+"\nroutes = [{ pattern = \"example.com\" }]\n",backupReport}).ok,false);
assert.equal(verifyEvidence({args,configText:config+"\n[[routes]]\npattern = \"example.com\"\n",backupReport}).ok,false);
const noR2Config=config.replace(/\[\[r2_buckets\]\][\s\S]*$/,"");
assert.equal(verifyEvidence({args,configText:noR2Config,backupReport}).ok,false);
assert.equal(verifyEvidence({args:{...args,databaseName:"boztik-deliver"},configText:config,backupReport}).ok,false);

const calls=[],out=[],errors=[];
const code=await main({
 argv:["--config",configPath,"--database-name",args.databaseName,"--database-id",DB_ID,"--confirm-account-id",ACCOUNT,"--backup",backupPath,"--confirm-backup-sha256",SHA],
 verifyBackup:()=>({...backupReport}),
 run:(command)=>{
  calls.push(command);
  if(command[0]==="whoami")return {status:0,stdout:JSON.stringify({loggedIn:true,accounts:[{id:ACCOUNT}]})};
  if(command[0]==="d1"&&command[1]==="info")return {status:0,stdout:JSON.stringify({uuid:DB_ID})};
  const sql=command[command.indexOf("--command")+1];
  if(sql.startsWith("SELECT name FROM d1_migrations"))return {status:0,stdout:JSON.stringify([{results:[{name:"0056_learning_premium_checkout_recovery.sql"}]}])};
  if(sql.startsWith("SELECT name, type FROM sqlite_master"))return {status:0,stdout:JSON.stringify([{results:tables.map(name=>({name,type:"table"}))}])};
  if(sql.startsWith("SELECT name FROM pragma_table_info")){const table=sql.match(/pragma_table_info\('([^']+)'\)/)[1];return {status:0,stdout:JSON.stringify([{results:(required[table]??["id"]).map(name=>({name}))}])};}
  if(sql.startsWith("SELECT COUNT(*)"))return {status:0,stdout:JSON.stringify([{results:[{count:1}]}])};
  return {status:1,stdout:""};
 },
 out:v=>out.push(v),err:v=>errors.push(v)
});
assert.equal(code,0,errors.join("\n"));
const report=JSON.parse(out[0]);
assert.equal(report.status,"ISOLATED_RESTORE_VERIFIED");
assert.equal(report.latestMigration,"0056_learning_premium_checkout_recovery.sql");
assert.equal(report.remoteMutationPerformed,false);
assert.equal(report.aggregateTableCountsMatched,tables.length);
assert.ok(calls.every(c=>!c.includes("import")&&!c.includes("apply")&&!c.includes("deploy")));
assert.ok(calls.filter(c=>c[0]==="d1"&&c[1]==="execute").every(c=>c.includes("--remote")&&c.includes("--command")));
const mismatchCalls=[];
const mismatchCode=await main({
 argv:["--config",configPath,"--database-name",args.databaseName,"--database-id",DB_ID,"--confirm-account-id",ACCOUNT,"--backup",backupPath,"--confirm-backup-sha256",SHA],
 verifyBackup:()=>({...backupReport}),
 run:(command)=>{
  mismatchCalls.push(command);
  if(command[0]==="whoami")return {status:0,stdout:JSON.stringify({loggedIn:true,accounts:[{id:ACCOUNT}]})};
  if(command[0]==="d1"&&command[1]==="info")return {status:0,stdout:JSON.stringify({uuid:DB_ID})};
  const sql=command[command.indexOf("--command")+1];
  if(sql.startsWith("SELECT name FROM d1_migrations"))return {status:0,stdout:JSON.stringify([{results:[{name:"0056_learning_premium_checkout_recovery.sql"}]}])};
  if(sql.startsWith("SELECT name, type FROM sqlite_master"))return {status:0,stdout:JSON.stringify([{results:tables.map(name=>({name,type:"table"}))}])};
  if(sql.startsWith("SELECT name FROM pragma_table_info")){const table=sql.match(/pragma_table_info\('([^']+)'\)/)[1];return {status:0,stdout:JSON.stringify([{results:(required[table]??["id"]).map(name=>({name}))}])};}
  if(sql.startsWith("SELECT COUNT(*)"))return {status:0,stdout:JSON.stringify([{results:[{count:2}]}])};
  return {status:1,stdout:""};
 },
 out:()=>{},err:()=>{}
});
assert.equal(mismatchCode,1,"aggregate row-count mismatch must fail closed");
rmSync(dir,{recursive:true,force:true});
console.log("Premium D1 isolated restore postflight tests passed");
