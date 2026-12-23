import { ChannelCommandService } from '@/modules/channels/services/channel-command.service';
import { ChannelProviderType } from '@/modules/channels/entities/channel-config.entity';
import { QuoteStatus } from '@/modules/quotes/entities/quote.entity';
import { SkillRegistry } from '@/modules/channels/skills/skill.registry';
import { SkillRouterService } from '@/modules/channels/skills/skill-router.service';
import { PERMISSIONS } from '@saas/shared';
import { FindOperator } from 'typeorm';
import { ChannelLinkCode } from '@/modules/channels/entities/channel-link-code.entity';
import { StaffChannelIdentity } from '@/modules/channels/entities/staff-channel-identity.entity';

import type { AiService } from '@/modules/ai/ai.service';
import type { RfqCostingService } from '@/modules/catalog/rfq-costing.service';
/**
 * The fake repositories below must honour TypeORM's find operators, not just
 * plain equality. `expireStale` filters on `Not(In([...]))` and
 * `LessThan(now)`; a fake that treats those as "matches anything" quietly
 * expires every live conversation and every confirmation test then falls
 * through to the help message.
 */
function matchesValue(actual: unknown, expected: unknown): boolean {
  if (expected instanceof FindOperator) {
    const op = expected.type as string;
    const value = expected.value as unknown;
    if (op === 'not') return !matchesValue(actual, value);
    if (op === 'in') return (value as unknown[]).includes(actual);
    if (op === 'isNull') return actual == null;
    if (op === 'lessThan')
      return new Date(actual as Date) < new Date(value as Date);
    if (op === 'moreThan')
      return new Date(actual as Date) > new Date(value as Date);
    throw new Error(`fake repository does not implement operator "${op}"`);
  }
  return actual === expected;
}

const matchesWhere = (row: any, where: Record<string, unknown>): boolean =>
  Object.entries(where).every(([k, v]) => matchesValue(row[k], v));

export const orgId = '11111111-1111-1111-1111-111111111111';
export const userId = '22222222-2222-2222-2222-222222222222';
export const senderIdentifier = '998877';
export const provider = ChannelProviderType.TELEGRAM;

export const ALL_PERMS = [
  PERMISSIONS.QUOTE_APPROVE,
  PERMISSIONS.INVOICE_MANAGE,
  PERMISSIONS.PURCHASE_ORDER_CREATE,
];

interface Options {
  identities?: any[];
  linkCodes?: any[];
  conversations?: any[];
  quotes?: any[];
  suppliers?: any[];
  materials?: any[];
  prices?: any[];
  permissions?: string[];
  /** Queued AI responses, consumed in order: route, extract, route, extract... */
  aiResponses?: any[];
  aiError?: Error;
  aiOverride?: Pick<AiService, 'generateStructured'>;
  rfqCosting?: Partial<RfqCostingService>;
  createQuote?: jest.Mock;
  sendToCustomer?: jest.Mock;
  approvalReplies?: { handle: jest.Mock };
  createPurchaseOrder?: jest.Mock;
  sendSignal?: jest.Mock;
  /** Stands in for Nest's ModuleRef, for services looked up on use. */
  moduleRef?: { get: jest.Mock };
}

export function makeService(o: Options = {}) {
  const identities = o.identities ?? [];
  const linkCodes = o.linkCodes ?? [];
  const conversations: any[] = o.conversations ?? [];
  const quotes = o.quotes ?? [];
  const suppliers = o.suppliers ?? [];
  const materials = o.materials ?? [];
  const prices = o.prices ?? [];

  const identityRepository = {
    findOne: jest.fn(
      async ({ where }: any) =>
        identities.find(
          (i) =>
            i.organizationId === where.organizationId &&
            i.provider === where.provider &&
            i.identifier === where.identifier,
        ) || null,
    ),
    find: jest.fn(async () => identities),
    create: jest.fn((dto: any) => ({ id: 'identity-1', ...dto })),
    save: jest.fn(async (i: any) => {
      identities.push(i);
      return i;
    }),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
  };

  const linkCodeRepository = {
    findOne: jest.fn(
      async ({ where }: any) =>
        linkCodes.find(
          (c) =>
            c.organizationId === where.organizationId &&
            c.code === where.code &&
            c.consumedAt == null,
        ) || null,
    ),
    create: jest.fn((dto: any) => ({ id: 'code-1', ...dto })),
    save: jest.fn(async (c: any) => {
      const idx = linkCodes.findIndex((x) => x.id === c.id);
      if (idx >= 0) linkCodes[idx] = c;
      else linkCodes.push(c);
      return c;
    }),
    // Transactional path: a conditional UPDATE on the code and an
    // ON CONFLICT DO NOTHING insert of the identity, as Postgres would run them.
    manager: {
      transaction: jest.fn(async (cb: (em: any) => Promise<unknown>) => {
        const em = {
          getRepository: (entity: unknown) => {
            if (entity !== ChannelLinkCode) {
              throw new Error('unexpected repository in link transaction');
            }
            return {
              update: jest.fn(async (criteria: any, patch: any) => {
                let affected = 0;
                for (const c of linkCodes) {
                  if (matchesWhere(c, criteria)) {
                    Object.assign(c, patch);
                    affected++;
                  }
                }
                return { affected };
              }),
            };
          },
          createQueryBuilder: () => {
            const state: any = {};
            const qb: any = {
              insert: () => qb,
              into: (entity: unknown) => {
                state.entity = entity;
                return qb;
              },
              values: (v: any) => {
                state.values = v;
                return qb;
              },
              orIgnore: () => {
                state.orIgnore = true;
                return qb;
              },
              execute: async () => {
                if (state.entity !== StaffChannelIdentity || !state.orIgnore) {
                  throw new Error(
                    'expected ON CONFLICT DO NOTHING identity insert',
                  );
                }
                const v = state.values;
                const dup = identities.some(
                  (i) =>
                    i.organizationId === v.organizationId &&
                    i.provider === v.provider &&
                    i.identifier === v.identifier,
                );
                if (!dup) identities.push({ id: 'identity-1', ...v });
                return { identifiers: [], raw: [] };
              },
            };
            return qb;
          },
        };
        return cb(em);
      }),
    },
  };

  let seq = 0;
  const conversationRepository = {
    find: jest.fn(async ({ where }: any) => {
      const clauses = Array.isArray(where) ? where : [where];
      const hits = conversations.filter((c) =>
        clauses.some((w) => matchesWhere(c, w)),
      );
      return hits.sort((a, b) => b.createdAt - a.createdAt);
    }),
    create: jest.fn((dto: any) => ({
      id: `conv-${++seq}`,
      createdAt: Date.now(),
      ...dto,
    })),
    save: jest.fn(async (c: any) => {
      const idx = conversations.findIndex((x) => x.id === c.id);
      if (idx >= 0) conversations[idx] = { ...conversations[idx], ...c };
      else conversations.push(c);
      return c;
    }),
    update: jest.fn(async (criteria: any, patch: any) => {
      const match = (c: any) =>
        typeof criteria === 'string'
          ? c.id === criteria
          : matchesWhere(c, criteria);
      let affected = 0;
      for (const c of conversations) {
        if (match(c)) {
          Object.assign(c, patch);
          affected++;
        }
      }
      return { affected };
    }),
    createQueryBuilder: jest.fn(() => {
      const state: any = {};
      const builder: any = {
        update: () => builder,
        set: (patch: any) => {
          state.patch = patch;
          return builder;
        },
        where: (_sql: string, params: any) => {
          state.params = params;
          return builder;
        },
        execute: async () => {
          const row = conversations.find(
            (c) => c.id === state.params.id && c.status === state.params.status,
          );
          if (!row) return { affected: 0 };
          Object.assign(row, state.patch);
          return { affected: 1 };
        },
      };
      return builder;
    }),
  };

  const rbacService = {
    resolveAccess: jest.fn(async () => ({
      permissions: o.permissions ?? ALL_PERMS,
    })),
  };

  const quotesService = {
    createQuote:
      o.createQuote ??
      jest.fn(async (_tenantId, input) => ({
        id: 'quote-new',
        quoteNumber: 'QT-EVAL-0001',
        customerName: input.customerName,
        currency: input.currency,
        totalAmount: input.items.reduce(
          (sum: number, item: { subtotal: number }) => sum + item.subtotal,
          0,
        ),
        status: QuoteStatus.DRAFT,
      })),
    findAllQuotes: jest.fn(async () => quotes),
    findQuoteById: jest.fn(async (_t: string, id: string) =>
      quotes.find((q) => q.id === id),
    ),
    sendSignal:
      o.sendSignal ??
      jest.fn(async (_t: string, id: string) => ({
        ...quotes.find((q) => q.id === id),
        status: QuoteStatus.APPROVED,
      })),
  };

  const invoicesService = {
    findByQuoteId: jest.fn(async () => ({
      id: 'inv-1',
      invoiceNumber: 'INV-2026-0001',
      amount: 1000,
      currency: 'USD',
    })),
    sendToCustomer: o.sendToCustomer ?? jest.fn(async () => undefined),
  };

  const purchasingService = {
    findSuppliersByName: jest.fn(async (_t: string, q: string) =>
      suppliers.filter((s) =>
        s.companyName.toLowerCase().includes(q.toLowerCase()),
      ),
    ),
    findSupplierById: jest.fn(async (_t: string, id: string) =>
      suppliers.find((s) => s.id === id),
    ),
    findMaterialsByQuery: jest.fn(async (_t: string, q: string) =>
      materials.filter(
        (m) =>
          m.name.toLowerCase().includes(q.toLowerCase()) ||
          (m.sku ?? '').toLowerCase().includes(q.toLowerCase()),
      ),
    ),
    findMaterialById: jest.fn(async (_t: string, id: string) =>
      materials.find((m) => m.id === id),
    ),
    findSupplierPrice: jest.fn(
      async (_t: string, supplierId: string, materialId: string) =>
        prices.find(
          (p) => p.supplierId === supplierId && p.materialId === materialId,
        ) ?? null,
    ),
    createPurchaseOrder:
      o.createPurchaseOrder ??
      jest.fn(async () => ({
        id: 'po-1',
        poNumber: 'PO-2026-0042',
        totalAmount: 210,
        currency: 'GBP',
      })),
  };

  const queue = [...(o.aiResponses ?? [])];
  const aiService = {
    generateStructured: jest.fn(
      async (...args: Parameters<AiService['generateStructured']>) => {
        if (o.aiOverride) return o.aiOverride.generateStructured(...args);
        if (o.aiError) throw o.aiError;
        const next = queue.shift();
        return { data: next, model: 'claude-test' };
      },
    ),
  };

  const registry = new SkillRegistry(
    quotesService as any,
    invoicesService as any,
    purchasingService as any,
    {} as any,
    null as never,
    null as never,
    null as never,
    null as never,
    null as never,
    null as never,
    null as never,
    null as never,
    null as never,
    null as never,
    null as never,
    o.rfqCosting as RfqCostingService | undefined,
  );
  const router = new SkillRouterService(aiService as any);

  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new ChannelCommandService(
    identityRepository as any,
    linkCodeRepository as any,
    conversationRepository as any,
    rbacService as any,
    registry,
    router,
    audit as any,
    o.approvalReplies as any,
    o.moduleRef as any,
  );

  return {
    service,
    audit,
    identities,
    linkCodes,
    conversations,
    quotesService,
    invoicesService,
    purchasingService,
    aiService,
    conversationRepository,
    rbacService,
  };
}

export const linkedIdentity = {
  id: 'identity-1',
  organizationId: orgId,
  provider,
  identifier: senderIdentifier,
  userId,
};

export const send = (svc: ChannelCommandService, body: string) =>
  svc.handleInboundMessage(orgId, provider, senderIdentifier, body);
