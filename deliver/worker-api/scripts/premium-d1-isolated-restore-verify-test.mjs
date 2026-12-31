import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { main, verifySnapshot } from "./premium-d1-isolated-restore-verify.mjs";

const dir=mkdtempSync(join(tmpdir(),"boztik-premium-restore-verify-"));
const configPath=join(dir,"wrangler.rehearsal.toml");
const backupPath=join(dir,"backup.sql");
const ACCOUNT="0123456789abcdef0123456789abcdef";
const DB="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const SHA="a".repeat(64);
const worker="boztik-deliver-api-rehearsal";
const database="boztik-deliver-rehearsal";
const tables=[
 "learning_lesson_visits","learning_purchases","learning_entitlements","learning_entitlement_events",
 "learning_premium_events","learning_premium_content","learning_workbook_downloads",
 "learning_premium_exam_attempts","learning_premium_lesson_visits","learning_premium_lesson_checks",
 "learning_premium_lesson_completions","learning_premium_exam_review_unlocks","learning_learners","learning_certificates"
];
const config=`name = "${worker}"
account_id = "${ACCOUNT}"
[[d1_databases]]
binding = "DB"
database_name = "${database}"
database_id = "${DB}"
[[r2_buckets]]
binding = "BUCKET"
bucket_name = "boztik-deliveries-rehearsal"
`;
writeFileSync(configPath,config);
writeFileSync(backupPath,"synthetic backup bytes");
const migrations=readdirSync(resolve("migrations")).filter(n=>/^\d{4}_.+\.sql$/.test(n)&&n<="0056_learning_premium_checkout_recovery.sql").sort();
const ledgerRows=[...migrations];\nconst duplicatePrefix=ledgerRows.findIndex((name,i)=>i>0&&name.slice(0,4)===ledgerRows[i-1].slice(0,4));\nif(duplicatePrefix>0) [ledgerRows[duplicatePrefix-1],ledgerRows[duplicatePrefix]]=[ledgerRows[duplicatePrefix],ledgerRows[duplicatePrefix-1]];\nconst tableCounts=Object.fromEntries(tables.map(t=>[t,0]));
const backupReport={integrity:"ok",foreignKeyViolations:0,backup:{sha256:SHA,latestMigration:"0056_learning_premium_checkout_recovery.sql"},tableCounts};
const args={configPath,databaseName:database,databaseId:DB,accountId:ACCOUNT,backupPath,backupSha256:SHA};
const good=verifySnapshot({args,configText:config,backupReport});
assert.equal(good.ok,true,good.errors?.join("; "));
assert.equal(verifySnapshot({args:{...args,databaseName:"boztik-deliver"},configText:config,backupReport}).ok,false);
assert.equal(verifySnapshot({args,configText:config.replace(worker,"boztik-api"),backupReport}).ok,false);
assert.equal(verifySnapshot({args,configText:config+"\nroutes = [{ pattern = \"test.example.com\" }]\n",backupReport}).ok,false);
assert.equal(verifySnapshot({args,configText:config,backupReport:{...backupReport,integrity:"failed"}}).ok,false);

const calls=[];
const output=[];
const errors=[];
const response=(rows)=>({status:0,stdout:JSON.stringify({success:true,results:[{results:rows}]})});
const runner=(command)=>{
 calls.push(command);
 if(command[0]==="whoami") return {status:0,stdout:JSON.stringify({loggedIn:true,accounts:[{id:ACCOUNT}]})};
 if(command[0]==="d1"&&command[1]==="info") return {status:0,stdout:JSON.stringify({uuid:DB})};
 const sql=command[command.indexOf("--command")+1];
 if(sql==="SELECT name FROM d1_migrations ORDER BY id ASC") return response(ledgerRows.map(name=>({name})));
 if(sql.includes("sqlite_master")) return response(tables.map(name=>({name})));
 const table=sql.match(/FROM "([^"]+)"/)?.[1];
 assert.ok(tables.includes(table),"unexpected SQL table: "+sql);
 return response([{count:0}]);
};
const code=main({argv:["--config",configPath,"--database-name",database,"--database-id",DB,"--confirm-account-id",ACCOUNT,"--backup",backupPath,"--confirm-backup-sha256",SHA],runner,verifyBackup:()=>backupReport,out:x=>output.push(x),err:x=>errors.push(x)});
assert.equal(code,0,errors.join("\n"));
const report=JSON.parse(output[0]);
assert.equal(report.status,"ISOLATED_D1_RESTORE_VERIFIED");
assert.equal(report.aggregateCountsMatchOfflineBackup,true);
assert.equal(report.remoteMutationPerformed,false);
assert.equal(report.workerHealthAndApplicationSmokeTestsPerformed,false);
assert.equal(calls.filter(x=>x[0]==="d1"&&x[1]==="execute").length,1+1+tables.length);
assert.ok(calls.every(x=>!x.includes("import")&&!x.includes("deploy")&&!x.includes("apply")));

const mismatchErrors=[];
const mismatch=main({argv:["--config",configPath,"--database-name",database,"--database-id",DB,"--confirm-account-id",ACCOUNT,"--backup",backupPath,"--confirm-backup-sha256",SHA],runner:(cmd)=>cmd[0]==="whoami"?{status:0,stdout:JSON.stringify({loggedIn:true,accounts:[{id:ACCOUNT}]})}:{status:0,stdout:JSON.stringify({uuid:"ffffffff-ffff-ffff-ffff-ffffffffffff"})},verifyBackup:()=>backupReport,out:()=>{},err:x=>mismatchErrors.push(x)});
assert.equal(mismatch,1);
assert.match(mismatchErrors.join("\n"),/UUID mismatch/);

rmSync(dir,{recursive:true,force:true});
console.log("Premium isolated D1 restore verification tests passed");
