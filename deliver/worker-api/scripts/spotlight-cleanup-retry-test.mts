import assert from "node:assert/strict";
import { TestD1, Bucket } from "./support/test-d1.mts";
import { runSpotlightRetention, deferSpotlightCleanup, clearSpotlightCleanupRetry } from "../src/lib/spotlight-retention.ts";
import { cleanupSpotlightExpiry } from "../src/lib/cleanup.ts";

const db=new TestD1(), bucket=new Bucket(), env:any={DB:db,BUCKET:bucket};
const now=Math.floor(Date.now()/1000), id=(n:number)=>String(n).padStart(20,"0");
const addArchived=(n:number,key:string|null,created=now-40*86400)=>{
 db.raw.prepare(`INSERT INTO spotlight_profiles
 (id,slug,display_name,tagline,description,category,contact_email,social_links,status,application_status,created_at,updated_at,archived_at,published_at,editorial_image_key)
 VALUES(?,?,?,?,?,?,?,?, 'archived','declined',?,?,?,?,?)`)
 .run(id(n),"archived-"+n,"Archived "+n,"Tagline","A sufficiently descriptive archived test profile.","creator","private@example.test","{}",created,created,created,null,key);
};
addArchived(1,`spotlight/${id(1)}/${"a".repeat(16)}`);
addArchived(2,null,now-39*86400);
const retentionKey=`spotlight/${id(1)}/${"a".repeat(16)}`;
bucket.objects.set(retentionKey,10); bucket.fail.add(retentionKey);
const failed=await runSpotlightRetention(env,1);
assert.equal(failed.failed,1);
const retry=db.raw.prepare("SELECT attempts,next_attempt_at,last_error FROM spotlight_cleanup_retries WHERE profile_id=? AND task='retention'").get(id(1)) as any;
assert.equal(retry.attempts,1); assert.ok(retry.next_attempt_at>=now+300 && retry.next_attempt_at<=now+305); assert.equal(retry.last_error,"retention_redaction_failed");
const next=await runSpotlightRetention(env,1);
assert.equal(next.redacted,1,"the failed oldest record is deferred so the next eligible profile proceeds");
assert.ok((db.raw.prepare("SELECT redacted_at FROM spotlight_profiles WHERE id=?").get(id(2)) as any).redacted_at>0);
await deferSpotlightCleanup(env,id(1),"expiry","expiry_cleanup_failed",now);
await deferSpotlightCleanup(env,id(1),"retention","retention_redaction_failed",now+1);
const both=db.raw.prepare("SELECT task,attempts,next_attempt_at FROM spotlight_cleanup_retries WHERE profile_id=? ORDER BY task").all(id(1)) as any[];
assert.equal(both.length,2); assert.equal(both.find(x=>x.task==="expiry").attempts,1); assert.equal(both.find(x=>x.task==="retention").attempts,2);
assert.equal(both.find(x=>x.task==="retention").next_attempt_at,now+601,"retry delay doubles after a second consecutive failure");
await clearSpotlightCleanupRetry(env,id(1),"expiry");
assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_cleanup_retries WHERE profile_id=? AND task='expiry'").get(id(1)) as any).c,0);
assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_cleanup_retries WHERE profile_id=? AND task='retention'").get(id(1)) as any).c,1);
bucket.fail.clear();
db.raw.prepare("UPDATE spotlight_cleanup_retries SET next_attempt_at=? WHERE profile_id=? AND task='retention'").run(now+600,id(1));
assert.equal((await runSpotlightRetention(env,10)).redacted,0,"retry waits for its scheduled backoff even after R2 recovers");
db.raw.prepare("UPDATE spotlight_cleanup_retries SET next_attempt_at=? WHERE profile_id=? AND task='retention'").run(now-1,id(1));
assert.equal((await runSpotlightRetention(env,10)).redacted,1,"the record is retried after backoff");
assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_cleanup_retries WHERE profile_id=?").get(id(1)) as any).c,0);

const expired=id(3);
db.raw.prepare(`INSERT INTO spotlight_profiles
 (id,slug,display_name,tagline,description,category,contact_email,social_links,status,application_status,created_at,updated_at,published_at,listing_expires_at,image_key,image_size,image_content_type)
 VALUES(?,?,?,?,?,?,?,?, 'published','published',?,?,NULL,?,?,10,'image/png')`)
 .run(expired,"expired-3","Expired 3","Tagline","An expired listing used to test expiry retry fairness.","creator","","{}",now-1000,now-1000,now-20,`spotlight/${expired}/${"b".repeat(16)}`);
const expiryKey=`spotlight/${expired}/${"b".repeat(16)}`;
bucket.objects.set(expiryKey,10); bucket.fail.add(expiryKey);
const expiryHealthy=id(4);
db.raw.prepare(`INSERT INTO spotlight_profiles
 (id,slug,display_name,tagline,description,category,contact_email,social_links,status,application_status,created_at,updated_at,published_at,listing_expires_at)
 VALUES(?,?,?,?,?,?,?,?,'published','published',?,?,NULL,?)`)
 .run(expiryHealthy,"expired-4","Expired 4","Tagline","A healthy expired listing must not be starved by a failing neighbour.","creator","","{}",now-900,now-900,now-1);
const expiryFail=await cleanupSpotlightExpiry(env,1);
assert.equal(expiryFail.failed,1);
const expiryRetry=db.raw.prepare("SELECT attempts,next_attempt_at FROM spotlight_cleanup_retries WHERE profile_id=? AND task='expiry'").get(expired) as any;
assert.equal(expiryRetry.attempts,1); assert.ok(expiryRetry.next_attempt_at>=now+300 && expiryRetry.next_attempt_at<=now+305);
const expiryNext=await cleanupSpotlightExpiry(env,1);
assert.equal(expiryNext.expired,1,"a healthy later expiry record proceeds while the failing record is deferred");
assert.equal((await cleanupSpotlightExpiry(env,1)).expired,0,"the failed expiry record is not selected again during backoff");
bucket.fail.delete(expiryKey);
db.raw.prepare("UPDATE spotlight_cleanup_retries SET next_attempt_at=? WHERE profile_id=? AND task='expiry'").run(now-1,expired);
const expiryRecovered=await cleanupSpotlightExpiry(env,10);
assert.equal(expiryRecovered.expired,1,"the expiry task resumes after its backoff when R2 recovers");
assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_cleanup_retries WHERE profile_id=? AND task='expiry'").get(expired) as any).c,0,"successful expiry cleanup clears its retry marker");
console.log("Spotlight cleanup retry/backoff tests passed.");
