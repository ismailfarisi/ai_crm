import type { Material } from './entities/material.entity';

/**
 * Turns "a person confirmed this price with a supplier" into the date it was
 * confirmed. A price that changes without anybody saying so is an estimate
 * again, however it is changed: by hand, by import or by another tool.
 */
export function withPriceStatus<
  T extends { costPerUom?: number; costConfirmed?: boolean },
>(
  patch: T,
  current?: Pick<Material, 'costPerUom' | 'costConfirmedAt'>,
): Omit<T, 'costConfirmed'> & { costConfirmedAt?: Date | null } {
  const { costConfirmed, ...rest } = patch;
  const moved =
    patch.costPerUom !== undefined &&
    Number(patch.costPerUom) !== Number(current?.costPerUom ?? NaN);
  if (costConfirmed) {
    // Saving the form again does not make an old confirmation look new.
    const kept = moved ? null : current?.costConfirmedAt;
    return { ...rest, costConfirmedAt: kept ?? new Date() };
  }
  if (costConfirmed === false || moved) {
    return { ...rest, costConfirmedAt: null };
  }
  return rest;
}
