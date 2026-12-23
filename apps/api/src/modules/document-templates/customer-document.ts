import type { EntityManager } from 'typeorm';
import { playbookQuoteTermsText } from '@saas/shared';
import { CostingPolicy } from '../catalog/entities/costing-policy.entity';

export { documentLineCode } from '@saas/shared';

/**
 * The terms a quote prints when it has none of its own: the quoting
 * playbook's reply terms, once the shop has set them. Never fails a document
 * over it.
 */
export async function playbookTermsForQuote(
  manager: Pick<EntityManager, 'getRepository'> | null | undefined,
  tenantId: string,
): Promise<string | null> {
  if (typeof manager?.getRepository !== 'function') return null;
  try {
    const policy = await manager
      .getRepository(CostingPolicy)
      .findOne({ where: { tenantId } });
    return playbookQuoteTermsText(policy?.quotingPlaybook ?? null);
  } catch {
    return null;
  }
}
