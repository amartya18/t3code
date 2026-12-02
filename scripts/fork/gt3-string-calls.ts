#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A one-shot fork sync codemod; synchronous Node APIs keep it small.
// gt 3 extracts only tagged templates, so `gt("…", { $context, …vars })` and `msg("…", { … })`
// drop out of the catalogs. Rewrites them to `gt({ context })`…${{ var }}…``, and lists the
// calls it cannot rewrite: aliases of gt or msg, non-literal messages, ICU it cannot print, and
// `msg("…{var}…")`, whose variables gt 3 keeps as plain text.
// Usage, after `vp i` installed gt 3:
//   node scripts/fork/gt3-string-calls.ts [--check] [<file>...]
// With no files it scans apps/*/src and packages/*/src. `--check` writes nothing and exits 1 on
// any old-style call, so a sync can gate on it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import ts from "typescript-legacy";

type Tree = string | Array<string | TreeNode>;
type TreeNode = [string] | [string, "plural", Record<string, Tree>];
type Edit = { start: number; end: number; text: string };

const TRANSLATORS = new Set(["gt", "msg"]);
const GT_FACTORIES = new Set(["useGT", "getGT"]);

const root = NodePath.resolve(import.meta.dirname, "../..");

const escapeTemplate = (text: string) =>
  text.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");

// `gt({ context })` is gt 3's own form, the tag half of a tagged template.
const isTemplateOptions = (call: ts.CallExpression) =>
  call.arguments.length === 1 && ts.isObjectLiteralExpression(call.arguments[0]!);

const aliasesIn = (source: ts.SourceFile) => {
  const aliases = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isImportSpecifier(node) && node.propertyName !== undefined) {
      const imported = node.propertyName.text;
      if (TRANSLATORS.has(imported) || GT_FACTORIES.has(imported)) aliases.add(node.name.text);
    }
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
      const init = ts.isAwaitExpression(node.initializer)
        ? node.initializer.expression
        : node.initializer;
      const binds =
        ts.isCallExpression(init) &&
        ts.isIdentifier(init.expression) &&
        GT_FACTORIES.has(init.expression.text);
      const copies = ts.isIdentifier(init) && TRANSLATORS.has(init.text);
      if ((binds || copies) && ts.isIdentifier(node.name) && !TRANSLATORS.has(node.name.text)) {
        aliases.add(node.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return aliases;
};

export const rewriteSource = (fileName: string, text: string, icuToTree: (icu: string) => Tree) => {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const aliases = aliasesIn(source);
  const edits: Edit[] = [];
  const sites: string[] = [];
  const unhandled: string[] = [];
  let needsPlural = false;
  const where = (node: ts.Node) =>
    `${fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;

  const rewrite = (call: ts.CallExpression, fn: string): string | undefined => {
    const [message, options, ...rest] = call.arguments;
    if (message === undefined || !ts.isStringLiteralLike(message) || rest.length > 0) {
      return "message is not a single string literal";
    }
    if (options !== undefined && !ts.isObjectLiteralExpression(options)) {
      return "options are not an object literal";
    }
    const values = new Map<string, string>();
    let context: string | undefined;
    for (const property of options?.properties ?? []) {
      if (ts.isShorthandPropertyAssignment(property)) {
        values.set(property.name.text, property.name.text);
        continue;
      }
      if (!ts.isPropertyAssignment(property) || ts.isComputedPropertyName(property.name)) {
        return "options hold a spread, method or computed key";
      }
      const name = property.name.getText(source).replace(/^["']|["']$/g, "");
      const value = property.initializer.getText(source);
      if (name === "$context") context = value;
      else if (name.startsWith("$")) return `option ${name} has no tagged-template form here`;
      else values.set(name, value);
    }
    const variable = (name: string) => {
      const value = values.get(name) ?? name;
      return value === name ? `{ ${name} }` : `{ ${name}: ${value} }`;
    };
    const print = (tree: Tree): string => {
      if (typeof tree === "string") return escapeTemplate(tree);
      return tree
        .map((node) => {
          if (typeof node === "string") return escapeTemplate(node);
          if (node.length === 1) return `\${${variable(node[0])}}`;
          needsPlural = true;
          const branches = Object.entries(node[2]).map(([key, branch]) => {
            const label = /^[a-z]+$/.test(key) ? key : JSON.stringify(key);
            return typeof branch === "string"
              ? `${label}: ${JSON.stringify(branch)}`
              : `${label}: part\`${print(branch)}\``;
          });
          return `\${plural(${variable(node[0])}, { ${branches.join(", ")} })}`;
        })
        .join("");
    };
    let tree: Tree;
    try {
      tree = icuToTree(message.text);
    } catch {
      return "message is not valid ICU";
    }
    if (fn === "msg" && options === undefined) {
      return typeof tree === "string"
        ? undefined
        : "holds ICU variables, which gt 3 keeps as plain text; write msg`…${{ name: value }}…` where the values are known";
    }
    const unsupported = JSON.stringify(tree).match(/"(select|selectordinal|number|date|time)"/);
    if (unsupported) return `ICU ${unsupported[1]} has no rewrite here`;
    const head = context === undefined ? fn : `${fn}({ context: ${context} })`;
    sites.push(where(call));
    edits.push({
      start: call.getStart(source),
      end: call.getEnd(),
      text: `${head}\`${print(tree)}\``,
    });
    return undefined;
  };

  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      !(ts.isTaggedTemplateExpression(node.parent) && node.parent.tag === node)
    ) {
      const fn = node.expression.text;
      if (aliases.has(fn)) {
        unhandled.push(`${where(node)}: ${fn}(...) is an alias of gt or msg, rewrite it by hand`);
      } else if (TRANSLATORS.has(fn) && !isTemplateOptions(node)) {
        const problem = rewrite(node, fn);
        if (problem !== undefined) unhandled.push(`${where(node)}: ${fn}(...) ${problem}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  const outermost = edits.filter(
    (edit) => !edits.some((outer) => outer.start < edit.start && edit.end <= outer.end),
  );
  let out = text;
  for (const edit of outermost.toSorted((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  if (needsPlural) {
    out = out.replace(
      /import \{([^}]*)\} from "(gt-react|gt-react-native|gt-i18n)";/,
      (_all, names: string, pkg: string) => {
        const imported = new Set(
          names
            .split(",")
            .map((name) => name.trim())
            .filter(Boolean),
        );
        imported.add("plural").add("part");
        return `import { ${[...imported].join(", ")} } from "${pkg}";`;
      },
    );
  }
  return { text: out, sites, unhandled };
};

const sourceFiles = () =>
  NodeChildProcess.execFileSync(
    "git",
    ["grep", "-lE", String.raw`\b(gt|msg)\(|from "gt-`, "--", "apps/*/src/*", "packages/*/src/*"],
    { cwd: root, encoding: "utf8" },
  )
    .split("\n")
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => NodePath.join(root, file));

if (import.meta.main) {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const files = args.filter((arg) => arg !== "--check");
  const gtRequire = NodeModule.createRequire(
    `${NodeFS.realpathSync(NodePath.join(root, "apps/web/node_modules/gt"))}/`,
  );
  const { icuToMessage } = gtRequire("@generaltranslation/icu/convert");
  const icuToTree = (icu: string): Tree => icuToMessage(icu).tree;

  const sites: string[] = [];
  const unhandled: string[] = [];
  for (const file of files.length > 0 ? files.map((f) => NodePath.resolve(f)) : sourceFiles()) {
    const name = NodePath.relative(root, file);
    const original = NodeFS.readFileSync(file, "utf8");
    let text = original;
    for (let pass = 0; pass < 5; pass++) {
      const result = rewriteSource(name, text, icuToTree);
      sites.push(...result.sites);
      if (check || result.sites.length === 0) {
        unhandled.push(...result.unhandled);
        break;
      }
      text = result.text;
    }
    if (!check && text !== original) NodeFS.writeFileSync(file, text);
  }
  if (check) for (const site of sites) console.error(`${site}: old-style call, rewrite it`);
  for (const line of unhandled) console.error(line);
  console.log(
    `${check ? "found" : "rewrote"} ${sites.length} old-style gt/msg calls, ${unhandled.length} need a hand rewrite`,
  );
  if (unhandled.length > 0 || (check && sites.length > 0)) process.exit(1);
}
