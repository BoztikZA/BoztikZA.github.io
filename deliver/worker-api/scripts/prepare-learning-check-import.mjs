#!/usr/bin/env node
// Generates a private, versioned D1 import SQL file from a separate clone of
// BoztikZA/boztik-assessment-source. It never executes SQL or contacts Cloudflare.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, mkdir, open, realpath } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC_REPO_ROOT = resolve(HERE, "../..");
const LESSON_RE = /^m\d{2}-l\d{2}$/;
const CHECK_RE = /^m\d{2}-l\d{2}-c[1-9]\d*$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const sql = (value) => "'" + String(value).replace(/'/g, "''") + "'";
const isInside = (parent, candidate) => {
  const rel = relative(parent, candidate);
  return rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !rel.startsWith(sep));
};

export function resolvePrivateSourcePath(sourceRoot, course) {
  if (!course || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(course.course_slug || "")) throw new Error("Invalid course slug in private manifest.");
  const expected = `free-courses/${course.course_slug}/knowledge-checks.json`;
  if (course.destination_path !== expected) throw new Error("Unexpected private source path: " + course.course_slug);
  const root = resolve(sourceRoot);
  const candidate = resolve(root, course.destination_path);
  if (!isInside(root, candidate) || candidate === root) throw new Error("Private source path escapes source root.");
  return candidate;
}

export async function verifyPrivateSourceCheckout(sourceRoot, expectedCommit) {
  if (!/^[a-f0-9]{40}$/.test(expectedCommit || "")) {
    throw new Error("Expected private source commit must be a full Git commit SHA.");
  }
  const root = await realpath(resolve(sourceRoot));
  const git = async (...args) => (await execFileAsync("git", ["-C", root, ...args], { windowsHide: true })).stdout.trim();
  const gitRoot = await git("rev-parse", "--show-toplevel");
  if (await realpath(gitRoot) !== root) throw new Error("Source path must be the private repository root.");
  const head = await git("rev-parse", "HEAD");
  if (head !== expectedCommit) throw new Error("Private source checkout does not match the reviewed commit.");
  const status = await git("status", "--porcelain", "--untracked-files=all");
  if (status) throw new Error("Private source checkout must be clean; uncommitted or untracked files are present.");
  const remote = await git("remote", "get-url", "origin");
  const normalizedRemote = remote
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/\.git$/, "")
    .replace(/\/$/, "")
    .toLowerCase();
  if (normalizedRemote !== "https://github.com/boztikza/boztik-assessment-source") {
    throw new Error("Private source origin must be BoztikZA/boztik-assessment-source.");
  }
  return { root, head };
}

export function buildImportSql(manifest, entries, activatedAt = 0) {
  if (!manifest || !Array.isArray(manifest.courses) || manifest.courses.length !== 9) {
    throw new Error("The private manifest must contain exactly nine free courses.");
  }
  if (!/^[a-f0-9]{40}$/.test(manifest.source_commit || "")) throw new Error("Manifest source_commit must be a full Git commit SHA.");
  if (!Number.isInteger(manifest.total_knowledge_checks) || manifest.total_knowledge_checks < 1) throw new Error("Manifest total is invalid.");
  if (!Array.isArray(entries) || entries.length !== manifest.courses.length) throw new Error("Every manifest course must have a matching source file.");

  const releaseDigest = createHash("sha256");
  releaseDigest.update(JSON.stringify(manifest));
  for (const entry of entries) releaseDigest.update("\n" + entry.course.course_slug + "\n" + entry.raw);
  const releaseId = releaseDigest.digest("hex");
  const statements = [];
  const courseCounts = [];
  const expectedCourses = new Map(manifest.courses.map((course) => [course.course_slug, course]));
  let total = 0;
  const seenCourses = new Set();

  for (const entry of entries) {
    const course = entry.course;
    const source = entry.source;
    if (!course || !source || seenCourses.has(course.course_slug) || !expectedCourses.has(course.course_slug)) throw new Error("Missing, duplicate or unexpected course source.");
    const expectedCourse = expectedCourses.get(course.course_slug);
    if (typeof course.destination_path !== "string" || course.destination_path !== `free-courses/${course.course_slug}/knowledge-checks.json`) throw new Error("Unexpected private source path: " + course.course_slug);
    if (course.total !== expectedCourse.total || course.single !== expectedCourse.single || course.multi !== expectedCourse.multi || course.truefalse !== expectedCourse.truefalse || course.lesson_count !== expectedCourse.lesson_count || JSON.stringify(course.lesson_counts) !== JSON.stringify(expectedCourse.lesson_counts)) throw new Error("Course manifest metadata mismatch: " + course.course_slug);
    seenCourses.add(course.course_slug);
    if (source.course_slug !== course.course_slug) throw new Error("Course slug mismatch: " + course.course_slug);
    if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(source.version || "")) throw new Error("Invalid source version: " + course.course_slug);
    if (!Array.isArray(source.items) || source.items.length !== course.total) throw new Error("Item count mismatch: " + course.course_slug);

    const lessonCounts = {};
    const kindCounts = { single: 0, multi: 0, truefalse: 0 };
    const seenIds = new Set();
    const sourceHash = createHash("sha256").update(entry.raw, "utf8").digest("hex");
    for (const item of source.items) {
      if (!item || item.type !== "check" || typeof item.prompt !== "string" || !item.prompt.trim() || !ID_RE.test(item.id || "") ||
          !LESSON_RE.test(item.lesson_id || "") || !CHECK_RE.test(item.id || "") ||
          !item.id.startsWith(item.lesson_id + "-c")) throw new Error("Invalid check identity or lesson mapping in " + course.course_slug);
      if (seenIds.has(item.id)) throw new Error("Duplicate check ID: " + item.id);
      seenIds.add(item.id);
      if (!["single", "multi", "truefalse"].includes(item.kind)) throw new Error("Unsupported check kind: " + item.id);
      kindCounts[item.kind]++;
      if (!Array.isArray(item.options) || item.options.length < 2 || item.options.length > 20 ||
          item.options.some((option) => typeof option !== "string" || !option.trim())) throw new Error("Invalid options: " + item.id);
      if (!Array.isArray(item.correct) || item.correct.length < 1 ||
          item.correct.some((index) => !Number.isInteger(index) || index < 0 || index >= item.options.length) ||
          new Set(item.correct).size !== item.correct.length) throw new Error("Invalid answer indexes: " + item.id);
      if (item.kind === "single" && item.correct.length !== 1) throw new Error("Single check must have one answer: " + item.id);
      if (item.kind === "multi" && item.correct.length < 2) throw new Error("Multi check must have at least two answers: " + item.id);
      if (item.kind === "truefalse" && (JSON.stringify(item.options) !== JSON.stringify(["True", "False"]) || item.correct.length !== 1)) throw new Error("Invalid true/false shape: " + item.id);
      if (typeof item.explain !== "string" || !item.explain.trim()) throw new Error("Missing explanation: " + item.id);
      if (item.explain.trim().split(/\\s+/).filter(Boolean).length < 20) throw new Error("Explanation must contain at least 20 words: " + item.id);

      lessonCounts[item.lesson_id] = (lessonCounts[item.lesson_id] || 0) + 1;
      statements.push(
        "INSERT OR IGNORE INTO learning_knowledge_check_keys " +
        "(release_id,course_slug,lesson_id,check_id,kind,options_count,correct_indexes_json,explanation,source_sha256) VALUES (" +
        [releaseId, course.course_slug, item.lesson_id, item.id, item.kind].map(sql).join(",") + "," +
        item.options.length + "," + sql(JSON.stringify(item.correct)) + "," + sql(item.explain) + "," + sql(sourceHash) + ");"
      );
    }

    if (kindCounts.single !== (course.single || 0) || kindCounts.multi !== (course.multi || 0) || kindCounts.truefalse !== (course.truefalse || 0)) throw new Error("Per-kind counts do not match the manifest: " + course.course_slug);
    if (Object.keys(lessonCounts).length !== course.lesson_count ||
        JSON.stringify(lessonCounts) !== JSON.stringify(course.lesson_counts)) {
      throw new Error("Per-lesson counts do not match the manifest: " + course.course_slug);
    }
    total += source.items.length;
    courseCounts.push({ slug: course.course_slug, count: course.total });
  }

  if (seenCourses.size !== 9 || total !== manifest.total_knowledge_checks) throw new Error("The nine-course source total does not reconcile.");
  const guards = [
    "(SELECT COUNT(*) FROM learning_knowledge_check_keys WHERE release_id = " + sql(releaseId) + ") = " + total,
    "(SELECT COUNT(DISTINCT course_slug) FROM learning_knowledge_check_keys WHERE release_id = " + sql(releaseId) + ") = 9",
    ...courseCounts.map((course) =>
      "(SELECT COUNT(*) FROM learning_knowledge_check_keys WHERE release_id = " + sql(releaseId) +
      " AND course_slug = " + sql(course.slug) + ") = " + course.count
    ),
  ];
  statements.push(
    "INSERT INTO learning_knowledge_check_release (id,active_release_id,activated_at) " +
    "SELECT 1," + sql(releaseId) + "," + Math.floor(activatedAt) + " WHERE " + guards.join(" AND ") +
    " ON CONFLICT(id) DO UPDATE SET active_release_id=excluded.active_release_id, activated_at=excluded.activated_at;"
  );
  return "-- PRIVATE ANSWER-KEY DATA. Keep this file outside the public repository.\n" +
    "-- Release " + releaseId + "; " + total + " checks across nine courses.\n" +
    statements.join("\n") + "\n";
}

async function main() {
  const args = process.argv.slice(2);
  const sourceIndex = args.indexOf("--source-root");
  const outputIndex = args.indexOf("--output");
  const expectedCommitIndex = args.indexOf("--expected-private-commit");
  if (sourceIndex < 0 || outputIndex < 0 || expectedCommitIndex < 0 ||
      !args[sourceIndex + 1] || !args[outputIndex + 1] || !args[expectedCommitIndex + 1] || args.length !== 6) {
    console.error("Usage: node scripts/prepare-learning-check-import.mjs --source-root <private-repo-root> --expected-private-commit <reviewed-private-commit-sha> --output <new-path-outside-public-repo>");
    process.exitCode = 2;
    return;
  }
  const sourceRoot = resolve(args[sourceIndex + 1]);
  const outputPath = resolve(args[outputIndex + 1]);
  const publicRoot = await realpath(PUBLIC_REPO_ROOT);
  const sourceCheckout = await verifyPrivateSourceCheckout(sourceRoot, args[expectedCommitIndex + 1]);
  if (isInside(publicRoot, sourceCheckout.root)) {
    throw new Error("Private source must stay outside the public repository.");
  }
  await mkdir(dirname(outputPath), { recursive: true });
  const outputDirectory = await realpath(dirname(outputPath));
  if (isInside(publicRoot, outputDirectory)) {
    throw new Error("Generated SQL must stay outside the public repository.");
  }
  const safeOutputPath = resolve(outputDirectory, outputPath.split(/[\\/]/).pop());
  if (isInside(publicRoot, safeOutputPath)) {
    throw new Error("Generated SQL must stay outside the public repository.");
  }

  const manifestPath = await realpath(resolve(sourceCheckout.root, "free-courses/source-manifest.json"));
  if (!isInside(sourceCheckout.root, manifestPath)) throw new Error("Private manifest resolves outside the private repository.");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest.source_repository !== "BoztikZA/BoztikZA.github.io" || manifest.schema_version !== "1.0.0") throw new Error("Unexpected source repository or manifest schema version.");
  const entries = [];
  for (const course of manifest.courses) {
    const sourcePath = await realpath(resolvePrivateSourcePath(sourceCheckout.root, course));
    if (!isInside(sourceCheckout.root, sourcePath)) throw new Error("Private source file resolves outside the private repository.");
    const raw = await readFile(sourcePath, "utf8");
    entries.push({ course, raw, source: JSON.parse(raw) });
  }
  const output = buildImportSql(manifest, entries, Math.floor(Date.now() / 1000));
  const outputHandle = await open(safeOutputPath, "wx", 0o600);
  try {
    await outputHandle.writeFile(output, { encoding: "utf8" });
    await outputHandle.chmod(0o600);
  } finally {
    await outputHandle.close();
  }
  console.log("Prepared private D1 import: " + manifest.total_knowledge_checks + " checks across nine courses.");
  console.log("Verified private source commit: " + sourceCheckout.head);
  console.log("Upstream public source commit: " + manifest.source_commit);
  console.log("SQL artifact SHA-256: " + createHash("sha256").update(output).digest("hex"));
  console.log("Output: " + safeOutputPath);
  console.log("No database was contacted or changed. Review the SQL and obtain separate approval before applying it.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => { console.error("Import preparation failed: " + error.message); process.exitCode = 1; });
}
