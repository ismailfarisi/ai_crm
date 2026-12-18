import { BOUGHT_IN_CURRENCY, type HouseRuleFlag } from '@saas/shared';
import type { RfqDraft, RfqLineResult } from './rfq-costing.service';

const amount = (currency: string, value: number) =>
  `${currency} ${value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const section = (title: string, lines: string[]) =>
  lines.length ? `${title}\n${lines.map((l) => `- ${l}`).join('\n')}` : '';

/** How many cheaper builds to list per line; the rest are in the API result. */
const OPTIONS_PER_LINE = 3;

/** The questions that must go back to the customer before a price is sent. */
export function draftQuestions(lines: RfqLineResult[]): string[] {
  return [
    ...new Set(
      lines.flatMap((line) => [
        ...line.questions,
        ...line.extras.flatMap((extra) =>
          extra.question ? [extra.question] : [],
        ),
      ]),
    ),
  ];
}

/**
 * Notes for whoever checks an AI draft before it goes out. They can name
 * other customers and internal costs, so they never go on the customer's
 * document: the quote keeps them in `reviewNotes`.
 */
export function draftReviewNotes(draft: RfqDraft): string | null {
  const review = reviewPoints(draft.lines, draft.ruleFlags);
  const notes = [
    section('House rules to check:', review.rules),
    section('Price check against past quotes:', review.prices),
    section('Bought-in parts not in the line price:', review.parts),
    section('Cheaper builds to offer:', review.cheaper),
  ]
    .filter(Boolean)
    .join('\n\n');
  return notes || null;
}

export interface ReviewPoints {
  rules: string[];
  prices: string[];
  parts: string[];
  cheaper: string[];
}

/** What to check on costed lines, one sentence per point. */
export function reviewPoints(
  lines: RfqLineResult[],
  jobFlags: HouseRuleFlag[] = [],
): ReviewPoints {
  const draft = { lines, ruleFlags: jobFlags };
  const name = (line: RfqLineResult) => line.spec.description;

  const rules = [
    ...draft.ruleFlags.map((flag) => flag.message),
    ...draft.lines.flatMap((line) =>
      line.ruleFlags.map((flag) => `${name(line)}: ${flag.message}`),
    ),
  ];

  const prices = [
    ...new Set(
      draft.lines.flatMap((line) =>
        line.warnings.map((warning) => `${name(line)}: ${warning}`),
      ),
    ),
  ];

  const parts = draft.lines.flatMap((line) =>
    line.extras.flatMap((extra) => {
      if (!extra.part) return [];
      const p = extra.part;
      const estimate = p.estimate ? ', an estimate' : '';
      const plastic = p.plastic ? ', plastic' : '';
      return [
        `${name(line)}: ${p.name} for "${extra.asked}" costs about ${amount(BOUGHT_IN_CURRENCY, p.unitCostWithSetup)} each at ${p.quantity.toLocaleString('en-US')} (${amount(BOUGHT_IN_CURRENCY, p.totalCost)} in all${estimate}${plastic}). ${
          line.currency && line.currency !== BOUGHT_IN_CURRENCY
            ? `Convert it to ${line.currency} and add it to the price.`
            : 'Add it to the price.'
        }`,
      ];
    }),
  );

  const cheaper = draft.lines.flatMap((line) => {
    const result = line.cheaperOptions;
    if (!result || !line.currency) return [];
    const currency = line.currency;
    const listed = result.options.slice(0, OPTIONS_PER_LINE);
    if (result.combined) listed.push(result.combined);
    return listed.map((option) => {
      const notes = [
        option.leavesCoreMaterial ? 'drops the core material' : '',
        option.removesPlastic ? 'removes a plastic part' : '',
      ].filter(Boolean);
      return `${name(line)}: ${option.label}, ${amount(currency, option.unitPrice)} each instead of ${amount(currency, result.baseUnitPrice)} (${Math.round(option.savingPct)}% less${notes.length ? `; ${notes.join(', ')}` : ''})`;
    });
  });

  return { rules, prices, parts, cheaper };
}
