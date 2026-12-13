import type { HomeSearchMatch } from "@t3tools/contracts";

/** A hit longer than this is cut to it and marked truncated. */
export const HOME_SEARCH_TEXT_MAX = 4_000;
export const HOME_SEARCH_DEFAULT_LIMIT = 5;
/** Best-matching messages read from the database per search, before exact ranking. */
export const HOME_SEARCH_CANDIDATES = 200;

export type HomeSearchDoc = Omit<HomeSearchMatch, "truncated" | "position">;

const words = (text: string): ReadonlyArray<string> => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];

function stem(word: string): string {
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("es")) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s")) return word.slice(0, -1);
  return word;
}

/** The query's distinct word stems, lowercase. A message matches a stem when one of its words starts with it. */
export function homeSearchStems(query: string): ReadonlyArray<string> {
  return [...new Set(words(query).map(stem))];
}

/** Ranks by how many query stems a message and its thread's title hold, ties newest first unless `oldest`. */
export function rankHomeSearch<Doc extends HomeSearchDoc>(
  docs: ReadonlyArray<Doc>,
  query: string,
  limit: number,
  oldest = false,
): ReadonlyArray<Doc & Pick<HomeSearchMatch, "truncated">> {
  const stems = homeSearchStems(query);
  return docs
    .map((doc) => {
      const found = words(`${doc.title} ${doc.text}`);
      return { doc, score: stems.filter((stem) => found.some((w) => w.startsWith(stem))).length };
    })
    .filter(({ score }) => score > 0)
    .toSorted(
      (left, right) =>
        right.score - left.score || (oldest ? 1 : -1) * left.doc.at.localeCompare(right.doc.at),
    )
    .slice(0, limit)
    .map(({ doc }) =>
      doc.text.length > HOME_SEARCH_TEXT_MAX
        ? { ...doc, text: doc.text.slice(0, HOME_SEARCH_TEXT_MAX), truncated: true as const }
        : doc,
    );
}
