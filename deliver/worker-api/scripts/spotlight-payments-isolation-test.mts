import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const spotlight = new URL("../src/spotlight-membership/", import.meta.url);
const learning = new URL("../src/learning/", import.meta.url);
const filesUnder = (directory: URL): string[] => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
  const path = new URL(entry.name + (entry.isDirectory() ? "/" : ""), directory);
  if (entry.isDirectory()) return filesUnder(path);
  return /\.(?:ts|mts|js|mjs|cjs)$/.test(entry.name) ? [fileURLToPath(path)] : [];
});
const spotlightFiles = filesUnder(spotlight);
const learningFiles = filesUnder(learning);
const directSpotlightFiles = [
  fileURLToPath(new URL("../src/routes/spotlight.ts", import.meta.url)),
];
const read = (file: string) => readFileSync(file, "utf8");
const importRecords = (source: string) => {
  const records: { specifier: string; statement: string }[] = [];
  const patterns = [
    /\b(?:import|export)\s+[\s\S]*?\sfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) records.push({ specifier: match[1]!, statement: match[0] });
  }
  return records;
};
const intoLearning = (specifier: string) => /(?:^|\/)learning(?:\/|$)/.test(specifier.replace(/\\/g, "/"));
const adapterPath = fileURLToPath(new URL("../src/spotlight-membership/paypal-transport.ts", import.meta.url));
let passed = 0;
const test = (name: string, fn: () => void) => { fn(); passed++; console.log("  ok  " + name); };

test("only the approved Spotlight PayPal adapter imports from Learning", () => {
  for (const file of [...spotlightFiles, ...directSpotlightFiles]) {
    const imports = importRecords(read(file)).filter(record => intoLearning(record.specifier));
    if (file !== adapterPath) assert.deepEqual(imports, [], `${file} must not import Learning`);
    else {
      assert.equal(imports.length, 1, "adapter must have exactly one Learning import");
      assert.equal(imports[0]!.specifier, "../learning/paypal");
      const declaration = imports[0]!.statement;
      const named = declaration.match(/\{\s*([^}]+)\s*\}/)?.[1];
      assert.ok(named, "adapter import must be a named import");
      const importedNames = named!.split(",").map(item => item.trim().split(/\s+as\s+/)[0]).sort();
      assert.deepEqual(importedNames, ["accessToken", "paypalFetch", "verifySignature"]);
      assert.doesNotMatch(declaration, /\bimport\s+type\b|^\s*export\b/);
    }
  }
});

test("no Spotlight module uses dynamic imports, require, or re-exports into Learning", () => {
  for (const file of spotlightFiles) {
    for (const record of importRecords(read(file))) {
      if (!intoLearning(record.specifier)) continue;
      assert.equal(file, adapterPath, `${file} has an unapproved Learning edge`);
      assert.match(record.statement, /^import\s+\{/);
    }
  }
});

test("Spotlight SQL and Learning SQL never cross reference the other subsystem's tables", () => {
  for (const file of spotlightFiles) {
    assert.doesNotMatch(read(file), /\blearning_[a-z0-9_]+\b/i, `${file} references a Learning table`);
  }
  for (const file of learningFiles) {
    assert.doesNotMatch(read(file), /\bspotlight_[a-z0-9_]+\b/i, `${file} references a Spotlight table`);
  }
});

test("the adapter's only Learning specifier resolves to the PayPal transport module", () => {
  const source = read(adapterPath);
  assert.equal((source.match(/["'][^"']*learning\/[^"']*["']/g) ?? []).length, 1);
  assert.match(source, /from\s+["']\.\.\/learning\/paypal["']/);
});

console.log(passed + " Spotlight isolation tests passed");
