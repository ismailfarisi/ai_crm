/**
 * A search term taken literally inside LIKE / ILIKE.
 *
 * `%` and `_` are wildcards and `\` is Postgres's default LIKE escape, so a
 * supplier called "100% Paper" or a PO searched as "PO_2026" must have them
 * escaped or the search matches far more than was typed.
 */
export const escapeLike = (value: string): string =>
  value.replace(/[\\%_]/g, (c) => `\\${c}`);

/** `%term%`, with the term escaped: "contains", literally. */
export const likeContains = (value: string): string =>
  `%${escapeLike(value)}%`;
