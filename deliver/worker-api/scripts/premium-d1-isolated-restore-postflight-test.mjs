import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, verifyEvidence } from "./premium-d1-isolated-restore-postflight.mjs";

const dir=mkdtempSync(join(tmpdir(),"boztik-d1-postflight-"));
const configPath=join(dir,"wrangler.rehearsal.toml");
const backupPath=join(dir,"backup.sql");
const ACCOUNT="0123456789abcdef0123456789abcdef";
const DB_ID="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const SHA="a".repeat(64);
const tables=["d1_migrations","learning_lesson_visits","learning_purchases","learning_entitlements","learning_entitlement_events","learning_premium_events","learning_premium_content","learning_workbook_downloads","learning_premium_exam_attempts","learning_premium_lesson_visits","learning_premium_lesson_checks","learning_premium_lesson_completions","learning_premium_exam_review_unlocks","learning_learners","learning_certificates"];
const indexes=[
 {name:"uq_learning_premium_one_open_attempt",tbl_name:"learning_premium_exam_attempts",sql:"CREATE UNIQUE INDEX uq_learning_premium_one_open_attempt ON learning_premium_exam_attempts(learner_id, course_slug) WHERE submitted_at IS NULL"},
 {name:"uq_learning_purchases_one_open_per_learner_course",tbl_name:"learning_purchases",sql:"CREATE UNIQUE INDEX uq_learning_purchases_one_open_per_learner_course ON learning_purchases(learner_id, course_slug) WHERE learner_id IS NOT NULL AND status IN ('pending', 'approved')"},
 {name:"idx_learning_premium_events_claim",tbl_name:"learning_premium_events",sql:"CREATE INDEX idx_learning_premium_events_claim ON learning_premium_events(processing_until, received_at) WHERE processed_at IS NULL"}
];
const required={
 learning_purchases:["id","reference","learner_id","course_slug","amount_cents","currency","status","activation_status","reversed_cents","reversed_at","reconciliation_token","reconciliation_until","checkout_create_token","checkout_create_until","checkout_create_origin"],
 learning_entitlements:["id","learner_id","course_slug","source","status","revoke_source"],
 learning_premium_content:["course_slug","kind","r2_key","sha256","size_bytes","version","storage_provider"],
 learning_premium_exam_attempts:["id","learner_id","course_slug","exam_sha256","pass_mark","started_at","submitted_at","score_percent","passed","option_orders_json"],
 learning_certificates:["id","certificate_id","learner_id","course_slug","certificate_source","course_sha256","exam_sha256"]
};
const config=`name = "boztik-d1-rehearsal-import"
account_id = "${ACCOUNT}"
[[d1_databases]]
binding = "DB"
database_name = "boztik-deliver-recovery-20261231"
database_id = "${DB_ID}"
`;
writeFileSync(configPath,config);writeFileSync(backupPath,"offline backup fixture");
const args={configPath,databaseName:"boztik-deliver-recovery-20261231",databaseId:DB_ID,accountId:ACCOUNT,backupPath,backupSha256:SHA,baseline:"0053"};
const tableCounts=Object.fromEntries(tables.map(t=>[t,1]));
tableCounts.d1_migrations=58;
const migrationsRehearsed=["0054_learning_premium_webhook_claims.sql","0055_learning_premium_purchase_claims.sql","0056_learning_premium_checkout_recovery.sql"].map(name=>({name,bytes:1,sha256:SHA}));
const expectedMigrationLedger=Array.from({length:55},(_,index)=>"baseline-migration-"+index);
expectedMigrationLedger[54]="0053_learning_premium_storage_provider.sql";
expectedMigrationLedger.push(...migrationsRehearsed.map(item=>item.name));
const schemaObjects=[
 ...tables.map(name=>({type:"table",name,tbl_name:name,sql:'CREATE TABLE "'+name+'" ("id" TEXT)'})),
 ...indexes.map(item=>({type:"index",name:item.name,tbl_name:item.tbl_name,sql:item.sql}))
].sort((a,b)=>a.type.localeCompare(b.type)||a.name.localeCompare(b.name));
const backupReport={mode:"offline-incremental-backup-rehearsal-0053-to-0056",integrity:"ok",foreignKeyViolations:0,backup:{sha256:SHA,latestMigration:"0053_learning_premium_storage_provider.sql"},migrationsRehearsed,expectedMigrationLedger,backupMtimeMs:Date.now(),tableCounts,schemaObjects};
assert.equal(verifyEvidence({args,configText:config,backupReport}).ok,true);
const wrongBaseline={...backupReport,backup:{...backupReport.backup,latestMigration:"0052_learning_premium_exam_draft_versions.sql"}};
assert.equal(verifyEvidence({args,configText:config,backupReport:wrongBaseline}).ok,false);
const incompleteReplay={...backupReport,migrationsRehearsed:migrationsRehearsed.slice(0,-1)};
assert.equal(verifyEvidence({args,configText:config,backupReport:incompleteReplay}).ok,false);
const alteredLedger={...backupReport,expectedMigrationLedger:expectedMigrationLedger.map((name,index)=>index===56?"0054_wrong.sql":name)};
assert.equal(verifyEvidence({args,configText:config,backupReport:alteredLedger}).ok,false);
assert.equal(verifyEvidence({args,configText:config+"\nroutes = [{ pattern = \"example.com\" }]\n",backupReport}).ok,false);
assert.equal(verifyEvidence({args,configText:config+"\n[[routes]]\npattern = \"example.com\"\n",backupReport}).ok,false);
const noR2Config=config.replace(/\[\[r2_buckets\]\][\s\S]*$/,"");
assert.equal(verifyEvidence({args,configText:noR2Config,backupReport}).ok,true);
const productionR2Config=noR2Config+`\n[[r2_buckets]]\nbinding = "BUCKET"\nbucket_name = "boztik-deliveries"\n`;
assert.equal(verifyEvidence({args,configText:productionR2Config,backupReport}).ok,false,"production R2 must remain forbidden");
assert.equal(verifyEvidence({args:{...args,databaseName:"boztik-deliver"},configText:config,backupReport}).ok,false);

const calls=[],out=[],errors=[];
const code=await main({
 argv:["--config",configPath,"--database-name",args.databaseName,"--database-id",DB_ID,"--confirm-account-id",ACCOUNT,"--backup",backupPath,"--confirm-backup-sha256",SHA,"--baseline","0053"],
 verifyBackup:()=>({...backupReport}),
 run:(command)=>{
  calls.push(command);
  if(command[0]==="whoami")return {status:0,stdout:JSON.stringify({loggedIn:true,accounts:[{id:ACCOUNT}]})};
  if(command[0]==="d1"&&command[1]==="info")return {status:0,stdout:JSON.stringify({uuid:DB_ID})};
  const sql=command[command.indexOf("--command")+1];
  if(sql.startsWith("SELECT name FROM d1_migrations"))return {status:0,stdout:JSON.stringify([{results:expectedMigrationLedger.map(name=>({name}))}])};
  if(sql.startsWith("SELECT type, name, tbl_name, sql FROM sqlite_master")) {
   const catalogue=[...schemaObjects,{type:"table",name:"_cf_KV",tbl_name:"_cf_KV",sql:"CREATE TABLE _cf_KV (key TEXT)"}];
   return {status:0,stdout:JSON.stringify([{results:sql.includes("name != '_cf_KV'")?catalogue.filter(item=>item.name!=="_cf_KV"):catalogue}])};
  }
  if(sql.startsWith("SELECT name, tbl_name, sql FROM sqlite_master"))return {status:0,stdout:JSON.stringify([{results:indexes}])};
  if(sql==="PRAGMA quick_check")return {status:0,stdout:JSON.stringify([{results:[{quick_check:"ok"}]}])};
  if(sql==="PRAGMA foreign_key_check")return {status:0,stdout:JSON.stringify([{results:[]}])};
  if(sql.startsWith("SELECT name FROM pragma_table_info")){const table=sql.match(/pragma_table_info\('([^']+)'\)/)[1];return {status:0,stdout:JSON.stringify([{results:(required[table]??["id"]).map(name=>({name}))}])};}
  if(sql.startsWith("SELECT COUNT(*)")){const table=sql.match(/FROM "([^"]+)"/)[1];return {status:0,stdout:JSON.stringify([{results:[{count:backupReport.tableCounts[table]}]}])};}
  return {status:1,stdout:""};
 },
 out:v=>out.push(v),err:v=>errors.push(v)
});
assert.equal(code,0,errors.join("\n"));
const report=JSON.parse(out[0]);
assert.equal(report.status,"ISOLATED_RESTORE_VERIFIED");
assert.equal(report.latestMigration,"0056_learning_premium_checkout_recovery.sql");
assert.equal(report.migrationLedgerRowsMatched,58);
assert.equal(report.remoteMutationPerformed,false);
assert.equal(report.aggregateTableCountsMatched,tables.length);
assert.equal(report.schemaObjectsVerified,schemaObjects.length);
assert.ok(calls.some(c=>c.includes("--command") && c[c.indexOf("--command")+1].includes("name != '_cf_KV'")));
assert.equal(report.criticalIndexesVerified,3);
assert.equal(report.quickCheck,"ok");
assert.equal(report.foreignKeyViolations,0);
assert.ok(calls.every(c=>!c.includes("import")&&!c.includes("apply")&&!c.includes("deploy")));
assert.ok(calls.filter(c=>c[0]==="d1"&&c[1]==="execute").every(c=>c.includes("--remote")&&c.includes("--command")));
const mismatchCalls=[];
const mismatchCode=await main({
 argv:["--config",configPath,"--database-name",args.databaseName,"--database-id",DB_ID,"--confirm-account-id",ACCOUNT,"--backup",backupPath,"--confirm-backup-sha256",SHA,"--baseline","0053"],
 verifyBackup:()=>({...backupReport}),
 run:(command)=>{
  mismatchCalls.push(command);
  if(command[0]==="whoami")return {status:0,stdout:JSON.stringify({loggedIn:true,accounts:[{id:ACCOUNT}]})};
  if(command[0]==="d1"&&command[1]==="info")return {status:0,stdout:JSON.stringify({uuid:DB_ID})};
  const sql=command[command.indexOf("--command")+1];
  if(sql.startsWith("SELECT name FROM d1_migrations"))return {status:0,stdout:JSON.stringify([{results:expectedMigrationLedger.map(name=>({name}))}])};
  if(sql.startsWith("SELECT type, name, tbl_name, sql FROM sqlite_master"))return {status:0,stdout:JSON.stringify([{results:schemaObjects}])};
  if(sql.startsWith("SELECT name, tbl_name, sql FROM sqlite_master"))return {status:0,stdout:JSON.stringify([{results:indexes}])};
  if(sql==="PRAGMA quick_check")return {status:0,stdout:JSON.stringify([{results:[{quick_check:"ok"}]}])};
  if(sql==="PRAGMA foreign_key_check")return {status:0,stdout:JSON.stringify([{results:[]}])};
  if(sql.startsWith("SELECT name FROM pragma_table_info")){const table=sql.match(/pragma_table_info\('([^']+)'\)/)[1];return {status:0,stdout:JSON.stringify([{results:(required[table]??["id"]).map(name=>({name}))}])};}
  if(sql.startsWith("SELECT COUNT(*)"))return {status:0,stdout:JSON.stringify([{results:[{count:2}]}])};
  return {status:1,stdout:""};
 },
 out:()=>{},err:()=>{}
});
assert.equal(mismatchCode,1,"aggregate row-count mismatch must fail closed");

// Each critical postflight gate must fail closed independently.
async function assertFaultRejected(fault) {
 const faultErrors=[];
 const result=await main({
  argv:["--config",configPath,"--database-name",args.databaseName,"--database-id",DB_ID,"--confirm-account-id",ACCOUNT,"--backup",backupPath,"--confirm-backup-sha256",SHA,"--baseline","0053"],
  verifyBackup:()=>({...backupReport}),
  run:(command)=>{
   if(command[0]==="whoami")return {status:0,stdout:JSON.stringify({loggedIn:true,accounts:[{id:ACCOUNT}]})};
   if(command[0]==="d1"&&command[1]==="info")return {status:0,stdout:JSON.stringify({uuid:DB_ID})};
   const sql=command[command.indexOf("--command")+1];
   if(sql.startsWith("SELECT name FROM d1_migrations"))return {status:0,stdout:JSON.stringify([{results:expectedMigrationLedger.map((name,index)=>({name:fault==="ledger"&&index===56?"0054_tampered.sql":name}))}])};
   if(sql.startsWith("SELECT type, name, tbl_name, sql FROM sqlite_master")){
    const remoteSchema=fault==="schema"?schemaObjects.slice(1):fault==="altered-index"?schemaObjects.map((item)=>item.name===indexes[0].name?{...item,sql:item.sql+" /* altered */"}:item):schemaObjects;
    const catalogue=[...remoteSchema,{type:"table",name:"_cf_KV",tbl_name:"_cf_KV",sql:"CREATE TABLE _cf_KV (key TEXT)"}];
    return {status:0,stdout:JSON.stringify([{results:sql.includes("name != '_cf_KV'")?catalogue.filter(item=>item.name!=="_cf_KV"):catalogue}])};
   }
   if(sql.startsWith("SELECT name, tbl_name, sql FROM sqlite_master")){
    const rows=fault==="missing-index"?indexes.slice(1):fault==="altered-index"?indexes.map((item,index)=>index===0?{...item,sql:item.sql+" /* altered */"}:item):indexes;
    return {status:0,stdout:JSON.stringify([{results:rows}])};
   }
   if(sql==="PRAGMA quick_check")return {status:0,stdout:JSON.stringify([{results:[{quick_check:fault==="integrity"?"corrupt":"ok"}]}])};
   if(sql==="PRAGMA foreign_key_check")return {status:0,stdout:JSON.stringify([{results:fault==="foreign-key"?[{table:"child",rowid:1,parent:"parent",fkid:0}]:[]}])};
   if(sql.startsWith("SELECT name FROM pragma_table_info")){const table=sql.match(/pragma_table_info\('([^']+)'\)/)[1];return {status:0,stdout:JSON.stringify([{results:(required[table]??["id"]).map(name=>({name}))}])};}
   if(sql.startsWith("SELECT COUNT(*)")){const table=sql.match(/FROM "([^"]+)"/)[1];return {status:0,stdout:JSON.stringify([{results:[{count:backupReport.tableCounts[table]}]}])};}
   return {status:1,stdout:""};
  },
  out:()=>{},err:value=>faultErrors.push(value)
 });
 assert.equal(result,1,"fault must be rejected: "+fault);
 assert.ok(faultErrors.length>0,"failure must be reported: "+fault);
}
for(const fault of ["ledger","schema","missing-index","altered-index","integrity","foreign-key"]) await assertFaultRejected(fault);

rmSync(dir,{recursive:true,force:true});
console.log("Premium D1 isolated restore postflight tests passed (historical 0053 baseline)");
