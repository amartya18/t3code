import { describe, expect, it } from "vite-plus/test";

import { forkAuthoredTranslations, portTranslations } from "./sync-catalogs.ts";

const same = (value: unknown) => value;

describe("portTranslations", () => {
  it("moves a fork translation onto the key its English re-hashed to", () => {
    const authored = forkAuthoredTranslations(
      { en: { old: "Keep one Home" }, locale: { old: "Ein Home behalten" } },
      {},
      same,
    );
    const next = { en: { fresh: "Keep one Home" }, locale: { fresh: "Keep one Home" } };

    expect(portTranslations(authored, next)).toEqual({ ported: 1, ambiguous: [] });
    expect(next.locale).toEqual({ fresh: "Ein Home behalten" });
  });

  it("leaves upstream's translations and already translated keys alone", () => {
    const authored = forkAuthoredTranslations(
      { en: { a: "Save", b: "Close" }, locale: { a: "Speichern", b: "Schließen" } },
      { a: "Speichern" },
      same,
    );
    const next = { en: { x: "Save", y: "Close" }, locale: { x: "Save", y: "Zumachen" } };

    expect(portTranslations(authored, next)).toEqual({ ported: 0, ambiguous: [] });
    expect(next.locale).toEqual({ x: "Save", y: "Zumachen" });
  });

  it("keeps a surviving key's own translation and reports English it cannot place", () => {
    const authored = forkAuthoredTranslations(
      { en: { verb: "Open", state: "Open" }, locale: { verb: "Öffnen", state: "Offen" } },
      {},
      same,
    );
    const next = {
      en: { verb: "Open", other: "Open" },
      locale: { verb: "Open", other: "Open" },
    };

    expect(portTranslations(authored, next)).toEqual({ ported: 2, ambiguous: [] });
    expect(next.locale).toEqual({ verb: "Öffnen", other: "Offen" });

    const rehashed = { en: { n: "Open" }, locale: { n: "Open" } };
    expect(portTranslations(authored, rehashed)).toEqual({ ported: 0, ambiguous: ['"Open"'] });
  });
});
