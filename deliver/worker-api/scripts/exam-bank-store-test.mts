import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { loadExamBank } from "../src/learning/exam-bank-store.ts";
import { SqliteD1 } from "./lib/sqlite-d1.mts";
import { activateExamBankRelease, buildExamBankImportSql } from "./prepare-private-exam-bank-import.mjs";

const slug = "sample-course";
const questions = [
  { id:"q-001", module:"m01", kind:"single", prompt:"A sufficiently detailed question prompt", options:["A","B"], correct:[1], explain:"A sufficiently detailed explanation that explains why this option is correct and how it meets the requirements described in the question." },
  { id:"q-002", module:"m02", kind:"multi", prompt:"A second sufficiently detailed question", options:["A","B","C"], correct:[0,2], explain:"A second sufficiently detailed explanation that explains why both selected options are correct and why the remaining choice is not suitable." }
];
const canonical = JSON.stringify({ schemaVersion:1, courseSlug:slug, questionCount:questions.length, questions });
const version = createHash("sha256").update(canonical,"utf8").digest("hex");

function makeDb() {
  const DB = new SqliteD1();
  DB.raw.prepare("INSERT INTO learning_exam_bank_versions (course_slug,bank_version,schema_version,question_count,content_sha256,imported_at) VALUES (?,?,1,?,?,100)")
    .run(slug,version,questions.length,version);
  for (const [position,q] of questions.entries()) {
    DB.raw.prepare("INSERT INTO learning_exam_bank_questions (course_slug,bank_version,question_id,question_position,module_id,kind,prompt,options_json,correct_indexes_json,explanation) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(slug,version,q.id,position,q.module,q.kind,q.prompt,JSON.stringify(q.options),JSON.stringify(q.correct),q.explain);
  }
  DB.raw.prepare("INSERT INTO learning_exam_bank_active (course_slug,bank_version,activated_at) VALUES (?,?,200)")
    .run(slug,version);
  return DB;
}

test("loads the active private bank in source order and validates its content digest", async()=>{
 const DB=makeDb();
 try {
  const loaded=await loadExamBank({DB} as any,slug);
  assert.equal(loaded.version,version);
  assert.deepEqual(loaded.questions,questions);
 } finally { DB.raw.close(); }
});

test("fails closed when the active bank is missing", async()=>{
 const DB=new SqliteD1();
 try {
  await assert.rejects(()=>loadExamBank({DB} as any,slug),(e:any)=>e.status===503&&e.code==="exam_bank_unavailable");
 } finally { DB.raw.close(); }
});

test("fails closed when stored row counts do not match version metadata", async()=>{
 const DB=makeDb();
 try {
  DB.raw.exec("DROP TRIGGER learning_exam_bank_questions_no_delete");
  DB.raw.prepare("DELETE FROM learning_exam_bank_questions WHERE question_id = ?").run("q-002");
  // Test-only removal bypasses the immutable trigger to simulate a damaged/incomplete import.
  await assert.rejects(()=>loadExamBank({DB} as any,slug),(e:any)=>e.status===503&&e.code==="exam_bank_unavailable");
 } finally { DB.raw.close(); }
});

test("fails closed when answer indexes exceed the option list", async()=>{
 const DB=makeDb();
 try {
  DB.raw.exec("DROP TRIGGER learning_exam_bank_questions_no_update");
  DB.raw.prepare("UPDATE learning_exam_bank_questions SET correct_indexes_json='[9]' WHERE question_id='q-001'").run();
  await assert.rejects(()=>loadExamBank({DB} as any,slug),(e:any)=>e.status===503&&e.code==="exam_bank_unavailable");
 } finally { DB.raw.close(); }
});


test("private importer SQL activates all nine banks and runtime verifies the imported digest", async()=>{
 const rules={
  "advanced-workplace-productivity":64,
  "career-launch-professional-readiness":60,
  "cybersecurity-digital-safety":60,
  "data-analysis-spreadsheets":60,
  "digital-marketing-social-media":64,
  "graphic-design-fundamentals":60,
  "practical-ai-productivity":60,
  "project-management-coordination":64,
  "small-business-entrepreneurship":60
 };
 const banks=Object.entries(rules).map(([courseSlug,count])=>{
  const modules=count===64?8:10, perModule=count/modules;
  const singleEnd=count===64?35:33, scenarioEnd=singleEnd+(count===64?13:12), multiEnd=scenarioEnd+8;
  const questions=Array.from({length:count},(_,i)=>{
   const kind=i<singleEnd?"single":i<scenarioEnd?"scenario":i<multiEnd?"multi":"truefalse";
   const options=kind==="multi"?["Option A","Option B","Option C"]:kind==="truefalse"?["True","False"]:["Option A","Option B"];
   const correct=kind==="multi"?[0,1]:[1];
   return {
    id:courseSlug+"-"+i,module:"m"+String(Math.floor(i/perModule)+1).padStart(2,"0"),
    kind,prompt:"A sufficiently detailed assessment question "+i,
    options,correct,
    explain:"The second option is correct because it best satisfies the stated requirement and avoids the risks described in the question while preserving the intended outcome for the learner."
   };
  });
  return {schemaVersion:1,courseSlug,questionCount:count,questions};
 });
 const generated=buildExamBankImportSql(banks,1234);
 const DB=new SqliteD1();
 try {
  DB.raw.exec(generated.sql);
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_exam_bank_questions").get().n,552);
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_exam_bank_active").get().n,0);
  activateExamBankRelease(DB.raw,generated.banks,1234);
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_exam_bank_active").get().n,9);
  const loaded=await loadExamBank({DB} as any,"practical-ai-productivity");
  assert.equal(loaded.version,generated.banks.find(x=>x.courseSlug==="practical-ai-productivity")!.version);
  assert.deepEqual(loaded.questions,banks.find(x=>x.courseSlug==="practical-ai-productivity")!.questions);
 } finally { DB.raw.close(); }
});
