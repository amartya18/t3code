import { describe, expect, it } from "vite-plus/test";

import { rewriteSource } from "./gt3-string-calls.ts";

const trees: Record<string, unknown> = {
  Save: "Save",
  "Hi {name}": ["Hi ", ["name"]],
  "On in {count} places": ["On in ", ["count"], " places"],
  "{count, plural, one {# file} other {# files}}": [
    ["count", "plural", { one: [["count"], " file"], other: [["count"], " files"] }],
  ],
  "Pick {choice, select, a {A} other {B}}": ["Pick ", ["choice", "select", { a: "A", other: "B" }]],
};
const rewrite = (text: string) => rewriteSource("x.tsx", text, (icu) => trees[icu] as never);

describe("rewriteSource", () => {
  it("turns string calls into gt 3 tagged templates", () => {
    const result = rewrite(
      'import { msg } from "gt-react";\nconst a = gt("Hi {name}", { $context: "greeting", name: user.name });\nconst b = gt("Save");\nconst c = msg("Hi {name}", { name });\n',
    );

    expect(result.text).toBe(
      'import { msg } from "gt-react";\nconst a = gt({ context: "greeting" })`Hi ${{ name: user.name }}`;\nconst b = gt`Save`;\nconst c = msg`Hi ${{ name }}`;\n',
    );
    expect(result.sites).toEqual(["x.tsx:2", "x.tsx:3", "x.tsx:4"]);
    expect(result.unhandled).toEqual([]);
  });

  it("writes ICU plurals with plural and part and imports them", () => {
    const result = rewrite(
      'import { useGT } from "gt-react";\ngt("{count, plural, one {# file} other {# files}}", { count: n });\n',
    );

    expect(result.text).toBe(
      'import { useGT, plural, part } from "gt-react";\ngt`${plural({ count: n }, { one: part`${{ count: n }} file`, other: part`${{ count: n }} files` })}`;\n',
    );
  });

  it("leaves gt 3 forms alone", () => {
    const text = 'gt`Save`;\ngt({ context: "x" })`Save`;\nmsg("Save");\n';

    expect(rewrite(text)).toEqual({ text, sites: [], unhandled: [] });
  });

  it("rewrites a call nested in another on the next pass", () => {
    const first = rewrite('gt("Hi {name}", { name: gt("Save") });\n');
    expect(first.text).toBe('gt`Hi ${{ name: gt("Save") }}`;\n');
    expect(rewrite(first.text).text).toBe("gt`Hi ${{ name: gt`Save` }}`;\n");
  });

  it("reports calls it cannot rewrite", () => {
    const result = rewrite(
      'import { msg as m } from "gt-react";\nconst t = useGT();\nt("Save");\nm("Save", { x });\ngt(label);\ngt("Pick {choice, select, a {A} other {B}}", { choice });\nresolve(msg("On in {count} places"), { count });\n',
    );

    expect(result.sites).toEqual([]);
    expect(result.unhandled).toEqual([
      "x.tsx:3: t(...) is an alias of gt or msg, rewrite it by hand",
      "x.tsx:4: m(...) is an alias of gt or msg, rewrite it by hand",
      "x.tsx:5: gt(...) message is not a single string literal",
      "x.tsx:6: gt(...) ICU select has no rewrite here",
      "x.tsx:7: msg(...) holds ICU variables, which gt 3 keeps as plain text; write msg`…${{ name: value }}…` where the values are known",
    ]);
  });
});
