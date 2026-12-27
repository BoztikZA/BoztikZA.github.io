import test from "node:test";
import assert from "node:assert/strict";
import { buildExamBankImportSql } from "./prepare-private-exam-bank-import.mjs";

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
 assert.equal((result.sql.match(/INSERT INTO learning_exam_bank_active/g)||[]).length,9);
 assert.equal((result.sql.match(/UPDATE learning_attempts SET bank_version/g)||[]).length,9);
 assert.ok(result.sql.includes("json_each(learning_attempts.question_order)"));
 assert.match(result.sql,/-- PRIVATE EXAM ANSWER DATA/);
 assert.ok(result.sql.includes("correct_indexes_json"));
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
