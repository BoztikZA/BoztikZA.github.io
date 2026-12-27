import test from "node:test";
import assert from "node:assert/strict";
import { buildImportSql, resolvePrivateSourcePath, verifyPrivateSourceCheckout } from "./prepare-learning-check-import.mjs";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

function fixture() {
  const courses = [];
  const entries = [];
  for (let i = 0; i < 9; i++) {
    const slug = "course-" + (i + 1);
    const course = { course_slug: slug, destination_path: `free-courses/${slug}/knowledge-checks.json`, total: 1, single: 1, multi: 0, truefalse: 0, lesson_count: 1, lesson_counts: { "m01-l01": 1 } };
    const source = {
      course_slug: slug,
      version: "1.0.0",
      items: [{
        type: "check", id: "m01-l01-c1", lesson_id: "m01-l01", kind: "single",
        prompt: "Choose one.", options: ["A", "B"], correct: [1], explain: "The second option is correct because it best satisfies the stated requirement and avoids the risks described in the question while preserving the intended outcome for the learner."
      }]
    };
    courses.push(course);
    entries.push({ course, source, raw: JSON.stringify(source) });
  }
  return {
    manifest: { source_commit: "a".repeat(40), total_knowledge_checks: 9, courses },
    entries
  };
}

test("generates versioned private key inserts and a guarded final activation statement", () => {
  const { manifest, entries } = fixture();
  const output = buildImportSql(manifest, entries, 1234);
  assert.equal((output.match(/INSERT OR IGNORE INTO learning_knowledge_check_keys/g) || []).length, 9);
  assert.ok(output.includes("correct_indexes_json"));
  assert.ok(output.includes("The second option is correct because it best satisfies the stated requirement"));
  assert.ok(output.includes("COUNT(DISTINCT course_slug)"));
  assert.ok(output.includes("ON CONFLICT(id) DO UPDATE"));
  assert.match(output, /-- Release [a-f0-9]{64};/);
  assert.ok(output.indexOf("INSERT INTO learning_knowledge_check_release") > output.indexOf("INSERT OR IGNORE INTO learning_knowledge_check_keys"));
  assert.ok(output.includes("1234"));
});

test("rejects a source with a missing or incorrect lesson mapping", () => {
  const { manifest, entries } = fixture();
  entries[0].source.items[0].lesson_id = "m02-l01";
  assert.throws(() => buildImportSql(manifest, entries), /Invalid check identity or lesson mapping/);
});

test("rejects answer indexes outside the option list", () => {
  const { manifest, entries } = fixture();
  entries[0].source.items[0].correct = [2];
  assert.throws(() => buildImportSql(manifest, entries), /Invalid answer indexes/);
});

test("rejects incomplete per-course or per-lesson source counts", () => {
  const { manifest, entries } = fixture();
  manifest.courses[0].lesson_counts = { "m01-l02": 1 };
  assert.throws(() => buildImportSql(manifest, entries), /Per-lesson counts do not match/);
});

test("rejects a partial release before generating any SQL", () => {
  const { manifest, entries } = fixture();
  entries.pop();
  assert.throws(() => buildImportSql(manifest, entries), /Every manifest course must have a matching source file/);
});

test("answer-key releases cannot be edited or deleted in place", () => {
  const { manifest, entries } = fixture();
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readFileSync(new URL("../migrations/0054_learning_knowledge_check_keys.sql", import.meta.url), "utf8"));
    db.exec(buildImportSql(manifest, entries, 1234));
    const release = db.prepare("SELECT active_release_id FROM learning_knowledge_check_release WHERE id = 1").get().active_release_id;
    assert.throws(() => db.prepare("UPDATE learning_knowledge_check_keys SET explanation = 'changed' WHERE release_id = ?").run(release), /immutable/);
    assert.throws(() => db.prepare("DELETE FROM learning_knowledge_check_keys WHERE release_id = ?").run(release), /immutable/);
  } finally {
    db.close();
  }
});

test("a partial key insert never activates the release pointer", () => {
  const { manifest, entries } = fixture();
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readFileSync(new URL("../migrations/0054_learning_knowledge_check_keys.sql", import.meta.url), "utf8"));
    const sql = buildImportSql(manifest, entries, 1234);
    const statements = sql.split("\n").filter((line) => line.startsWith("INSERT OR IGNORE INTO learning_knowledge_check_keys") || line.startsWith("INSERT INTO learning_knowledge_check_release"));
    db.exec(statements.filter((line) => !line.startsWith("INSERT OR IGNORE INTO") || !line.includes("'course-9'")).join("\n"));
    const active = db.prepare("SELECT active_release_id FROM learning_knowledge_check_release WHERE id = 1").get();
    assert.equal(active, undefined);
  } finally {
    db.close();
  }
});

test("generated SQL applies to SQLite and activates only the complete release", () => {
  const { manifest, entries } = fixture();
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readFileSync(new URL("../migrations/0054_learning_knowledge_check_keys.sql", import.meta.url), "utf8"));
    db.exec(buildImportSql(manifest, entries, 1234));
    const active = db.prepare("SELECT active_release_id, activated_at FROM learning_knowledge_check_release WHERE id = 1").get();
    assert.match(active.active_release_id, /^[a-f0-9]{64}$/);
    assert.equal(active.activated_at, 1234);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM learning_knowledge_check_keys WHERE release_id = ?").get(active.active_release_id).n, 9);
  } finally {
    db.close();
  }
});
test("rejects manifest paths that escape the private source root", () => {
  assert.throws(() => resolvePrivateSourcePath("/secure/private", { course_slug: "course-1", destination_path: "../../outside.json" }), /Unexpected private source path/);
});

test("private importer requires the exact reviewed private repository commit and a clean trusted origin", async () => {
  const root = mkdtempSync(join(tmpdir(), "boztik-private-source-"));
  try {
    mkdirSync(join(root, "free-courses"), { recursive: true });
    writeFileSync(join(root, "free-courses", "source-manifest.json"), "{}");
    const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
    execFileSync("git", ["init", "--initial-branch=main", root], { stdio: "pipe" });
    git("config", "user.name", "Boztik test");
    git("config", "user.email", "test@example.invalid");
    git("remote", "add", "origin", "https://github.com/BoztikZA/boztik-assessment-source.git");
    git("add", ".");
    git("commit", "-m", "fixture");
    const expected = git("rev-parse", "HEAD");
    const verified = await verifyPrivateSourceCheckout(root, expected);
    assert.equal(verified.head, expected);
    assert.equal(verified.root, root);
    await assert.rejects(() => verifyPrivateSourceCheckout(root, "a".repeat(40)), /does not match the reviewed commit/);
    writeFileSync(join(root, "untracked.txt"), "unexpected");
    await assert.rejects(() => verifyPrivateSourceCheckout(root, expected), /must be clean/);
    rmSync(join(root, "untracked.txt"));
    git("remote", "set-url", "origin", "https://github.com/example/not-the-private-source.git");
    await assert.rejects(() => verifyPrivateSourceCheckout(root, expected), /origin must be BoztikZA/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("rejects explanations that do not meet the learner-feedback quality threshold", () => {
  const { manifest, entries } = fixture();
  entries[0].source.items[0].explain = "The second option is correct.";
  assert.throws(() => buildImportSql(manifest, entries), /at least 20 words/);
});
