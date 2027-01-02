#!/usr/bin/env node
/**
 * Offline-only rehearsal of the actual production D1 transition 0053 -> 0056.
 * The input SQL export is read-only. All replay and checks run in in-memory SQLite.
 * This script never contacts Cloudflare or writes to D1.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import {
  REQUIRED_COLUMNS,
  REQUIRED_INDEXES,
  REQUIRED_MIGRATIONS,
  REQUIRED_TABLES,
} from "./premium-production-preflight.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
const MIGRATIONS_DIR = resolve(HERE, "../migrations");
const BASELINE = "0053_learning_premium_storage_provider.sql";
const MAX_BACKUP_BYTES = 512 * 1024 * 1024;
const PENDING_MIGRATIONS = REQUIRED_MIGRATIONS.slice(-3);
const INDEPENDENT_MIGRATIONS = Object.freeze([
  "0057_spotlight_membership.sql",
  "0058_spotlight_backend_completion.sql",
]);

function fail(message) { throw new Error(message); }
function sha256(bytes) { return createHash("sha256").update(bytes).digest("hex"); }
function quoteIdentifier(value) { return '"' + String(value).replace(/"/g, '""') + '"'; }

function checkIntegrity(db, label) {
  const integrity = db.prepare("PRAGMA integrity_check").all();
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") fail(label + ": SQLite integrity_check failed");
  const foreignKeys = db.prepare("PRAGMA foreign_key_check").all();
  if (foreignKeys.length) fail(label + ": " + foreignKeys.length + " foreign-key violation(s)");
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map((row) => row.name);
}

function tableCounts(db, names) {
  const counts = {};
  for (const name of names) {
    counts[name] = db.prepare("SELECT COUNT(*) AS count FROM " + quoteIdentifier(name)).get().count;
  }
  return counts;
}

function normalizeSqlValue(value) {
  if (value instanceof Uint8Array) return { blobBase64: Buffer.from(value).toString("base64") };
  return value;
}

function snapshotRows(db, names, originalSchema = null) {
  const snapshots = {};
  for (const name of names) {
    const currentColumns = db.prepare("PRAGMA table_info(" + quoteIdentifier(name) + ")").all().map((column) => column.name);
    const columns = originalSchema?.[name]?.columns ?? currentColumns;
    if (!columns.length || columns.some((column) => !currentColumns.includes(column))) {
      fail("baseline table or one of its original columns disappeared: " + name);
    }
    const select = columns.map(quoteIdentifier).join(", ");
    const records = db.prepare("SELECT " + select + " FROM " + quoteIdentifier(name)).all()
      .map((record) => Object.fromEntries(columns.map((column) => [column, normalizeSqlValue(record[column])])));
    const serializedRows = records.map((record) => JSON.stringify(record)).sort();
    snapshots[name] = { columns, rows: records.length, sha256: sha256(JSON.stringify(serializedRows)) };
  }
  return snapshots;
}

function assertRowsPreserved(before, after) {
  const changed = [];
  for (const [name, snapshot] of Object.entries(before)) {
    const current = after[name];
    if (!current || snapshot.rows !== current.rows || snapshot.sha256 !== current.sha256 ||
        JSON.stringify(snapshot.columns) !== JSON.stringify(current.columns)) {
      changed.push(name);
    }
  }
  if (changed.length) fail("incremental migrations changed pre-existing row data: " + changed.join(", "));
}

function snapshotSchemaObjects(db) {
  return db.prepare(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table','index','view','trigger') AND name NOT LIKE 'sqlite_%' ORDER BY type, name"
  ).all().map((row) => ({ type: row.type, name: row.name, tbl_name: row.tbl_name, sql: row.sql }));
}

function snapshotNamedObjects(db, type) {
  return db.prepare(
    "SELECT name, tbl_name, sql FROM sqlite_master WHERE type=? AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all(type).map((row) => ({ ...row }));
}

function assertObjectsPreserved(before, after, type) {
  const afterByName = new Map(after.map((item) => [item.name, item]));
  const changed = before.filter((item) => {
    const current = afterByName.get(item.name);
    return !current || current.tbl_name !== item.tbl_name || current.sql !== item.sql;
  }).map((item) => item.name);
  if (changed.length) fail("incremental migrations changed existing " + type + ": " + changed.join(", "));
}

function readPendingMigrations(migrationsDir) {
  const allNames = readdirSync(migrationsDir).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();
  if (!allNames.includes(BASELINE)) fail("repository is missing the expected 0053 production baseline migration");
  const expectedBefore = allNames.filter((name) => name <= BASELINE);
  const postBaselineNames = allNames.filter((name) => name > BASELINE);

  // Premium recovery covers 0054–0056 only. Spotlight 0057 is independent.
  const pendingNames = postBaselineNames.filter((name) => PENDING_MIGRATIONS.includes(name));
  const independentNames = postBaselineNames.filter((name) => INDEPENDENT_MIGRATIONS.includes(name));
  const unexpectedNames = postBaselineNames.filter((name) =>
    !PENDING_MIGRATIONS.includes(name) && !INDEPENDENT_MIGRATIONS.includes(name)
  );

  if (JSON.stringify(pendingNames) !== JSON.stringify(PENDING_MIGRATIONS)) {
    fail("Premium pending migration sequence must be exactly 0054–0056; found " + pendingNames.join(", "));
  }
  if (JSON.stringify(independentNames) !== JSON.stringify(INDEPENDENT_MIGRATIONS)) {
    fail("independent migration sequence is unexpected; found " + independentNames.join(", "));
  }
  if (unexpectedNames.length) {
    fail("unexpected migration(s) after Premium baseline 0053: " + unexpectedNames.join(", "));
  }
  return { expectedBefore, pending: pendingNames.map((name) => {
    const bytes = readFileSync(join(migrationsDir, name));
    return { name, bytes: bytes.length, sha256: sha256(bytes), sql: bytes.toString("utf8") };
  }) };
}

function verifyRequiredSchema(db) {
  const tables = new Set(tableNames(db));
  const missingTables = REQUIRED_TABLES.filter((name) => !tables.has(name));
  if (missingTables.length) fail("required Premium tables missing after 0054–0056: " + missingTables.join(", "));

  const missingColumns = [];
  for (const [table, required] of Object.entries(REQUIRED_COLUMNS)) {
    if (!tables.has(table)) {
      missingColumns.push(table + " (table missing)");
      continue;
    }
    const columns = new Set(db.prepare("PRAGMA table_info(" + quoteIdentifier(table) + ")").all().map((column) => column.name));
    for (const column of required) if (!columns.has(column)) missingColumns.push(table + "." + column);
  }
  if (missingColumns.length) fail("required Premium columns missing after 0054–0056: " + missingColumns.join(", "));

  const indexes = db.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'").all();
  const indexesByName = new Map(indexes.map((row) => [row.name, row]));
  const invalidIndexes = [];
  for (const required of REQUIRED_INDEXES) {
    const actual = indexesByName.get(required.name);
    if (!actual || actual.tbl_name !== required.table || typeof actual.sql !== "string" || !required.pattern.test(actual.sql)) {
      invalidIndexes.push(required.name);
    }
  }
  if (invalidIndexes.length) fail("required integrity indexes missing or altered after 0054–0056: " + invalidIndexes.join(", "));
  return { tables: tables.size, columns: Object.values(REQUIRED_COLUMNS).reduce((sum, columns) => sum + columns.length, 0), indexes: REQUIRED_INDEXES.length };
}

export function rehearsePremiumMigrationsFrom0053(backupPath, migrationsDir = MIGRATIONS_DIR) {
  const absolute = resolve(backupPath);
  const stat = statSync(absolute);
  if (!stat.isFile() || stat.size === 0) fail("backup path is not a non-empty regular file");
  const relativePath = relative(REPO_ROOT, absolute);
  const backupIsInsideRepository = !isAbsolute(relativePath) && relativePath !== ".." && !relativePath.startsWith(".." + sep);
  if (backupIsInsideRepository) fail("backup must be stored outside the Git repository");
  if (Date.now() - stat.mtimeMs > 24 * 60 * 60 * 1000) fail("backup must be less than 24 hours old");
  if (stat.size > MAX_BACKUP_BYTES) fail("backup exceeds 512 MiB; use an approved isolated D1 restore rehearsal instead");
  const backupBytes = readFileSync(absolute);
  const migrationSet = readPendingMigrations(migrationsDir);
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(backupBytes.toString("utf8"));
    db.exec("PRAGMA foreign_keys = ON");
    checkIntegrity(db, "0053 source backup");

    const ledgerExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='d1_migrations'").get();
    if (!ledgerExists) fail("backup does not contain the d1_migrations ledger");
    const applied = db.prepare("SELECT name FROM d1_migrations ORDER BY id ASC").all().map((row) => row.name);
    const expectedBefore = new Set(migrationSet.expectedBefore);
    if (applied.length !== migrationSet.expectedBefore.length ||
        new Set(applied).size !== applied.length ||
        applied.some((name) => !expectedBefore.has(name))) {
      fail("backup migration ledger does not exactly match repository production baseline 0053");
    }

    const baselineTables = tableNames(db);
    const beforeCounts = tableCounts(db, baselineTables);
    if (!Number.isSafeInteger(Number(beforeCounts.d1_migrations))) fail("backup migration ledger row count is unavailable");
    const baselineRows = snapshotRows(db, baselineTables);
    const baselineSchema = Object.fromEntries(Object.entries(baselineRows).map(([name, value]) => [name, { columns: value.columns }]));
    const baselineViews = snapshotNamedObjects(db, "view");
    const baselineTriggers = snapshotNamedObjects(db, "trigger");
    const baselineIndexes = snapshotNamedObjects(db, "index");

    for (const migration of migrationSet.pending) {
      try { db.exec(migration.sql); }
      catch (error) { fail("migration " + migration.name + " failed against the fresh 0053 backup: " + error.message); }
    }
    checkIntegrity(db, "0053 to 0056 incremental migration rehearsal");

    const afterTables = tableNames(db);
    if (JSON.stringify(afterTables) !== JSON.stringify(baselineTables)) {
      fail("migrations 0054–0056 unexpectedly changed the table set");
    }
    const afterCounts = tableCounts(db, afterTables);
    const afterRows = snapshotRows(db, afterTables, baselineSchema);
    assertRowsPreserved(baselineRows, afterRows);
    assertObjectsPreserved(baselineViews, snapshotNamedObjects(db, "view"), "views");
    assertObjectsPreserved(baselineTriggers, snapshotNamedObjects(db, "trigger"), "triggers");
    assertObjectsPreserved(baselineIndexes, snapshotNamedObjects(db, "index"), "indexes");
    const schema = verifyRequiredSchema(db);
    const schemaObjects = snapshotSchemaObjects(db);

    // Wrangler records each successfully applied migration in d1_migrations.
    // The in-memory SQL replay deliberately does not mutate that ledger.
    const expectedTableCounts = { ...afterCounts };
    expectedTableCounts.d1_migrations += migrationSet.pending.length;

    return {
      mode: "offline-incremental-backup-rehearsal-0053-to-0056",
      productionAccess: false,
      backup: { bytes: stat.size, sha256: sha256(backupBytes), latestMigration: BASELINE },
      migrationsRehearsed: migrationSet.pending.map(({ name, bytes, sha256: hash }) => ({ name, bytes, sha256: hash })),
      expectedMigrationLedger: [...applied, ...migrationSet.pending.map((item) => item.name)],
      baselineTableCounts: beforeCounts,
      tableCounts: expectedTableCounts,
      schema,
      schemaObjects,
      baselineTableRowsPreserved: true,
      baselineViewsPreserved: true,
      baselineTriggersPreserved: true,
      baselineIndexesPreserved: true,
      integrity: "ok",
      foreignKeyViolations: 0,
      originalBackupModified: false,
    };
  } finally {
    db.close();
  }
}

function main(argv) {
  if (argv.length !== 1 || argv[0].startsWith("--")) {
    console.error("Usage: node scripts/premium-d1-backup-rehearsal-0053.mjs <fresh-0053-backup.sql>");
    return 2;
  }
  try {
    console.log(JSON.stringify(rehearsePremiumMigrationsFrom0053(argv[0]), null, 2));
    return 0;
  } catch (error) {
    console.error("PREMIUM D1 0053→0056 BACKUP REHEARSAL FAILED: " + error.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
