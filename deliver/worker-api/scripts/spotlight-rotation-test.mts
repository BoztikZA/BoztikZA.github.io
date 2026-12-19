import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { rotateSpotlightFeature } from "../src/lib/cleanup.ts";
class Statement {
  args: unknown[] = [];
  constructor(readonly db: TestD1, readonly sql: string) {}
  bind(...args: unknown[]) { this.args=args; return this; }
  async first() { return (this.db.raw.prepare(this.sql).get(...(this.args as never[])) as any) ?? null; }
  async all() { const results=this.db.raw.prepare(this.sql).all(...(this.args as never[])) as any[]; if(this.sql.includes("SELECT id,COALESCE(published_at,created_at) AS sort_at FROM spotlight_profiles")) this.db.candidateRowsReturned+=results.length; return { results }; }
  async run() { const result=this.db.raw.prepare(this.sql).run(...(this.args as never[])); return { meta:{changes:Number(result.changes)} }; }
}
class TestD1 {
  raw=new DatabaseSync(":memory:");
  candidateRowsReturned=0;
  prepare(sql:string) { return new Statement(this,sql); }
  async batch(statements:Statement[]) {
    const results:unknown[]=[]; this.raw.exec("BEGIN");
    try { for(const statement of statements) results.push(await statement.run()); this.raw.exec("COMMIT"); return results; }
    catch(error) { this.raw.exec("ROLLBACK"); throw error; }
  }
}
const db=new TestD1();
const migrations=new URL("../migrations/",import.meta.url);
for(const file of readdirSync(migrations).filter(name=>name.endsWith(".sql")).sort()) db.raw.exec(readFileSync(new URL(file,migrations),"utf8"));
// The production candidate query must use the matching expression index and avoid a full temporary sort.
const rotationPlan=db.raw.prepare(`EXPLAIN QUERY PLAN
  SELECT id,COALESCE(published_at,created_at) AS sort_at
    FROM spotlight_profiles
   WHERE status='published'
     AND application_status IN ('approved','published')
     AND (listing_expires_at IS NULL OR listing_expires_at>?)
     AND (featured_until IS NULL OR featured_until<=?)
   ORDER BY COALESCE(published_at,created_at),id
   LIMIT ?`).all(Math.floor(Date.now()/1000),Math.floor(Date.now()/1000),4) as any[];
const rotationPlanDetails=rotationPlan.map(row=>String(row.detail||"")).join(" | ");
assert.match(rotationPlanDetails,/idx_spotlight_profiles_rotation_queue/i,"rotation queue uses its expression index");
assert.doesNotMatch(rotationPlanDetails,/USE TEMP B-TREE FOR ORDER BY/i,"rotation queue avoids a temporary sort");
const now=Math.floor(Date.now()/1000);
const add=db.raw.prepare("INSERT INTO spotlight_profiles(id,slug,display_name,tagline,description,category,contact_email,status,application_status,created_at,updated_at,published_at,listing_expires_at) VALUES(?,?,?,?,?,?,?,'published','published',?,?,?,?)");
add.run("aaaaaaaaaaaaaaaaaaaa","alpha","Alpha Studio","Alpha makes things","A published profile used to test the automatic rotation lifecycle.","creator","",now-200,now-200,now-200,now+30*86400);
add.run("bbbbbbbbbbbbbbbbbbbb","bravo","Bravo Studio","Bravo makes things","A published profile used to test the automatic rotation lifecycle.","creator","",now-100,now-100,now-100,now+30*86400);
const env={DB:db} as never;
// Spotlight 2.0: up to four concurrent featured slots. With two eligible profiles, both fill immediately.
const first=await rotateSpotlightFeature(env);
assert.equal(first.rotated,true);
assert.deepEqual(first.filled.sort(),["aaaaaaaaaaaaaaaaaaaa","bbbbbbbbbbbbbbbbbbbb"]);
const active=()=>db.raw.prepare("SELECT id,featured_source FROM spotlight_profiles WHERE featured_until>? ORDER BY id").all(Math.floor(Date.now()/1000)) as any[];
assert.equal(active().length,2);
assert.ok(active().every(r=>r.featured_source==="auto"));
const alphaExpiry=(db.raw.prepare("SELECT listing_expires_at FROM spotlight_profiles WHERE id=?").get("aaaaaaaaaaaaaaaaaaaa") as any).listing_expires_at;
// Nothing to do on an immediate second run.
const immediate=await rotateSpotlightFeature(env);
assert.equal(immediate.rotated,false);
assert.equal(active().length,2);
// A lapsed auto placement is released (listing term untouched) and re-queued.
db.raw.prepare("UPDATE spotlight_profiles SET featured_until=? WHERE id=?").run(now-1,"aaaaaaaaaaaaaaaaaaaa");
const second=await rotateSpotlightFeature(env);
assert.equal(second.rotated,true);
assert.deepEqual(second.filled,["aaaaaaaaaaaaaaaaaaaa"]);
assert.equal(Number((db.raw.prepare("SELECT listing_expires_at FROM spotlight_profiles WHERE id=?").get("aaaaaaaaaaaaaaaaaaaa") as any).listing_expires_at),Number(alphaExpiry));
// Candidate hydration is bounded by the number of free featured slots, even when the eligible queue is large.
for(let i=0;i<120;i++){ add.run(String(i).padStart(20,"e"),"bulk-"+i,"Bulk "+i,"Bulk profile","An eligible profile used to verify bounded rotation candidate loading.","creator","",now-500+i,now-500+i,now-500+i,now+30*86400); }
db.raw.prepare("UPDATE spotlight_profiles SET featured_until=NULL,featured_source=NULL").run();
db.raw.prepare("UPDATE spotlight_rotation_state SET auto_fill=1,last_profile_id=NULL WHERE id=1").run();
db.candidateRowsReturned=0;
const bounded=await rotateSpotlightFeature(env);
assert.equal(bounded.filled.length,4);
assert.ok(db.candidateRowsReturned<=4,"rotation loads no more candidate rows than there are free slots");
assert.equal(active().length,4);
db.raw.prepare("UPDATE spotlight_profiles SET featured_until=NULL,featured_source=NULL").run();
db.raw.prepare("DELETE FROM spotlight_profiles WHERE id NOT LIKE 'eeeeeeeeeeeeeeee%'").run();
db.raw.prepare("UPDATE spotlight_rotation_state SET last_profile_id=NULL WHERE id=1").run();
// Never more than four, even with many eligible profiles.
for(let i=0;i<6;i++){ add.run("c".repeat(19)+String(i),"c"+i,"Cee "+i,"Cee makes things","A published profile used to test the four slot cap.","creator","",now-50+i,now-50+i,now-50+i,now+30*86400); }
db.raw.prepare("UPDATE spotlight_profiles SET featured_until=NULL,featured_source=NULL").run();
const filled=await rotateSpotlightFeature(env);
assert.equal(filled.filled.length,4);
assert.equal(active().length,4);
assert.equal((await rotateSpotlightFeature(env)).rotated,false);
// Round-robin fairness: when slots free up, the queue continues after the last featured profile instead of restarting.
const seen=new Set(filled.filled);
db.raw.prepare("UPDATE spotlight_profiles SET featured_until=NULL,featured_source=NULL").run();
const next=await rotateSpotlightFeature(env);
assert.ok(next.filled.some(id=>!seen.has(id)),"the next cycle reaches profiles that were not featured last time");
// Profiles without a listing expiry are treated as active by the public featured
// query and manual placement flow, so automatic rotation must treat them the same way.
db.raw.prepare("UPDATE spotlight_profiles SET status='archived',featured_until=NULL,featured_source=NULL").run();
add.run("dddddddddddddddddddd","delta","Delta Studio","Delta makes things","A published profile with no configured listing expiry.","creator","",now-10,now-10,now-10,null);
db.raw.prepare("UPDATE spotlight_rotation_state SET auto_fill=1,last_profile_id=NULL WHERE id=1").run();
const noExpiry=await rotateSpotlightFeature(env);
assert.deepEqual(noExpiry.filled,["dddddddddddddddddddd"],"a published listing with NULL expiry remains eligible for automatic featuring");

// Auto-fill can be switched off by an administrator.
db.raw.prepare("UPDATE spotlight_profiles SET featured_until=NULL,featured_source=NULL").run();
db.raw.prepare("UPDATE spotlight_rotation_state SET auto_fill=0 WHERE id=1").run();
assert.equal((await rotateSpotlightFeature(env)).rotated,false);
assert.equal(active().length,0);
console.log("Spotlight four-slot featured rotation tests passed.");
