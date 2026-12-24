import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { Quote, QuoteCreatedBy, QuoteStatus } from './entities/quote.entity';
import { Invoice } from './entities/invoice.entity';
import { QuotesService } from './quotes.service';
import { InvoicesService } from './invoices.service';
import { TemporalService } from '../temporal/temporal.service';
import { AutomationEventBridgeService } from '../automations/services/automation-event-bridge.service';
import { CostingService } from '../catalog/costing.service';
import { RbacService } from '../rbac/rbac.service';
import {
  calculateQuoteTotals,
  CreateQuotePayload,
  DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
  PERMISSIONS,
  QUOTE_REPLY_TERMS,
  QuoteLineItem,
  UpdateQuotePayload,
} from '@saas/shared';
import { Organization } from '../organizations/entities/organization.entity';
import { DocumentTemplatesService } from '../document-templates/document-templates.service';
import { DocumentPdfRendererService } from '../document-templates/document-pdf-renderer.service';

describe('QuotesService', () => {
  let service: QuotesService;
  let quoteRepo: jest.Mocked<Partial<Repository<Quote>>>;
  let invoiceRepo: jest.Mocked<Partial<Repository<Invoice>>>;
  let orgRepo: jest.Mocked<Partial<Repository<Organization>>>;
  let documentTemplatesService: jest.Mocked<Partial<DocumentTemplatesService>>;
  let pdfRenderer: jest.Mocked<Partial<DocumentPdfRendererService>>;
  let temporalService: jest.Mocked<Partial<TemporalService>>;
  let invoicesService: jest.Mocked<Partial<InvoicesService>>;
  let automationEventBridgeService: jest.Mocked<
    Partial<AutomationEventBridgeService>
  >;
  let costingService: jest.Mocked<Partial<CostingService>>;
  let rbacService: jest.Mocked<Partial<RbacService>>;
  let eventBus: any;
  let mockWorkflowHandle: any;
  let sequenceValue: number;
  let timeline: string[];

  const tenantId = '11111111-1111-1111-1111-111111111111';
  const quoteId = '22222222-2222-2222-2222-222222222222';

  beforeEach(() => {
    mockWorkflowHandle = {
      workflowId: `quote-${quoteId}`,
      signal: jest.fn().mockImplementation(async () => {
        timeline.push('signal');
      }),
    };

    sequenceValue = 0;
    quoteRepo = {
      count: jest.fn().mockResolvedValue(0),
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((dto) => ({
        id: quoteId,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
        ...dto,
      })),
      save: jest.fn().mockImplementation(async (quote) => ({
        id: quoteId,
        ...quote,
      })),
      manager: {
        // Mimics the real allocate (INSERT ... RETURNING, increments) vs.
        // peek (SELECT, non-mutating) split in tenant-sequence.util.ts.
        query: jest.fn().mockImplementation(async (sql: string) => {
          if (sql.trim().toUpperCase().startsWith('INSERT')) {
            sequenceValue += 1;
            return [{ current_value: sequenceValue }];
          }
          return sequenceValue > 0 ? [{ current_value: sequenceValue }] : [];
        }),
      } as any,
    };
    // Targeted writes and the row lock. The locked read goes through
    // `findOne` lazily, so a test that replaces `findOne` controls it too.
    timeline = [];
    quoteRepo.update = jest.fn().mockImplementation(async () => {
      timeline.push('update');
      return { affected: 1 };
    });
    quoteRepo.createQueryBuilder = jest.fn(() => {
      const qb: any = {
        setLock: jest.fn((mode: string) => {
          timeline.push(`lock:${mode}`);
          return qb;
        }),
        where: jest.fn(() => qb),
        andWhere: jest.fn(() => qb),
        getOne: jest.fn(() => quoteRepo.findOne!({})),
      };
      return qb;
    }) as any;
    const txManager = quoteRepo.manager as any;
    txManager.getRepository = jest.fn(() => quoteRepo);
    txManager.transaction = jest.fn(async (cb: (m: unknown) => unknown) => {
      timeline.push('begin');
      try {
        const result = await cb(txManager);
        timeline.push('commit');
        return result;
      } catch (err) {
        timeline.push('rollback');
        throw err;
      }
    });

    invoiceRepo = {
      find: jest.fn().mockResolvedValue([]),
    };

    temporalService = {
      getClient: jest.fn().mockResolvedValue({
        workflow: {
          start: jest.fn().mockResolvedValue(mockWorkflowHandle),
          getHandle: jest.fn().mockReturnValue(mockWorkflowHandle),
        },
      } as any),
    };

    invoicesService = {
      createFromQuote: jest.fn().mockImplementation(async () => {
        timeline.push('provision');
        return {
          invoice: {
            id: 'invoice-1',
            invoiceNumber: 'INV-2026-0001',
          } as Invoice,
          invoicesRaised: [],
          isNew: false,
        };
      }),
    };

    automationEventBridgeService = {
      handleCrmEvent: jest.fn().mockResolvedValue([]),
    };

    // Default: lines pass through unchanged and nothing breaches policy, so
    // the existing expectations still describe the same behaviour.
    costingService = {
      getPolicy: jest
        .fn()
        .mockResolvedValue({ defaultBillingPreset: 'full' } as any),
      recostLines: jest.fn().mockImplementation(async (_tenantId, items) => ({
        items,
        totals: calculateQuoteTotals(items),
        violations: [],
        staleLineIds: [],
        movedLineIds: [],
        templatePrices: {},
      })),
    };
    rbacService = {
      resolveAccess: jest.fn().mockResolvedValue({
        permissions: [PERMISSIONS.QUOTE_APPROVE],
        roles: ['manager'],
        level: 20,
        isOwner: false,
      }),
    };

    orgRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: tenantId,
        name: 'Acme Packaging Ltd',
        taxId: 'US-999888',
        email: 'billing@acme.example.com',
        phone: '+1 555-0100',
        addressLine1: '123 Test Street',
        city: 'New York',
        country: 'US',
      }),
    };
    documentTemplatesService = {
      resolveForDocumentType: jest.fn().mockResolvedValue({
        id: 'tmpl-quote-1',
        name: 'Standard Quote Template',
        config: DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
      } as any),
    };
    pdfRenderer = {
      render: jest
        .fn()
        .mockResolvedValue(Buffer.from('%PDF-1.4 mock quote pdf')),
    };

    eventBus = {
      publish: jest.fn().mockResolvedValue(undefined),
      computeChangedFields: jest.fn((before, after) => {
        const b = before ?? {};
        const a = after ?? {};
        const allKeys = Array.from(
          new Set([...Object.keys(b), ...Object.keys(a)]),
        );
        return allKeys.filter((k) => b[k] !== a[k]).sort();
      }),
    };

    service = new QuotesService(
      quoteRepo as unknown as Repository<Quote>,
      invoiceRepo as unknown as Repository<Invoice>,
      temporalService as unknown as TemporalService,
      invoicesService as unknown as InvoicesService,
      automationEventBridgeService as unknown as AutomationEventBridgeService,
      costingService as unknown as CostingService,
      rbacService as unknown as RbacService,
      {
        applyToLines: jest.fn(async (_t: string, items: unknown) => items),
      } as any,
      {
        notifyHolders: jest.fn(async () => 0),
        resolve: jest.fn(async () => undefined),
      } as any,
      orgRepo as unknown as Repository<Organization>,
      documentTemplatesService as unknown as DocumentTemplatesService,
      pdfRenderer as unknown as DocumentPdfRendererService,
      eventBus,
    );
  });

  describe('generateNextQuoteNumber', () => {
    it('generates QT-YYYY-0001 for the first quote of the tenant', async () => {
      const nextNumber = await service.generateNextQuoteNumber(tenantId);
      const year = new Date().getFullYear();
      expect(nextNumber).toBe(`QT-${year}-0001`);
      expect(quoteRepo.manager!.query).toHaveBeenCalled();
    });

    it('generates sequential padded number based on the current sequence value', async () => {
      sequenceValue = 41;
      const nextNumber = await service.generateNextQuoteNumber(tenantId);
      const year = new Date().getFullYear();
      expect(nextNumber).toBe(`QT-${year}-0042`);
    });
  });

  describe('peekNextQuoteNumber', () => {
    it('previews the next number without mutating state observably differently from allocate', async () => {
      sequenceValue = 4;
      const nextNumber = await service.peekNextQuoteNumber(tenantId);
      const year = new Date().getFullYear();
      expect(nextNumber).toBe(`QT-${year}-0005`);
    });
  });

  describe('createQuote', () => {
    const sampleItems: QuoteLineItem[] = [
      {
        id: 'item-1',
        type: 'product',
        description: 'Web Development',
        quantity: 10,
        unitPrice: 100,
        discount: 10, // 10% discount on 1000 = 100 discount, net 900
        taxRate: 20, // 20% tax on 900 = 180 tax, total = 1080
      },
    ];

    it('creates quote with auto-generated quote number and calculated totals', async () => {
      sequenceValue = 2;

      const payload: CreateQuotePayload = {
        title: 'Project Alpha Proposal',
        customerId: '33333333-3333-3333-3333-333333333333',
        customerName: 'Acme International',
        customerEmail: 'billing@acme.com',
        paymentTerms: 'net_30',
        currency: 'USD',
        validUntil: '2026-12-31T00:00:00.000Z',
        termsAndConditions: 'Standard 30-day payment term.',
        notes: 'Priority client.',
        items: sampleItems,
      };

      const result = await service.createQuote(tenantId, payload);

      const year = new Date().getFullYear();
      expect(quoteRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          quoteNumber: `QT-${year}-0003`,
          title: 'Project Alpha Proposal',
          customerId: '33333333-3333-3333-3333-333333333333',
          customerName: 'Acme International',
          customerEmail: 'billing@acme.com',
          paymentTerms: 'net_30',
          currency: 'USD',
          validUntil: new Date('2026-12-31T00:00:00.000Z'),
          termsAndConditions: 'Standard 30-day payment term.',
          notes: 'Priority client.',
          subtotalAmount: 900,
          discountAmount: 100,
          taxAmount: 180,
          totalAmount: 1080,
          status: QuoteStatus.DRAFT,
          createdBy: QuoteCreatedBy.HUMAN,
        }),
      );

      expect(result.workflowId).toBe(`quote-${quoteId}`);
    });

    // An API or chat quote with only a customer id used to go out as
    // "General Customer", in USD, due on receipt, with no email to send to.
    it('fills what the caller left out from the customer record and the organisation', async () => {
      const customer = {
        id: '33333333-3333-3333-3333-333333333333',
        tenantId,
        companyName: 'Example Gifts LLC',
        email: 'buyer@example-gifts.test',
        paymentTermsDays: 45,
        currency: null,
      };
      (quoteRepo.manager as any).getRepository = jest.fn((entity: any) =>
        entity?.name === 'Customer'
          ? { findOne: jest.fn().mockResolvedValue(customer) }
          : quoteRepo,
      );
      (orgRepo.findOne as jest.Mock).mockResolvedValue({
        id: tenantId,
        baseCurrency: 'AED',
      });

      await service.createQuote(tenantId, {
        title: 'Repeat order',
        customerId: customer.id,
        items: sampleItems,
      });

      expect(quoteRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          customerId: customer.id,
          customerName: 'Example Gifts LLC',
          customerEmail: 'buyer@example-gifts.test',
          paymentTerms: 'net_45',
          currency: 'AED',
        }),
      );
    });

    it("prefers the customer's own currency, and never defaults to USD", async () => {
      (quoteRepo.manager as any).getRepository = jest.fn((entity: any) =>
        entity?.name === 'Customer'
          ? {
              findOne: jest.fn().mockResolvedValue({
                id: 'c1',
                companyName: 'Example Euro GmbH',
                currency: 'EUR',
                paymentTermsDays: null,
              }),
            }
          : quoteRepo,
      );
      await service.createQuote(tenantId, {
        title: 'Euro job',
        customerId: 'c1',
        items: sampleItems,
      });
      expect(quoteRepo.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ currency: 'EUR', paymentTerms: 'immediate' }),
      );

      (orgRepo.findOne as jest.Mock).mockResolvedValue({
        id: tenantId,
        baseCurrency: 'SAR',
      });
      await service.createQuote(tenantId, {
        title: 'No customer',
        items: sampleItems,
      });
      expect(quoteRepo.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          currency: 'SAR',
          customerName: 'General Customer',
        }),
      );
    });

    // The editor sends each line's subtotal; a chat skill, an agent or a
    // script may send none, or a wrong one. The order's lines and the margin
    // report read it, so it is worked out here and never taken on trust.
    it('stores each line subtotal from its quantity, price and discount, whatever was sent', async () => {
      await service.createQuote(tenantId, {
        title: 'Lines from anywhere',
        items: [
          { ...sampleItems[0], id: 'none' },
          { ...sampleItems[0], id: 'wrong', subtotal: 1 },
          {
            id: 'untyped',
            description: 'No type sent',
            quantity: 3,
            unitPrice: 33.335,
          } as QuoteLineItem,
          { id: 'heading', type: 'section', description: 'Extras' },
        ],
      });

      const stored = (quoteRepo.create as jest.Mock).mock.calls[0][0] as Quote;
      expect(
        stored.items.map((i: QuoteLineItem) => [i.id, i.type, i.subtotal]),
      ).toEqual([
        ['none', 'product', 900],
        ['wrong', 'product', 900],
        ['untyped', 'product', 100.01],
        ['heading', 'section', undefined],
      ]);
      // The lines add up to the subtotal, and subtotal + tax is the total.
      expect(stored.subtotalAmount).toBe(1900.01);
      expect(stored.taxAmount).toBe(360);
      expect(stored.totalAmount).toBe(2260.01);
    });

    /**
     * The editor previews the next number and posts it back; another user can
     * have taken that number in between. Document numbers come from the
     * tenant sequence only, so they stay unique and gap-free.
     */
    it('ignores a client-supplied quoteNumber and allocates from the sequence', async () => {
      sequenceValue = 6;
      const payload: CreateQuotePayload = {
        title: 'Custom Number Quote',
        quoteNumber: 'CUSTOM-2026-99',
        items: [],
      };

      await service.createQuote(tenantId, payload);

      const year = new Date().getFullYear();
      expect(quoteRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ quoteNumber: `QT-${year}-0007` }),
      );
      expect(quoteRepo.create).not.toHaveBeenCalledWith(
        expect.objectContaining({ quoteNumber: 'CUSTOM-2026-99' }),
      );
    });

    // Numbers typed in by hand before this was locked down can sit ahead of
    // the sequence. Hitting one moves on to the next number, not a 500.
    it('moves to the next number when the allocated one is already taken', async () => {
      sequenceValue = 0;
      const taken = Object.assign(new Error('duplicate key'), {
        code: '23505',
        constraint: 'uq_quotes_tenant_number',
      });
      quoteRepo.save = jest
        .fn()
        .mockRejectedValueOnce(taken)
        .mockImplementation(async (q) => ({ id: quoteId, ...q }));

      const result = await service.createQuote(tenantId, {
        title: 'After a hand-typed number',
        items: [],
      });

      const year = new Date().getFullYear();
      expect(result.quoteNumber).toBe(`QT-${year}-0002`);
    });

    it('does not swallow other database errors', async () => {
      quoteRepo.save = jest
        .fn()
        .mockRejectedValue(new Error('connection lost'));

      await expect(
        service.createQuote(tenantId, { title: 'x', items: [] }),
      ).rejects.toThrow('connection lost');
    });

    it('records the workflow id only once the workflow has started', async () => {
      const result = await service.createQuote(tenantId, {
        title: 'Online Quote',
        items: [],
      });

      expect(quoteRepo.update).toHaveBeenCalledWith(
        { id: quoteId, tenantId },
        { workflowId: `quote-${quoteId}` },
      );
      expect(result.workflowId).toBe(`quote-${quoteId}`);
    });

    // A workflow id on record says a workflow is waiting for a signal. If the
    // start failed, none is, and the row must not claim otherwise.
    it('leaves workflowId empty when Temporal could not start the workflow', async () => {
      temporalService.getClient = jest.fn().mockResolvedValue({
        workflow: {
          start: jest.fn().mockRejectedValue(new Error('Temporal unavailable')),
        },
      } as any);

      const payload: CreateQuotePayload = {
        title: 'Offline Quote',
        items: [],
      };

      const result = await service.createQuote(tenantId, payload);
      expect(result.workflowId).toBeNull();
      expect(quoteRepo.save).toHaveBeenCalledTimes(1);
      expect(quoteRepo.update).not.toHaveBeenCalled();
    });

    it('publishes record.created domain event upon creation', async () => {
      const payload: CreateQuotePayload = {
        title: 'Event test quote',
        customerName: 'Customer Inc',
        items: [],
      };

      const result = await service.createQuote(tenantId, payload);

      expect(eventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          eventType: 'record.created',
          entityType: 'core',
          entityName: 'quote',
          entityId: result.id,
          snapshot: expect.objectContaining({
            before: null,
            after: expect.objectContaining({ id: result.id }),
          }),
        }),
        // Written in the same transaction as the quote.
        {
          manager: expect.objectContaining({
            getRepository: expect.any(Function),
          }),
        },
      );
    });

    describe('AI quotes drafted from the customer request', () => {
      const pricedLine: QuoteLineItem = {
        id: 'line_x',
        type: 'product',
        description: 'Rigid cylinder (72 x 128 mm)',
        quantity: 1000,
        unitPrice: 9.5,
        subtotal: 9500,
        templateId: 'tmpl-cyl',
        templateVersion: 1,
        parameters: { diameter_mm: 72 },
      };
      const withRfq = (draftFromText: jest.Mock) =>
        new QuotesService(
          quoteRepo as unknown as Repository<Quote>,
          invoiceRepo as unknown as Repository<Invoice>,
          temporalService as unknown as TemporalService,
          invoicesService as unknown as InvoicesService,
          automationEventBridgeService as unknown as AutomationEventBridgeService,
          costingService as unknown as CostingService,
          rbacService as unknown as RbacService,
          {
            applyToLines: jest.fn(async (_t: string, items: unknown) => items),
          } as any,
          {
            notifyHolders: jest.fn(async () => 0),
            resolve: jest.fn(async () => undefined),
          } as any,
          orgRepo as unknown as Repository<Organization>,
          documentTemplatesService as unknown as DocumentTemplatesService,
          pdfRenderer as unknown as DocumentPdfRendererService,
          eventBus,
          undefined,
          undefined,
          { draftFromText } as any,
        );

      it('costs what the request asks for and lists what is missing in the notes', async () => {
        const draftFromText = jest.fn().mockResolvedValue({
          extraction: { customerName: 'Lumen Botanicals', items: [] },
          lines: [
            {
              spec: { description: 'Rigid cylinder' },
              status: 'priced',
              item: pricedLine,
              currency: 'AED',
              questions: [],
              assumptions: [
                'Print priced as "4 colour" (asked for "2 colour").',
              ],
              warnings: [
                'AED 9.50 at 1,000 is below a past quote: Cylinder set (Earlier client, Nov 2026) works out at AED 12 at 1,000.',
              ],
              ruleFlags: [],
              extras: [
                {
                  asked: 'enamel pin',
                  question:
                    'What does "enamel pin" cost? It is not on the bought-in parts list.',
                },
              ],
            },
            {
              spec: { description: 'E-flute mailer' },
              status: 'needs_info',
              questions: ['How many "E-flute mailer" does the customer need?'],
              assumptions: [],
              warnings: [],
              ruleFlags: [],
              extras: [],
            },
          ],
          ruleFlags: [],
          replyTerms: QUOTE_REPLY_TERMS,
        });
        await withRfq(draftFromText).createQuote(
          tenantId,
          {
            title: 'Packaging RFQ',
            customerEmail: 'buyer@example.com',
            prompt: 'Please quote 1000 cylinders and some mailers',
            createdBy: 'AI',
          },
          { draftFromPrompt: true },
        );

        expect(draftFromText).toHaveBeenCalledWith(
          tenantId,
          'Please quote 1000 cylinders and some mailers',
          undefined,
        );
        const saved = quoteRepo.create.mock.calls.at(-1)[0];
        expect(saved.items).toHaveLength(1);
        expect(saved.items[0]).toMatchObject({
          templateId: 'tmpl-cyl',
          unitPrice: 9.5,
        });
        expect(saved.totalAmount).toBe(9500);
        expect(saved.currency).toBe('AED');
        expect(saved.customerName).toBe('Lumen Botanicals');
        // Notes print on the quote and carry to the order and invoice:
        // questions, assumptions and past prices are for the reviewer only.
        expect(saved.notes).toBeNull();
        expect(saved.reviewNotes).toContain('How many "E-flute mailer"');
        expect(saved.reviewNotes).toContain('4 colour');
        expect(saved.reviewNotes).toContain('enamel pin');
        expect(saved.reviewNotes).toContain('below a past quote');
        expect(saved.termsAndConditions).toContain('50% advance');
      });

      it('makes up no line when nothing could be priced', async () => {
        const draftFromText = jest
          .fn()
          .mockRejectedValue(new Error('AI not configured'));
        await withRfq(draftFromText).createQuote(
          tenantId,
          {
            title: 'Packaging RFQ',
            prompt: 'Quote me boxes',
            createdBy: 'AI',
          },
          { draftFromPrompt: true },
        );
        const saved = quoteRepo.create.mock.calls.at(-1)[0];
        expect(saved.items).toEqual([]);
        expect(saved.totalAmount).toBe(0);
      });

      it('leaves lines a person typed alone', async () => {
        const draftFromText = jest.fn();
        await withRfq(draftFromText).createQuote(
          tenantId,
          {
            title: 'Typed',
            prompt: 'whatever',
            createdBy: 'AI',
            items: sampleItems,
          },
          { draftFromPrompt: true },
        );
        expect(draftFromText).not.toHaveBeenCalled();
      });

      it('keeps an order-led quote as the caller gave it', async () => {
        // A quote made from a customer's priced order must not be re-costed.
        const draftFromText = jest.fn();
        await withRfq(draftFromText).createQuote(tenantId, {
          title: 'Order: 500 rigid boxes',
          prompt: 'Order: 500 rigid boxes. Amount: 4000',
          createdBy: 'AI',
        });
        expect(draftFromText).not.toHaveBeenCalled();
      });

      it('leaves a line costed in another currency for a person to price', async () => {
        const line = (
          description: string,
          currency: string,
          unitPrice: number,
        ) => ({
          spec: { description },
          status: 'priced',
          currency,
          item: {
            id: description,
            description,
            quantity: 100,
            unitPrice,
            subtotal: 100 * unitPrice,
            templateId: `tmpl-${currency}`,
          },
          questions: [],
          assumptions: [],
          warnings: [],
          ruleFlags: [],
          extras: [],
        });
        const draftFromText = jest.fn().mockResolvedValue({
          extraction: { customerName: null, items: [] },
          lines: [line('Cylinder', 'AED', 9), line('Tray', 'USD', 3)],
          ruleFlags: [],
          replyTerms: QUOTE_REPLY_TERMS,
        });
        await withRfq(draftFromText).createQuote(
          tenantId,
          {
            title: 'Mixed',
            prompt: 'cylinders and trays',
            createdBy: 'AI',
          },
          { draftFromPrompt: true },
        );
        const saved = quoteRepo.create.mock.calls.at(-1)[0];
        expect(saved.currency).toBe('AED');
        expect(saved.items).toHaveLength(1);
        expect(saved.reviewNotes).toContain('"Tray" is costed in USD');
      });
    });

    describe('checks what the API is sent', () => {
      const send = (over: Partial<CreateQuotePayload>) =>
        service.createQuote(tenantId, {
          title: 'API quote',
          items: sampleItems,
          ...over,
        });

      it('refuses a billing trigger it does not know instead of changing it', async () => {
        await expect(
          send({
            billingSchedule: [
              {
                kind: 'FINAL',
                label: 'Balance',
                percent: 100,
                trigger: 'ON_FULFILMENT' as never,
              },
            ],
          }),
        ).rejects.toThrow(/ON_FULFILMENT/);
      });

      it('stores "Net 30" as the terms that give an invoice its due date', async () => {
        await send({ paymentTerms: 'Net 30' });
        expect(quoteRepo.create.mock.calls.at(-1)[0].paymentTerms).toBe(
          'net_30',
        );
      });

      it('refuses terms that give no due date', async () => {
        await expect(
          send({ paymentTerms: 'when we feel like it' }),
        ).rejects.toThrow(/payment terms/i);
      });
    });

    describe("the organisation's default billing schedule (F22)", () => {
      it('starts a quote sent without a schedule with the default', async () => {
        costingService.getPolicy.mockResolvedValue({
          defaultBillingPreset: 'deposit-50-delivery',
        });
        await service.createQuote(tenantId, {
          title: 'Chat quote',
          items: sampleItems,
        });
        const saved = quoteRepo.create.mock.calls.at(-1)[0];
        expect(
          saved.billingSchedule.map((s: any) => [s.kind, s.percent, s.trigger]),
        ).toEqual([
          ['DEPOSIT', 50, 'ON_APPROVAL'],
          ['FINAL', 50, 'ON_FINAL_DELIVERY'],
        ]);
      });

      it('keeps a schedule the caller chose, "in full" (null) included, and changes nothing for "full"', async () => {
        costingService.getPolicy.mockResolvedValue({
          defaultBillingPreset: 'deposit-50-delivery',
        });
        await service.createQuote(tenantId, {
          title: 'Editor quote',
          items: sampleItems,
          billingSchedule: null,
        });
        expect(
          quoteRepo.create.mock.calls.at(-1)[0].billingSchedule,
        ).toBeNull();

        costingService.getPolicy.mockResolvedValue({
          defaultBillingPreset: 'full',
        });
        await service.createQuote(tenantId, {
          title: 'API quote',
          items: sampleItems,
        });
        expect(
          quoteRepo.create.mock.calls.at(-1)[0].billingSchedule,
        ).toBeNull();
      });
    });
  });

  describe('updateQuote', () => {
    it('updates fields and recalculates totals when items are updated', async () => {
      const existingQuote = {
        id: quoteId,
        tenantId,
        quoteNumber: 'QT-2026-0001',
        title: 'Original Title',
        customerName: 'Original Customer',
        subtotalAmount: 100,
        discountAmount: 0,
        taxAmount: 0,
        totalAmount: 100,
        items: [],
        status: QuoteStatus.DRAFT,
      } as Quote;

      quoteRepo.findOne = jest.fn().mockResolvedValue({ ...existingQuote });

      const updatedItems: QuoteLineItem[] = [
        {
          id: 'item-new',
          type: 'product',
          description: 'Consulting',
          quantity: 2,
          unitPrice: 500,
          discount: 0,
          taxRate: 10, // 10% on 1000 = 100
          subtotal: 12, // not what 2 x 500 comes to; not stored
        },
      ];

      const updatePayload: UpdateQuotePayload = {
        title: 'Updated Title',
        items: updatedItems,
      };

      const updated = await service.updateQuote(
        tenantId,
        quoteId,
        updatePayload,
      );

      expect(quoteRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Updated Title',
          items: [{ ...updatedItems[0], subtotal: 1000 }],
          subtotalAmount: 1000,
          discountAmount: 0,
          taxAmount: 100,
          totalAmount: 1100,
        }),
      );
      expect(updated.title).toBe('Updated Title');
    });

    it('keeps the stored quick costing when someone who cannot see costs saves', async () => {
      const quickCost = {
        materials: [],
        hours: [],
        boughtIn: [{ description: 'LED modules', amount: 120, per: 'job' }],
        overheadPct: 0,
        costedForQuantity: 1,
      } as QuoteLineItem['quickCost'];
      const stored: QuoteLineItem = {
        id: 'line-1',
        type: 'product',
        description: 'Shop sign',
        quantity: 1,
        unitPrice: 900,
        discount: 0,
        subtotal: 900,
        quickCost,
        cost: { unitCost: 120, totalCost: 120, source: 'QUICK' },
      };
      quoteRepo.findOne = jest.fn().mockResolvedValue({
        id: quoteId,
        tenantId,
        quoteNumber: 'QT-2026-0001',
        items: [stored],
        status: QuoteStatus.DRAFT,
      });
      const sentByRep = {
        id: 'line-1',
        type: 'product' as const,
        description: 'Shop sign, lit',
        quantity: 1,
        unitPrice: 950,
        discount: 0,
        subtotal: 950,
        // A rep cannot set a costing, whatever they send.
        quickCost: { ...quickCost!, boughtIn: [] },
      };

      await service.updateQuote(
        tenantId,
        quoteId,
        { items: [sentByRep] },
        'rep-1',
        { canSeeCost: false },
      );

      const [recosted] = (costingService.recostLines as jest.Mock).mock
        .calls[0][1] as QuoteLineItem[];
      expect(recosted.description).toBe('Shop sign, lit');
      expect(recosted.unitPrice).toBe(950);
      expect(recosted.quickCost).toEqual(quickCost);
    });

    it('updates fields without changing totals when items are not provided', async () => {
      const existingQuote = {
        id: quoteId,
        tenantId,
        quoteNumber: 'QT-2026-0001',
        title: 'Original Title',
        subtotalAmount: 500,
        discountAmount: 50,
        taxAmount: 45,
        totalAmount: 495,
        items: [
          {
            id: '1',
            type: 'product',
            description: 'Item 1',
            quantity: 1,
            unitPrice: 500,
            discount: 10,
            taxRate: 10,
          },
        ],
      } as Quote;

      quoteRepo.findOne = jest.fn().mockResolvedValue({ ...existingQuote });

      await service.updateQuote(tenantId, quoteId, { title: 'New Title Only' });

      expect(quoteRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'New Title Only',
          subtotalAmount: 500,
          discountAmount: 50,
          taxAmount: 45,
          totalAmount: 495,
        }),
      );
    });

    it('publishes record.updated domain event with diff upon update', async () => {
      quoteRepo.findOne = jest.fn().mockResolvedValue({
        id: quoteId,
        tenantId,
        title: 'Original Title',
        totalAmount: 100,
        version: 1,
      });

      await service.updateQuote(tenantId, quoteId, { title: 'Updated Title' });

      expect(eventBus.computeChangedFields).toHaveBeenCalled();
      expect(eventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          eventType: 'record.updated',
          entityType: 'core',
          entityName: 'quote',
          entityId: quoteId,
          snapshot: expect.objectContaining({
            before: expect.objectContaining({ title: 'Original Title' }),
            after: expect.objectContaining({ title: 'Updated Title' }),
          }),
        }),
        // Written in the update's own transaction.
        {
          manager: expect.objectContaining({
            getRepository: expect.any(Function),
          }),
        },
      );
    });

    it('throws NotFoundException when quote does not exist', async () => {
      quoteRepo.findOne = jest.fn().mockResolvedValue(null);

      await expect(
        service.updateQuote(tenantId, 'non-existent', { title: 'Test' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    /**
     * The customer can accept while a rep has the editor open. Saving the
     * copy the rep loaded would write `accepted_at` back to NULL. The row is
     * read under a lock instead, so the edit is judged against the
     * acceptance — and a price change is refused.
     */
    it('judges the edit against the row as locked, so a concurrent acceptance is neither erased nor ignored', async () => {
      const draft = {
        id: quoteId,
        tenantId,
        quoteNumber: 'QT-2026-0001',
        status: QuoteStatus.AWAITING_APPROVAL,
        items: [],
        acceptedAt: null,
        supersededAt: null,
      } as unknown as Quote;
      const acceptedMeanwhile = {
        ...draft,
        acceptedAt: new Date('2026-05-01T10:00:00Z'),
      };
      // An unlocked read sees the draft; the locked read sees the acceptance.
      quoteRepo.findOne = jest.fn().mockResolvedValue({ ...draft });
      quoteRepo.createQueryBuilder = jest.fn(() => {
        const qb: any = {
          setLock: jest.fn(() => qb),
          where: jest.fn(() => qb),
          andWhere: jest.fn(() => qb),
          getOne: jest.fn(async () => ({ ...acceptedMeanwhile })),
        };
        return qb;
      }) as any;

      await expect(
        service.updateQuote(tenantId, quoteId, { currency: 'EUR' }),
      ).rejects.toThrow(/accepted/);
      expect(quoteRepo.save).not.toHaveBeenCalled();
    });

    it('locks the quote inside a transaction before changing it', async () => {
      quoteRepo.findOne = jest.fn().mockResolvedValue({
        id: quoteId,
        tenantId,
        status: QuoteStatus.DRAFT,
        items: [],
      });

      await service.updateQuote(tenantId, quoteId, { title: 'Renamed' });

      expect(timeline.slice(0, 2)).toEqual(['begin', 'lock:pessimistic_write']);
      expect(timeline).toContain('commit');
    });

    it('never renumbers a quote from the payload', async () => {
      quoteRepo.findOne = jest.fn().mockResolvedValue({
        id: quoteId,
        tenantId,
        quoteNumber: 'QT-2026-0001',
        status: QuoteStatus.DRAFT,
        items: [],
      });

      const saved = await service.updateQuote(tenantId, quoteId, {
        quoteNumber: 'QT-2026-0002',
      });

      expect(saved.quoteNumber).toBe('QT-2026-0001');
    });

    // Approval provisions an order and raises invoices. Setting the status
    // directly would skip all of that.
    it.each([QuoteStatus.APPROVED, QuoteStatus.REJECTED])(
      'refuses to set %s through an edit',
      async (status) => {
        quoteRepo.findOne = jest.fn().mockResolvedValue({
          id: quoteId,
          tenantId,
          status: QuoteStatus.AWAITING_APPROVAL,
          items: [],
        });

        await expect(
          service.updateQuote(tenantId, quoteId, { status }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(quoteRepo.save).not.toHaveBeenCalled();
      },
    );

    it('refuses to move an approved quote back to draft', async () => {
      quoteRepo.findOne = jest.fn().mockResolvedValue({
        id: quoteId,
        tenantId,
        status: QuoteStatus.APPROVED,
        items: [],
      });

      await expect(
        service.updateQuote(tenantId, quoteId, {
          status: QuoteStatus.DRAFT,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  /**
   * An approval covers the terms that were approved. Changing them on an
   * approved quote used to leave it APPROVED, so it could be sent at prices
   * nobody signed off.
   */
  describe('changing an approved quote', () => {
    const line = (unitPrice: number): QuoteLineItem => ({
      id: 'line-1',
      type: 'product',
      description: 'Printed carton',
      quantity: 100,
      unitPrice,
      discount: 0,
      taxRate: 0,
    });
    const approved = () =>
      ({
        id: quoteId,
        tenantId,
        quoteNumber: 'QT-2026-0007',
        customerName: 'Example Trading',
        currency: 'AED',
        status: QuoteStatus.APPROVED,
        items: [line(10)],
        totalAmount: 1000,
        acceptedAt: null,
        supersededAt: null,
        acceptanceTokenHash: 'hash',
      }) as unknown as Quote;
    let approvalNotifier: { requested: jest.Mock; decided: jest.Mock };

    beforeEach(() => {
      approvalNotifier = {
        requested: jest.fn().mockResolvedValue(undefined),
        decided: jest.fn().mockResolvedValue(undefined),
      };
      (service as any).approvalNotifier = approvalNotifier;
      quoteRepo.findOne = jest.fn().mockResolvedValue(approved());
    });

    it('goes back to draft when the editor can approve it themselves', async () => {
      const saved = await service.updateQuote(
        tenantId,
        quoteId,
        { items: [line(6)], status: QuoteStatus.APPROVED },
        'manager-1',
      );

      expect(saved.status).toBe(QuoteStatus.DRAFT);
      expect(saved.acceptanceTokenHash).toBeNull();
      expect(approvalNotifier.requested).not.toHaveBeenCalled();
    });

    it('goes to the approvers when the editor cannot approve', async () => {
      (rbacService.resolveAccess as jest.Mock).mockResolvedValue({
        permissions: [PERMISSIONS.QUOTE_UPDATE],
      });

      const saved = await service.updateQuote(
        tenantId,
        quoteId,
        { items: [line(6)] },
        'member-1',
      );

      expect(saved.status).toBe(QuoteStatus.AWAITING_APPROVAL);
      expect(approvalNotifier.requested).toHaveBeenCalledWith(
        expect.objectContaining({ itemType: 'QUOTE', itemId: quoteId }),
        expect.anything(),
      );
    });

    it('goes to the approvers when no person made the change', async () => {
      const saved = await service.updateQuote(tenantId, quoteId, {
        currency: 'USD',
      });
      expect(saved.status).toBe(QuoteStatus.AWAITING_APPROVAL);
      expect(approvalNotifier.requested).toHaveBeenCalled();
    });

    it('stays approved when the save changes nothing commercial', async () => {
      const saved = await service.updateQuote(
        tenantId,
        quoteId,
        { title: 'Cartons, run 2', items: [line(10)] },
        'manager-1',
      );
      expect(saved.status).toBe(QuoteStatus.APPROVED);
      expect(approvalNotifier.requested).not.toHaveBeenCalled();
    });
  });

  describe('reviseQuote', () => {
    const original = () =>
      ({
        id: quoteId,
        tenantId,
        quoteNumber: 'QT-2026-0009',
        version: 1,
        status: QuoteStatus.APPROVED,
        validUntil: new Date('2026-01-15T00:00:00Z'),
        items: [],
        supersededAt: null,
      }) as unknown as Quote;

    beforeEach(() => {
      jest.useFakeTimers({ now: new Date('2026-12-23T08:00:00Z') });
    });
    afterEach(() => jest.useRealTimers());

    it('gives the revision a fresh validity from today, not the old date', async () => {
      quoteRepo.findOne = jest.fn().mockResolvedValue(original());
      (quoteRepo.manager as any).getRepository = jest.fn((entity: any) =>
        entity?.name === 'CostingPolicy'
          ? { findOne: jest.fn().mockResolvedValue(null) }
          : quoteRepo,
      );

      const revision = await service.reviseQuote(tenantId, quoteId);

      expect(revision.validUntil).toEqual(new Date('2027-01-22T00:00:00Z'));
      expect(revision.status).toBe(QuoteStatus.DRAFT);
    });

    it("uses the shop's reply-terms validity when it has set one", async () => {
      quoteRepo.findOne = jest.fn().mockResolvedValue(original());
      (quoteRepo.manager as any).getRepository = jest.fn((entity: any) =>
        entity?.name === 'CostingPolicy'
          ? {
              findOne: jest.fn().mockResolvedValue({
                quotingPlaybook: { replyTerms: { validityDays: 15 } },
              }),
            }
          : quoteRepo,
      );

      const revision = await service.reviseQuote(tenantId, quoteId);

      expect(revision.validUntil).toEqual(new Date('2027-01-07T00:00:00Z'));
    });
  });

  describe('findQuoteById', () => {
    it('returns quote when found', async () => {
      const existing = { id: quoteId, tenantId, title: 'Found Quote' } as Quote;
      quoteRepo.findOne = jest.fn().mockResolvedValue(existing);

      const res = await service.findQuoteById(tenantId, quoteId);
      expect(res).toBe(existing);
      expect(quoteRepo.findOne).toHaveBeenCalledWith({
        where: { id: quoteId, tenantId },
      });
    });

    it('throws NotFoundException when quote is not found', async () => {
      quoteRepo.findOne = jest.fn().mockResolvedValue(null);
      await expect(
        service.findQuoteById(tenantId, quoteId),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('findAllQuotes', () => {
    it('returns quotes ordered by createdAt DESC', async () => {
      const quotes = [{ id: '1' }, { id: '2' }] as Quote[];
      quoteRepo.find = jest.fn().mockResolvedValue(quotes);

      const res = await service.findAllQuotes(tenantId);
      expect(res).toBe(quotes);
      expect(quoteRepo.find).toHaveBeenCalledWith({
        where: { tenantId },
        order: { createdAt: 'DESC' },
      });
    });
  });

  describe('sendSignal', () => {
    it('signals APPROVE and updates quote status to APPROVED', async () => {
      const existing = {
        id: quoteId,
        tenantId,
        status: QuoteStatus.DRAFT,
        workflowId: `quote-${quoteId}`,
      } as Quote;
      quoteRepo.findOne = jest.fn().mockResolvedValue({ ...existing });

      const res = await service.sendSignal(tenantId, quoteId, 'APPROVE');
      expect(mockWorkflowHandle.signal).toHaveBeenCalled();
      expect(quoteRepo.update).toHaveBeenCalledWith(
        { id: quoteId, tenantId },
        expect.objectContaining({ status: QuoteStatus.APPROVED }),
      );
      expect(res.status).toBe(QuoteStatus.APPROVED);
      // Default mock resolves isNew: false — no event should fire.
      expect(
        automationEventBridgeService.handleCrmEvent,
      ).not.toHaveBeenCalled();
    });

    it('emits invoice.issued for each invoice approval raises for a quote already accepted', async () => {
      const existing = {
        id: quoteId,
        tenantId,
        status: QuoteStatus.DRAFT,
        workflowId: `quote-${quoteId}`,
        acceptedAt: new Date(),
      } as Quote;
      quoteRepo.findOne = jest.fn().mockResolvedValue({ ...existing });
      invoicesService.createFromQuote = jest.fn().mockResolvedValue({
        invoice: { id: 'invoice-2', invoiceNumber: 'INV-2026-0002' } as Invoice,
        invoicesRaised: [
          { id: 'invoice-2', invoiceNumber: 'INV-2026-0002' } as Invoice,
        ],
        isNew: true,
      });

      await service.sendSignal(tenantId, quoteId, 'APPROVE');

      expect(automationEventBridgeService.handleCrmEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          eventType: 'invoice.issued',
          entityId: 'invoice-2',
        }),
      );
    });

    it('signals REJECT and updates quote status to REJECTED', async () => {
      const existing = {
        id: quoteId,
        tenantId,
        status: QuoteStatus.DRAFT,
        workflowId: `quote-${quoteId}`,
      } as Quote;
      quoteRepo.findOne = jest.fn().mockResolvedValue({ ...existing });

      const res = await service.sendSignal(tenantId, quoteId, 'REJECT', {
        reason: 'Price too high',
      });
      expect(mockWorkflowHandle.signal).toHaveBeenCalled();
      expect(quoteRepo.update).toHaveBeenCalledWith(
        { id: quoteId, tenantId },
        { status: QuoteStatus.REJECTED },
      );
      expect(res.status).toBe(QuoteStatus.REJECTED);
    });

    describe('as one decision', () => {
      const pending = (overrides: Partial<Quote> = {}) =>
        ({
          id: quoteId,
          tenantId,
          quoteNumber: 'QT-2026-0001',
          status: QuoteStatus.AWAITING_APPROVAL,
          workflowId: `quote-${quoteId}`,
          items: [],
          supersededAt: null,
          ...overrides,
        }) as Quote;

      /**
       * Approval signs off the price so the quote can be sent; the order waits
       * for the customer to accept. Temporal only hears about the decision
       * once it has committed.
       */
      it('approves without raising an order; the order waits for acceptance', async () => {
        quoteRepo.findOne = jest.fn().mockResolvedValue(pending());

        await service.sendSignal(tenantId, quoteId, 'APPROVE');

        expect(timeline).toEqual([
          'begin',
          'lock:pessimistic_write',
          'update',
          'commit',
          'signal',
        ]);
        expect(invoicesService.createFromQuote).not.toHaveBeenCalled();
      });

      // Links issued before approval came first can be accepted early; such a
      // quote becomes an order the moment it is approved, in one transaction.
      it('provisions the order with the approval when the customer accepted first', async () => {
        quoteRepo.findOne = jest
          .fn()
          .mockResolvedValue(pending({ acceptedAt: new Date() }));

        await service.sendSignal(tenantId, quoteId, 'APPROVE');

        expect(timeline).toEqual([
          'begin',
          'lock:pessimistic_write',
          'update',
          'provision',
          'commit',
          'signal',
        ]);
        expect(invoicesService.createFromQuote).toHaveBeenCalledWith(
          tenantId,
          expect.objectContaining({ id: quoteId }),
          quoteRepo.manager,
        );
      });

      it('does not approve an accepted quote whose order could not be created', async () => {
        quoteRepo.findOne = jest
          .fn()
          .mockResolvedValue(pending({ acceptedAt: new Date() }));
        invoicesService.createFromQuote = jest
          .fn()
          .mockRejectedValue(
            new BadRequestException('Billing schedule invalid'),
          );

        await expect(
          service.sendSignal(tenantId, quoteId, 'APPROVE'),
        ).rejects.toThrow('Billing schedule invalid');
        expect(timeline).toContain('rollback');
        expect(mockWorkflowHandle.signal).not.toHaveBeenCalled();
      });

      // Whole-entity saves wrote `superseded_at` back to NULL when a revision
      // landed mid-approval, resurrecting the replaced quote.
      it('writes only the fields approval owns', async () => {
        quoteRepo.findOne = jest.fn().mockResolvedValue(pending());

        await service.sendSignal(tenantId, quoteId, 'APPROVE');

        expect(quoteRepo.save).not.toHaveBeenCalled();
        const [, patch] = (quoteRepo.update as jest.Mock).mock.calls[0];
        expect(Object.keys(patch).sort()).toEqual(
          [
            'discountAmount',
            'items',
            'status',
            'subtotalAmount',
            'taxAmount',
            'totalAmount',
          ].sort(),
        );
      });

      it.each(['APPROVE', 'REJECT'] as const)(
        'refuses to %s a quote that a revision replaced',
        async (action) => {
          quoteRepo.findOne = jest
            .fn()
            .mockResolvedValue(pending({ supersededAt: new Date() }));

          await expect(
            service.sendSignal(tenantId, quoteId, action),
          ).rejects.toThrow(/replaced/);
          expect(quoteRepo.update).not.toHaveBeenCalled();
          expect(mockWorkflowHandle.signal).not.toHaveBeenCalled();
        },
      );

      it('refuses to reject a quote that is already approved', async () => {
        quoteRepo.findOne = jest
          .fn()
          .mockResolvedValue(pending({ status: QuoteStatus.APPROVED }));

        await expect(
          service.sendSignal(tenantId, quoteId, 'REJECT'),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(quoteRepo.update).not.toHaveBeenCalled();
      });

      it('refuses to approve a rejected quote until it is resubmitted', async () => {
        quoteRepo.findOne = jest
          .fn()
          .mockResolvedValue(pending({ status: QuoteStatus.REJECTED }));

        await expect(
          service.sendSignal(tenantId, quoteId, 'APPROVE'),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(invoicesService.createFromQuote).not.toHaveBeenCalled();
      });

      // A second click must not re-cost or re-signal. Provisioning is
      // idempotent, so for an accepted quote it only fills in a missing order.
      it('treats approving an approved quote as a no-op', async () => {
        quoteRepo.findOne = jest
          .fn()
          .mockResolvedValue(pending({ status: QuoteStatus.APPROVED }));

        const res = await service.sendSignal(tenantId, quoteId, 'APPROVE');

        expect(res.status).toBe(QuoteStatus.APPROVED);
        expect(quoteRepo.update).not.toHaveBeenCalled();
        expect(invoicesService.createFromQuote).not.toHaveBeenCalled();
        expect(mockWorkflowHandle.signal).not.toHaveBeenCalled();
      });

      it('fills in a missing order when an approved, accepted quote is approved again', async () => {
        quoteRepo.findOne = jest
          .fn()
          .mockResolvedValue(
            pending({ status: QuoteStatus.APPROVED, acceptedAt: new Date() }),
          );

        await service.sendSignal(tenantId, quoteId, 'APPROVE');

        expect(invoicesService.createFromQuote).toHaveBeenCalled();
        expect(mockWorkflowHandle.signal).not.toHaveBeenCalled();
      });

      describe('provisionAcceptedQuote', () => {
        it('raises the order once the quote is both approved and accepted', async () => {
          quoteRepo.findOne = jest
            .fn()
            .mockResolvedValue(
              pending({ status: QuoteStatus.APPROVED, acceptedAt: new Date() }),
            );

          await expect(
            service.provisionAcceptedQuote(tenantId, quoteId),
          ).resolves.toBe(true);
          expect(invoicesService.createFromQuote).toHaveBeenCalledWith(
            tenantId,
            expect.objectContaining({ id: quoteId }),
            quoteRepo.manager,
          );
        });

        it.each([
          ['not yet approved', { acceptedAt: new Date() }],
          ['not yet accepted', { status: QuoteStatus.APPROVED }],
          [
            'replaced by a revision',
            {
              status: QuoteStatus.APPROVED,
              acceptedAt: new Date(),
              supersededAt: new Date(),
            },
          ],
        ])('waits when the quote is %s', async (_label, overrides) => {
          quoteRepo.findOne = jest.fn().mockResolvedValue(pending(overrides));

          await expect(
            service.provisionAcceptedQuote(tenantId, quoteId),
          ).resolves.toBe(false);
          expect(invoicesService.createFromQuote).not.toHaveBeenCalled();
        });
      });

      describe('margin floor', () => {
        const actorId = '44444444-4444-4444-4444-444444444444';
        beforeEach(() => {
          quoteRepo.findOne = jest.fn().mockResolvedValue(pending());
          (costingService.recostLines as jest.Mock).mockImplementation(
            async (_t: string, items: QuoteLineItem[]) => ({
              items,
              totals: calculateQuoteTotals(items),
              violations: [
                {
                  code: 'MARGIN_BELOW_FLOOR',
                  message: 'Margin is 4.0%, below the 20.0% floor',
                  actual: 0.04,
                  limit: 0.2,
                },
              ],
              staleLineIds: [],
              movedLineIds: [],
              templatePrices: {},
            }),
          );
          (rbacService.resolveAccess as jest.Mock).mockResolvedValue({
            permissions: [
              PERMISSIONS.QUOTE_APPROVE,
              PERMISSIONS.QUOTE_APPROVE_BELOW_MARGIN,
            ],
            roles: ['owner'],
            level: 0,
            isOwner: true,
          });
        });

        it('lets a human actor holding the override approve below the floor', async () => {
          const res = await service.sendSignal(
            tenantId,
            quoteId,
            'APPROVE',
            undefined,
            actorId,
          );
          expect(res.status).toBe(QuoteStatus.APPROVED);
        });

        // With the policy not enforced the same problem is a warning: it is
        // reported, and anyone with quote:approve may still approve.
        it('reports a warning but does not block when the policy is not enforced', async () => {
          (costingService.recostLines as jest.Mock).mockImplementation(
            async (_t: string, items: QuoteLineItem[]) => ({
              items,
              totals: calculateQuoteTotals(items),
              violations: [
                {
                  code: 'MARGIN_BELOW_FLOOR',
                  message: 'Margin is 4.0%, below the 20.0% floor',
                  actual: 0.04,
                  limit: 0.2,
                  blocking: false,
                },
              ],
              staleLineIds: [],
              movedLineIds: [],
              templatePrices: {},
            }),
          );
          (rbacService.resolveAccess as jest.Mock).mockResolvedValue({
            permissions: [PERMISSIONS.QUOTE_APPROVE],
          });

          const preview = await service.evaluateQuote(tenantId, quoteId);
          expect(preview.violations).toEqual([
            expect.objectContaining({
              code: 'MARGIN_BELOW_FLOOR',
              blocking: false,
            }),
          ]);

          const res = await service.sendSignal(
            tenantId,
            quoteId,
            'APPROVE',
            undefined,
            actorId,
            { automated: true },
          );
          expect(res.status).toBe(QuoteStatus.APPROVED);
        });

        it('automated approval refuses a below-floor quote even when the actor may approve below margin', async () => {
          await expect(
            service.sendSignal(
              tenantId,
              quoteId,
              'APPROVE',
              undefined,
              actorId,
              { automated: true },
            ),
          ).rejects.toThrow('Margin is 4.0%, below the 20.0% floor');
          expect(quoteRepo.update).not.toHaveBeenCalled();
          expect(invoicesService.createFromQuote).not.toHaveBeenCalled();
          expect(mockWorkflowHandle.signal).not.toHaveBeenCalled();
        });
      });

      it('keeps the approval when Temporal cannot be reached afterwards', async () => {
        quoteRepo.findOne = jest.fn().mockResolvedValue(pending());
        mockWorkflowHandle.signal = jest
          .fn()
          .mockRejectedValue(new Error('Temporal unavailable'));

        const res = await service.sendSignal(tenantId, quoteId, 'APPROVE');

        expect(res.status).toBe(QuoteStatus.APPROVED);
        expect(timeline).toContain('commit');
      });
    });

    it('throws BadRequestException on invalid action', async () => {
      const existing = {
        id: quoteId,
        tenantId,
        status: QuoteStatus.DRAFT,
      } as Quote;
      quoteRepo.findOne = jest.fn().mockResolvedValue(existing);

      await expect(
        service.sendSignal(tenantId, quoteId, 'INVALID' as any),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('getPdf', () => {
    it('resolves quote, builds UniversalDocumentData, calls DocumentPdfRendererService.render(), and returns buffer & filename', async () => {
      const quote = {
        id: quoteId,
        tenantId,
        quoteNumber: 'QT-2026-0042',
        customerName: 'Wayne Enterprises',
        customerEmail: 'bruce@wayne.com',
        status: QuoteStatus.APPROVED,
        items: [
          {
            description: 'Custom Corrugated Box',
            quantity: 100,
            unitPrice: 5.5,
            discount: 10,
            taxRate: 5,
            subtotal: 495,
          },
        ],
        subtotalAmount: 550,
        discountAmount: 55,
        taxAmount: 24.75,
        totalAmount: 519.75,
        currency: 'USD',
        notes: 'Delivery in 2 weeks',
        paymentTerms: 'net_30',
        validUntil: new Date('2026-12-31'),
        createdAt: new Date('2026-01-01'),
      } as unknown as Quote;

      quoteRepo.findOne = jest.fn().mockResolvedValue(quote);

      const result = await service.getPdf(tenantId, quoteId);

      expect(quoteRepo.findOne).toHaveBeenCalledWith({
        where: { id: quoteId, tenantId },
      });
      expect(
        documentTemplatesService.resolveForDocumentType,
      ).toHaveBeenCalledWith(tenantId, 'QUOTE');
      expect(pdfRenderer.render).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'QUOTE',
          number: 'QT-2026-0042',
          status: QuoteStatus.APPROVED,
          currency: 'USD',
          organization: expect.objectContaining({
            name: 'Acme Packaging Ltd',
          }),
          party: expect.objectContaining({
            name: 'Wayne Enterprises',
            email: 'bruce@wayne.com',
          }),
          items: expect.arrayContaining([
            expect.objectContaining({
              description: 'Custom Corrugated Box',
              quantity: 100,
              unitPrice: 5.5,
            }),
          ]),
          totals: expect.objectContaining({
            subtotal: 550,
            discounts: 55,
            // The rate the lines were taxed at, not a placeholder 0%.
            taxes: [{ rate: 5, label: 'Tax', amount: 24.75 }],
            total: 519.75,
          }),
        }),
        DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
      );
      expect(result).toEqual({
        buffer: Buffer.from('%PDF-1.4 mock quote pdf'),
        filename: 'QT-2026-0042.pdf',
      });
    });

    it('falls back to DEFAULT_DOCUMENT_TEMPLATE_CONFIG when no custom template is resolved', async () => {
      const quote = {
        id: quoteId,
        tenantId,
        quoteNumber: 'QT-2026-0001',
        customerName: 'Wayne Enterprises',
        status: QuoteStatus.DRAFT,
        items: [],
        subtotalAmount: 0,
        discountAmount: 0,
        taxAmount: 0,
        totalAmount: 0,
        currency: 'USD',
        createdAt: new Date('2026-01-01'),
      } as unknown as Quote;

      quoteRepo.findOne = jest.fn().mockResolvedValue(quote);
      documentTemplatesService.resolveForDocumentType = jest
        .fn()
        .mockResolvedValue(null);

      const result = await service.getPdf(tenantId, quoteId);

      expect(pdfRenderer.render).toHaveBeenCalledWith(
        expect.anything(),
        DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
      );
      expect(result.filename).toBe('QT-2026-0001.pdf');
    });

    it("prints a catalog SKU but never a template's internal key, and the playbook terms when the quote has none", async () => {
      const playbookTerms = {
        sampleLeadTime: '5 working days',
        productionLeadTime: '15 working days',
        payment: '50% advance, balance on delivery',
        validityDays: 15,
        taxNote: '',
        deliveryNote: '',
      };
      (quoteRepo.manager as any).getRepository = jest.fn(() => ({
        findOne: jest.fn().mockResolvedValue({
          quotingPlaybook: { replyTerms: playbookTerms },
        }),
      }));
      quoteRepo.findOne = jest.fn().mockResolvedValue({
        id: quoteId,
        tenantId,
        quoteNumber: 'QT-2026-0003',
        customerName: 'Harbour Candles LLC',
        status: QuoteStatus.APPROVED,
        items: [
          {
            description: 'Rigid gift box (200 × 150 × 80mm, matt)',
            sku: 'rigid-box',
            templateId: 'tmpl-1',
            quantity: 1000,
            unitPrice: 9.5,
          },
          {
            description: 'Tissue paper, printed',
            sku: 'TIS-PRT-50',
            catalogItemId: 'cat-1',
            quantity: 1000,
            unitPrice: 0.4,
          },
        ],
        subtotalAmount: 9900,
        discountAmount: 0,
        taxAmount: 0,
        totalAmount: 9900,
        currency: 'AED',
        notes: null,
        termsAndConditions: null,
        createdAt: new Date('2026-01-01'),
      });

      await service.getPdf(tenantId, quoteId);

      const doc = (pdfRenderer.render as jest.Mock).mock.calls.at(-1)[0];
      expect(doc.items.map((i: { code?: string }) => i.code)).toEqual([
        undefined,
        'TIS-PRT-50',
      ]);
      expect(doc.notes).toContain('Payment: 50% advance, balance on delivery.');
      expect(doc.notes).toContain('Production: 15 working days.');
    });

    it("keeps the quote's own terms over the playbook's", async () => {
      (quoteRepo.manager as any).getRepository = jest.fn(() => ({
        findOne: jest.fn().mockResolvedValue({
          quotingPlaybook: {
            replyTerms: {
              sampleLeadTime: 'x',
              productionLeadTime: 'y',
              payment: 'z',
              validityDays: 1,
              taxNote: '',
              deliveryNote: '',
            },
          },
        }),
      }));
      quoteRepo.findOne = jest.fn().mockResolvedValue({
        id: quoteId,
        tenantId,
        quoteNumber: 'QT-2026-0004',
        customerName: 'Harbour Candles LLC',
        status: QuoteStatus.DRAFT,
        items: [],
        subtotalAmount: 0,
        discountAmount: 0,
        taxAmount: 0,
        totalAmount: 0,
        currency: 'AED',
        termsAndConditions: 'Full payment in advance.',
        createdAt: new Date('2026-01-01'),
      });

      await service.getPdf(tenantId, quoteId);

      const doc = (pdfRenderer.render as jest.Mock).mock.calls.at(-1)[0];
      expect(doc.notes).toBe('Full payment in advance.');
    });

    it('prints no terms when the shop never set playbook terms', async () => {
      (quoteRepo.manager as any).getRepository = jest.fn(() => ({
        findOne: jest.fn().mockResolvedValue({ quotingPlaybook: null }),
      }));
      quoteRepo.findOne = jest.fn().mockResolvedValue({
        id: quoteId,
        tenantId,
        quoteNumber: 'QT-2026-0005',
        customerName: 'Harbour Candles LLC',
        status: QuoteStatus.DRAFT,
        items: [],
        subtotalAmount: 0,
        discountAmount: 0,
        taxAmount: 0,
        totalAmount: 0,
        currency: 'AED',
        createdAt: new Date('2026-01-01'),
      });

      await service.getPdf(tenantId, quoteId);

      const doc = (pdfRenderer.render as jest.Mock).mock.calls.at(-1)[0];
      expect(doc.notes).toBeUndefined();
    });

    it('prints the emirate once when it is also the city', async () => {
      orgRepo.findOne = jest.fn().mockResolvedValue({
        id: tenantId,
        name: 'Luxe Box Packaging LLC',
        addressLine1: 'Warehouse 12, Al Quoz Industrial Area 3',
        city: 'Dubai',
        region: 'Dubai',
        country: 'AE',
      });
      quoteRepo.findOne = jest.fn().mockResolvedValue({
        id: quoteId,
        tenantId,
        quoteNumber: 'QT-2026-0002',
        customerName: 'Palm Crescent Hotel',
        status: QuoteStatus.DRAFT,
        items: [],
        subtotalAmount: 0,
        discountAmount: 0,
        taxAmount: 0,
        totalAmount: 0,
        currency: 'AED',
        createdAt: new Date('2026-01-01'),
      });

      await service.getPdf(tenantId, quoteId);

      expect(pdfRenderer.render).toHaveBeenCalledWith(
        expect.objectContaining({
          organization: expect.objectContaining({
            address: 'Warehouse 12, Al Quoz Industrial Area 3, Dubai, AE',
          }),
        }),
        DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
      );
    });

    it('throws NotFoundException if quote does not exist', async () => {
      quoteRepo.findOne = jest.fn().mockResolvedValue(null);

      await expect(service.getPdf(tenantId, 'non-existent-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
