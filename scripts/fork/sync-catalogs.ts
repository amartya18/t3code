#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A one-shot fork sync step; synchronous Node APIs keep it small.
// Usage, mid-merge after the source conflicts are resolved and `vp i` ran:
//   node scripts/fork/sync-catalogs.ts <pre-merge-fork-ref> [<upstream-ref>, default MERGE_HEAD]
// Takes upstream's side of every conflicted GT catalog, regenerates the catalogs from the merged
// source, then copies the fork's translations back, because a key is a hash of its English and a
// GT upgrade re-hashes every key. Exits non-zero, before porting, when `gt generate` skipped source.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

const APPS = ["apps/web", "apps/mobile", "apps/desktop"];

type Catalog = Record<string, unknown>;
type Converter = (value: unknown) => unknown;

const root = NodePath.resolve(import.meta.dirname, "../..");
const git = (...args: string[]) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "pipe"],
  });
const showAt = (ref: string, path: string): string | undefined => {
  try {
    return git("show", `${ref}:${path}`);
  } catch {
    return undefined;
  }
};
const readJson = (path: string) => JSON.parse(NodeFS.readFileSync(path, "utf8"));
const writeCatalog = (path: string, catalog: Catalog) =>
  NodeFS.writeFileSync(path, `${JSON.stringify(catalog, null, 2)}\n`);

// gt 3 stores a message as a tree (`["Hi ", ["name"]]`) where gt 2 stored ICU text, and drops the
// `k` gt 2 put on JSX variables. Translations from a gt 2 ref are converted once, by GT's own parser.
const converterFor = (appDir: string, ref: string, app: string): Converter => {
  const manifest = JSON.parse(showAt(ref, `${app}/package.json`) ?? "{}");
  const version: string = manifest.devDependencies?.gt ?? manifest.dependencies?.gt ?? "3";
  if (Number.parseInt(version.replace(/^\D*/, ""), 10) >= 3) return (value) => value;
  const gtRequire = NodeModule.createRequire(
    `${NodeFS.realpathSync(NodePath.join(appDir, "node_modules/gt"))}/`,
  );
  const { icuToMessage } = gtRequire("@generaltranslation/icu/convert");
  const dropJsxKeys = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(dropJsxKeys);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([field]) => field !== "k")
        .map(([field, child]) => [field, dropJsxKeys(child)]),
    );
  };
  return (value) => (typeof value === "string" ? icuToMessage(value).tree : dropJsxKeys(value));
};

export const forkAuthoredTranslations = (
  fork: { en: Catalog; locale: Catalog },
  baseLocale: Catalog,
  convert: Converter,
) =>
  Object.entries(fork.en).flatMap(([key, english]) => {
    const translation = fork.locale[key];
    const text = JSON.stringify(translation);
    if (translation === undefined || text === JSON.stringify(english)) return [];
    if (text === JSON.stringify(baseLocale[key])) return [];
    return [{ key, english: JSON.stringify(convert(english)), translation: convert(translation) }];
  });

export const portTranslations = (
  authored: ReturnType<typeof forkAuthoredTranslations>,
  next: { en: Catalog; locale: Catalog },
) => {
  const byKey = new Map(authored.map(({ key, translation }) => [key, translation]));
  const byEnglish = new Map<string, Set<string>>();
  for (const { key, english, translation } of authored) {
    if (Object.hasOwn(next.en, key)) continue;
    const choices = byEnglish.get(english) ?? new Set();
    choices.add(JSON.stringify(translation));
    byEnglish.set(english, choices);
  }
  let ported = 0;
  const ambiguous: string[] = [];
  for (const [key, english] of Object.entries(next.en)) {
    const text = JSON.stringify(english);
    if (JSON.stringify(next.locale[key]) !== text) continue;
    const choices = byKey.has(key)
      ? new Set([JSON.stringify(byKey.get(key))])
      : byEnglish.get(text);
    if (choices === undefined) continue;
    if (choices.size > 1) {
      ambiguous.push(text);
      continue;
    }
    next.locale[key] = JSON.parse([...choices][0]!);
    ported += 1;
  }
  return { ported, ambiguous };
};

// gt 3 warns and moves on when it cannot extract a message, which silently drops that string.
const DROPPED_SOURCE = /Skipped a|Could not (follow|extract)|could not be parsed/;

const appConfig = (app: string) => {
  const appDir = NodePath.join(root, app);
  const config = readJson(NodePath.join(appDir, "gt.config.json"));
  const output: string = config.files.gt.output;
  return {
    appDir,
    defaultLocale: config.defaultLocale as string,
    locales: config.locales as string[],
    catalogPath: (locale: string) => output.replace("[locale]", locale),
    catalogDir: NodePath.join(app, NodePath.dirname(output)),
  };
};

const generate = (app: string) => {
  const { appDir, catalogDir } = appConfig(app);
  const conflicted = git("diff", "--name-only", "--diff-filter=U", "--", catalogDir)
    .split("\n")
    .filter(Boolean);
  if (conflicted.length > 0) git("checkout", "--theirs", "--", ...conflicted);

  const run = NodeChildProcess.spawnSync(
    process.execPath,
    // Ten 10k-key web catalogs outgrow V8's default heap under a memory-capped cgroup.
    ["--max-old-space-size=4096", "node_modules/gt/bin/main.js", "generate", "--quiet"],
    { cwd: appDir, encoding: "utf8", maxBuffer: 1 << 28 },
  );
  const output = `${run.stdout}${run.stderr}`;
  process.stdout.write(output);
  if (run.status !== 0) throw new Error(`${app}: gt generate exited ${run.status}`);
  return output.split("\n").filter((line) => DROPPED_SOURCE.test(line));
};

const port = (app: string, forkRef: string, baseRef: string, upstreamRef: string) => {
  const { appDir, defaultLocale, locales, catalogPath, catalogDir } = appConfig(app);
  const convert = converterFor(appDir, forkRef, app);
  const forkEn = JSON.parse(showAt(forkRef, `${app}/${catalogPath(defaultLocale)}`) ?? "{}");
  const upstreamEn = JSON.parse(
    showAt(upstreamRef, `${app}/${catalogPath(defaultLocale)}`) ?? "{}",
  );
  const nextEn: Catalog = readJson(NodePath.join(appDir, catalogPath(defaultLocale)));
  const forkKeys = Object.keys(nextEn).filter((key) => !Object.hasOwn(upstreamEn, key));
  const stillEnglish = new Map<string, string[]>();
  for (const locale of locales) {
    const path = NodePath.join(appDir, catalogPath(locale));
    const nextLocale: Catalog = readJson(path);
    const forkLocale = showAt(forkRef, `${app}/${catalogPath(locale)}`);
    let summary = "new upstream locale, nothing to port";
    if (forkLocale !== undefined) {
      const baseLocale = JSON.parse(showAt(baseRef, `${app}/${catalogPath(locale)}`) ?? "{}");
      const authored = forkAuthoredTranslations(
        { en: forkEn, locale: JSON.parse(forkLocale) },
        baseLocale,
        convert,
      );
      const report = portTranslations(authored, { en: nextEn, locale: nextLocale });
      writeCatalog(path, nextLocale);
      summary = `ported ${report.ported}`;
      for (const english of report.ambiguous) {
        console.log(`  ${locale}: the fork translates ${english} more than one way`);
      }
    }
    const english = forkKeys.filter(
      (key) => JSON.stringify(nextLocale[key]) === JSON.stringify(nextEn[key]),
    );
    for (const key of english) {
      const text = JSON.stringify(nextEn[key]);
      stillEnglish.set(text, [...(stillEnglish.get(text) ?? []), locale]);
    }
    console.log(`${app} ${locale}: ${summary}, ${english.length} fork strings still English`);
  }
  for (const [text, inLocales] of stillEnglish) {
    console.log(`  still English in ${inLocales.join(", ")}: ${text}`);
  }
  NodeChildProcess.execFileSync("vp", ["fmt", catalogDir], { cwd: root, stdio: "inherit" });
  git("add", "--", catalogDir);
};

if (import.meta.main) {
  const [forkRef, upstreamRef = "MERGE_HEAD"] = process.argv.slice(2);
  if (forkRef === undefined) {
    console.error(
      "usage: node scripts/fork/sync-catalogs.ts <pre-merge-fork-ref> [<upstream-ref>]",
    );
    process.exit(2);
  }
  const baseRef = git("merge-base", forkRef, upstreamRef).trim();
  const dropped = APPS.flatMap(generate);
  if (dropped.length > 0) {
    console.error(
      `gt generate skipped ${dropped.length} source messages, so their strings would drop out of the catalogs:`,
    );
    for (const line of dropped) console.error(`  ${line.trim()}`);
    console.error("Rewrite them (node scripts/fork/gt3-string-calls.ts), then rerun this step.");
    process.exit(1);
  }
  for (const app of APPS) port(app, forkRef, baseRef, upstreamRef);
}
