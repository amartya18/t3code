// Git merge driver for hash-keyed i18n catalogs: merges key by key, so edits to different keys never conflict.
// A key is a hash of its English source, so when both sides set one key, either value translates the same text; theirs wins.
// git config merge.json-catalog.driver "node scripts/fork/merge-json-catalog.ts %O %A %B"
import { readFileSync, writeFileSync } from "node:fs";

type Catalog = Record<string, unknown>;

const [basePath, oursPath, theirsPath] = process.argv.slice(2);
if (!basePath || !oursPath || !theirsPath) {
  console.error("usage: merge-json-catalog.ts <base> <ours> <theirs>");
  process.exit(2);
}

const read = (path: string): Catalog | undefined => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8") || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Catalog) : undefined;
  } catch {
    return undefined;
  }
};

const base = read(basePath);
const ours = read(oursPath);
const theirs = read(theirsPath);
if (!base || !ours || !theirs) process.exit(1);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const merged: Catalog = {};
let overlaps = 0;

for (const key of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
  const [b, o, t] = [base[key], ours[key], theirs[key]];
  const value = same(o, b) ? t : same(t, b) ? o : (overlaps++, t);
  if (value !== undefined) merged[key] = value;
}

writeFileSync(oursPath, `${JSON.stringify(merged, null, 2)}\n`);
if (overlaps > 0) console.error(`json-catalog: ${overlaps} keys set on both sides, kept theirs`);
