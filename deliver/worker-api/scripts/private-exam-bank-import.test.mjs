import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { activateExamBankRelease, buildExamBankImportSql, verifyExamBankRelease } from "./prepare-private-exam-bank-import.mjs";

function fixture() {
  const banks = [];
  for (const [slug, count] of Object.entries({
    "advanced-workplace-productivity":64,
    "career-launch-professional-readiness":60,
    "cybersecurity-digital-safety":60,
    "data-analysis-spreadsheets":60,
    "digital-marketing-social-media":64,
    "graphic-design-fundamentals":60,
    "practical-ai-productivity":60,
    "project-management-coordination":64,
    "small-business-entrepreneurship":60
  })) {
    const modules = count === 64 ? 8 : 10;
    const perModule = count / modules;
    const questions = Array.from({length:count},(_,i)=>({
      id:slug+"-"+i,module:"m"+String(Math.floor(i/perModule)+1).padStart(2,"0"),kind:"single",prompt:"A sufficiently detailed assessment question "+i,
      options:["Option A","Option B"],correct:[1],
      explain:"The second option is correct because it best satisfies the stated requirement and avoids the risks described in the question while preserving the intended outcome for the learner."
    }));
    banks.push({schemaVersion:1,courseSlug:slug,questionCount:count,questions});
  }
  return banks;
}

test("builds a versioned private import for all 552 questions",()=>{
 const result=buildExamBankImportSql(fixture(),1234);
 assert.equal(result.total,552);
 assert.equal(result.banks.length,9);
 assert.equal((result.sql.match(/INSERT OR IGNORE INTO learning_exam_bank_questions/g)||[]).length,552);
 assert.equal((result.sql.match(/INSERT INTO learning_exam_bank_active/g)||[]).length,0);
 assert.equal((result.activationSql.match(/INSERT INTO learning_exam_bank_active/g)||[]).length,9);
 assert.equal((result.activationSql.match(/UPDATE learning_attempts SET bank_version/g)||[]).length,9);
 assert.ok(result.activationSql.includes("json_each(learning_attempts.question_order)"));
 assert.match(result.sql,/-- PRIVATE EXAM ANSWER DATA/);
 assert.ok(result.sql.includes("correct_indexes_json"));
});

test("generated SQL imports complete banks, activates them and pins matching legacy attempts",()=>{
 const banks=fixture();
 const db=new DatabaseSync(":memory:");
 try {
  db.exec(readFileSync(new URL("../migrations/0043_learning_exam_bank_storage.sql",import.meta.url),"utf8"));
  db.exec("CREATE TABLE learning_attempts (id TEXT PRIMARY KEY, course_slug TEXT NOT NULL, status TEXT NOT NULL, question_order TEXT NOT NULL, bank_version TEXT)");
  for (const bank of banks) {
   db.prepare("INSERT INTO learning_attempts (id,course_slug,status,question_order,bank_version) VALUES (?,?,?,?,NULL)")
     .run("attempt-"+bank.courseSlug,bank.courseSlug,"in_progress",JSON.stringify(bank.questions.slice(0,2).map(q=>q.id)));
  }
  const result=buildExamBankImportSql(banks,1234);
  db.exec(result.sql);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM learning_exam_bank_active").get().n,0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM learning_exam_bank_questions").get().n,552);
  activateExamBankRelease(db,result.banks,1234);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM learning_exam_bank_active").get().n,9);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM learning_attempts WHERE bank_version IS NOT NULL").get().n,9);
  for (const bank of result.banks) {
   const active=db.prepare("SELECT bank_version FROM learning_exam_bank_active WHERE course_slug=?").get(bank.courseSlug);
   assert.equal(active.bank_version,bank.version);
   const pinned=db.prepare("SELECT bank_version FROM learning_attempts WHERE course_slug=?").get(bank.courseSlug);
   assert.equal(pinned.bank_version,bank.version);
  }
 } finally { db.close(); }
});

test("rejects partial, duplicate or unexpected course banks",()=>{
 const banks=fixture();
 assert.throws(()=>buildExamBankImportSql(banks.slice(1),1234),/Exactly nine/);
 banks[8].courseSlug=banks[0].courseSlug;
 assert.throws(()=>buildExamBankImportSql(banks,1234),/duplicate or unexpected/);
});

test("rejects invalid answer indexes, question kinds and explanation depth",()=>{
 const banks=fixture();
 banks[0].questions[0].correct=[2];
 assert.throws(()=>buildExamBankImportSql(banks,1234),/Invalid correct indexes/);
 const kinds=fixture(); kinds[0].questions[0].kind="unknown";
 assert.throws(()=>buildExamBankImportSql(kinds,1234),/Invalid question kind/);
 const explanations=fixture(); explanations[0].questions[0].explain="Too short";
 assert.throws(()=>buildExamBankImportSql(explanations,1234),/missing or too short/);
});

test("rejects a course bank with missing module coverage",()=>{
 const banks=fixture();
 banks[0].questions[0].module="m02";
 assert.throws(()=>buildExamBankImportSql(banks,1234),/Module question distribution mismatch/);
});

test("same source produces deterministic immutable bank versions",()=>{
 const banks=fixture();
 const first=buildExamBankImportSql(banks,1234);
 const second=buildExamBankImportSql(banks,5678);
 assert.deepEqual(first.banks.map(x=>x.version),second.banks.map(x=>x.version));
 assert.notEqual(first.sql,second.sql);
});

test("rejects multi-answer cardinality errors and duplicate question IDs",()=>{
 const banks=fixture();
 banks[0].questions[0].kind="multi";
 assert.throws(()=>buildExamBankImportSql(banks,1234),/Multi kind must have at least two/);
 const duplicate=fixture();
 duplicate[0].questions[1].id=duplicate[0].questions[0].id;
 assert.throws(()=>buildExamBankImportSql(duplicate,1234),/Missing or duplicate question ID/);
});
