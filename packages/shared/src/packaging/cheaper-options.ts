import type { ExprValue } from '../costing/expression';
import type { TemplateParameter } from '../costing/types';

/**
 * Cheaper ways to build the same item: a list of single changes (print the
 * logo instead of foiling it, drop the deboss, use board instead of foam),
 * each priced against the build as quoted, plus all of them together, so a
 * reply can offer a lower price without a second round of emails.
 */
export interface CheaperSwap {
  id: string;
  /** How the option reads in a reply, e.g. "Printed logo instead of gold foil". */
  label: string;
  /** The parameter it changes, and the value it is changed from and to. */
  parameter: string;
  from: ExprValue;
  to: ExprValue;
  /** True when it moves away from one of the shop's core materials. */
  leavesCoreMaterial?: boolean;
  /** True when it takes out a plastic part. */
  removesPlastic?: boolean;
}

/** Every swap any packaging template might take. A swap applies when the template has the parameter, offers the new value and the build uses the old one. */
export const CHEAPER_SWAPS: CheaperSwap[] = [
  { id: 'no-foil', label: 'Printed logo instead of gold foil', parameter: 'foil', from: true, to: false },
  { id: 'no-deboss', label: 'No debossing', parameter: 'deboss', from: true, to: false },
  { id: 'no-collar', label: 'No raised collar', parameter: 'collar', from: true, to: false },
  {
    id: 'no-eva',
    label: 'No EVA foam insert',
    parameter: 'insert',
    from: 'flocked EVA',
    to: 'none',
    removesPlastic: true,
  },
  { id: 'foam-to-board', label: 'Board fitments instead of foam', parameter: 'insert', from: 'foam', to: 'board', removesPlastic: true },
  { id: 'plain-inside', label: 'Plain inside instead of printed', parameter: 'inside_print', from: 'solid colour', to: 'none' },
  { id: 'one-colour', label: 'One-colour print instead of full colour', parameter: 'print', from: '4 colour', to: '1 colour' },
  { id: 'no-ribbon', label: 'No ribbon', parameter: 'ribbon', from: true, to: false },
  { id: 'no-sleeve', label: 'No kraft sleeve', parameter: 'kraft_sleeve', from: true, to: false },
  { id: 'no-wax-seal', label: 'No wax seal', parameter: 'wax_seal', from: true, to: false },
  { id: 'paper-lining', label: 'Paper lining instead of velvet', parameter: 'lining', from: 'velvet', to: 'paper' },
  { id: 'magnet-closure', label: 'Magnetic closure instead of a push lock', parameter: 'closure', from: 'push lock', to: 'magnetic' },
  {
    id: 'pu-to-paper',
    label: 'Specialty paper instead of PU leather',
    parameter: 'covering',
    from: 'PU leather',
    to: 'specialty paper',
    leavesCoreMaterial: true,
  },
  { id: 'one-side', label: 'Printed on one side', parameter: 'sides', from: 'both sides', to: 'one side' },
];

export interface CheaperOption {
  id: string;
  label: string;
  /** The parameters to price it with. */
  changes: Record<string, ExprValue>;
  unitPrice: number;
  saving: number;
  savingPct: number;
  leavesCoreMaterial: boolean;
  removesPlastic: boolean;
}

export interface CheaperOptionsResult {
  baseUnitPrice: number;
  /** Single changes, biggest saving first. */
  options: CheaperOption[];
  /** Every change at once, when more than one applies. */
  combined: CheaperOption | null;
}

/** Prices a build: returns the unit price, or null if it cannot be priced. */
export type PriceBuild = (parameters: Record<string, ExprValue>) => number | null | Promise<number | null>;

const sameValue = (a: ExprValue | undefined, b: ExprValue) => a === b || String(a) === String(b);

/** Swaps that fit this template and this build. */
export function applicableSwaps(
  parameters: Record<string, ExprValue>,
  templateParameters: TemplateParameter[],
  swaps: CheaperSwap[] = CHEAPER_SWAPS,
): CheaperSwap[] {
  const byKey = new Map(templateParameters.map((p) => [p.key, p]));
  return swaps.filter((swap) => {
    const parameter = byKey.get(swap.parameter);
    if (!parameter) return false;
    const current = parameters[swap.parameter] ?? parameter.defaultValue;
    if (!sameValue(current, swap.from)) return false;
    if (parameter.type === 'ENUM') return (parameter.options ?? []).includes(String(swap.to));
    return true;
  });
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Prices each swap that applies and keeps the ones that save at least
 * `minSaving` a piece (AED 0.25 by default, the rounding step).
 */
export async function findCheaperOptions(
  parameters: Record<string, ExprValue>,
  templateParameters: TemplateParameter[],
  price: PriceBuild,
  opts: { minSaving?: number; swaps?: CheaperSwap[] } = {},
): Promise<CheaperOptionsResult | null> {
  const baseUnitPrice = await price(parameters);
  if (baseUnitPrice === null || !(baseUnitPrice > 0)) return null;
  const minSaving = opts.minSaving ?? 0.25;

  const toOption = async (id: string, label: string, swaps: CheaperSwap[]): Promise<CheaperOption | null> => {
    const changes = Object.fromEntries(swaps.map((s) => [s.parameter, s.to]));
    const unitPrice = await price({ ...parameters, ...changes });
    if (unitPrice === null) return null;
    const saving = round2(baseUnitPrice - unitPrice);
    if (saving < minSaving) return null;
    return {
      id,
      label,
      changes,
      unitPrice,
      saving,
      savingPct: round2((saving / baseUnitPrice) * 100),
      leavesCoreMaterial: swaps.some((s) => s.leavesCoreMaterial),
      removesPlastic: swaps.some((s) => s.removesPlastic),
    };
  };

  const options: CheaperOption[] = [];
  for (const swap of applicableSwaps(parameters, templateParameters, opts.swaps)) {
    const option = await toOption(swap.id, swap.label, [swap]);
    if (option) options.push(option);
  }
  options.sort((a, b) => b.saving - a.saving);

  // Two swaps on one parameter (e.g. two insert changes) cannot both apply.
  const seen = new Set<string>();
  const stackable = applicableSwaps(parameters, templateParameters, opts.swaps).filter(
    (swap) => options.some((o) => o.id === swap.id) && !seen.has(swap.parameter) && seen.add(swap.parameter),
  );
  const combined =
    stackable.length > 1
      ? await toOption('all', `All of these: ${stackable.map((s) => s.label.charAt(0).toLowerCase() + s.label.slice(1)).join('; ')}`, stackable)
      : null;

  return { baseUnitPrice, options, combined };
}
