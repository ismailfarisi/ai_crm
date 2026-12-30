import { describe, expect, it } from 'vitest';
import { keepStoredQuickCosts, stripLineCosts, type QuoteLineItem } from '../quotes/types';
import { calculatePriceBreaks, costTemplate, estimateWorkingDays } from './engine';
import type { LineOperations } from './operations';
import { costQuickLine, hasQuickCostInputs, type QuickCostInput } from './quick';
import { findStarterTemplate } from './templates/starters';

const { template, catalog, example } = findStarterTemplate('handmade-rigid-box')!;
const cost = (operations: LineOperations | null, quantity = 500) =>
  costTemplate(template, catalog, example.parameters, quantity, { operations });
const uv = { name: 'UV printing', amount: 1.5, per: 'piece' as const };

describe('operations on a template line', () => {
  it('costs a line without them exactly as before', () => {
    const { operationsCost, ...plain } = costTemplate(template, catalog, example.parameters, 500);
    const { operationsCost: same, ...empty } = cost({});
    expect(empty).toEqual(plain);
    expect(same).toEqual(operationsCost);
    expect(operationsCost).toMatchObject({ budget: null, addedTotal: 0 });
    expect(operationsCost!.calculated).toBeCloseTo(plain.machineCost + plain.laborCost, 1);
  });

  it('puts a budget in place of the machine and labour, and changes nothing else in the direct cost', () => {
    const own = cost(null);
    const typed = cost({ budget: { amount: 8, per: 'piece' } });
    expect(typed.machineCost + typed.laborCost).toBeCloseTo(4000, 2);
    expect(typed.materialCost).toBe(own.materialCost);
    expect(typed.amortizedToolingCost).toBe(own.amortizedToolingCost);
    expect(typed.directCost).toBeCloseTo(own.materialCost + own.amortizedToolingCost + 4000, 2);
    expect(typed.overheadPct).toBe(own.overheadPct);
    // The template's own figure stays there to compare with.
    expect(typed.operationsCost!.calculated).toBe(own.operationsCost!.calculated);
    // Steps and time are the job's, whatever it is budgeted at.
    expect(typed.operations).toEqual(own.operations);
    expect(typed.totalMinutes).toBe(own.totalMinutes);
  });

  it('follows the quantity per piece and stays put for the whole job', () => {
    const at = (budget: LineOperations['budget'], quantity: number) => cost({ budget }, quantity).operationsCost!.budget;
    expect([at({ amount: 8, per: 'piece' }, 500), at({ amount: 8, per: 'piece' }, 100)]).toEqual([4000, 800]);
    expect([at({ amount: 900, per: 'job' }, 500), at({ amount: 900, per: 'job' }, 100)]).toEqual([900, 900]);
    const rows = calculatePriceBreaks(template, catalog, example.parameters, [100, 500], { operations: { budget: { amount: 900, per: 'job' } } });
    expect(rows.map((row) => row.operationsCost!.total)).toEqual([900, 900]);
  });

  it('adds an operation once, on top of the template or of the budget', () => {
    const own = cost(null);
    const added = cost({ added: [uv] });
    expect(added.laborCost - own.laborCost).toBeCloseTo(750, 2);
    expect(added.machineCost).toBe(own.machineCost);
    const both = cost({ budget: { amount: 8, per: 'piece' }, added: [uv, { name: 'Courier', amount: 60, per: 'job' }] });
    expect(both.operationsCost).toMatchObject({ budget: 4000, addedTotal: 810, total: 4810 });
    expect(both.machineCost + both.laborCost).toBeCloseTo(4810, 2);
  });

  it('puts it on the routing before the packing, without inventing time for it', () => {
    const { operations, totalMinutes, ...rest } = cost({ added: [uv, { ...uv, name: 'Emboss', workCenterId: 'emboss' }] });
    const own = cost(null);
    expect(operations.map((op) => op.label).slice(-3)).toEqual(['UV printing', 'Emboss', own.operations.at(-1)!.label]);
    expect(operations.at(-3)).toMatchObject({ workCenterId: null, workCenterName: 'UV printing', chargedMinutes: 0, added: true });
    expect(totalMinutes).toBe(own.totalMinutes);
    expect(estimateWorkingDays({ ...rest, operations, totalMinutes }, catalog)).toBe(estimateWorkingDays(own, catalog));
  });
});

describe('operations on a quick costing', () => {
  const quick = (patch: Partial<QuickCostInput>): QuickCostInput => ({ materials: [], hours: [], boughtIn: [], overheadPct: 0, costedForQuantity: 100, ...patch });
  const shop = {
    materials: {},
    workCenters: { bench: { id: 'bench', name: 'Bench', setupMinutes: 0, machineCostPerHour: 10, laborCostPerHour: 30 } },
  };
  const hours = [{ workCenterId: 'bench', hours: 0.5, per: 'piece' as const }];

  it('replaces the hours with a budget and adds operations to either', () => {
    expect(costQuickLine(quick({ hours }), shop, 100)).toMatchObject({ totalCost: 2000, machineCost: 500, laborCost: 1500 });
    expect(costQuickLine(quick({ hours, operations: { added: [uv] } }), shop, 100).totalCost).toBe(2150);
    const budgeted = costQuickLine(quick({ hours, operations: { budget: { amount: 12, per: 'piece' }, added: [uv] } }), shop, 100);
    expect(budgeted).toMatchObject({ totalCost: 1350, machineCost: 300, laborCost: 1050 });
    expect(budgeted.operationsCost.calculated).toBe(2000);
  });

  it('is a costing with nothing but an operation on it', () => {
    const input = quick({ operations: { added: [uv] } });
    expect(hasQuickCostInputs(input)).toBe(true);
    expect(costQuickLine(input, shop, 200).totalCost).toBe(300);
    expect(hasQuickCostInputs(quick({ operations: {} }))).toBe(false);
  });
});

it('hides typed operations with the cost, and keeps them when someone without it saves', () => {
  const line: QuoteLineItem = { id: 'a', type: 'product', description: 'Box', operations: { added: [uv] } };
  const [sent] = stripLineCosts([line]);
  expect(sent).not.toHaveProperty('operations');
  expect(keepStoredQuickCosts([{ ...sent, operations: { budget: { amount: 1, per: 'job' } } }], [line])[0].operations).toEqual({ added: [uv] });
});
