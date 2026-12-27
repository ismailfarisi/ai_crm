import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { DEFAULT_DOCUMENT_TEMPLATE_CONFIG } from '@saas/shared';
import { LedgerService } from '../finance/ledger.service';
import { InvoicesService } from './invoices.service';
import { Invoice, InvoiceStatus } from './entities/invoice.entity';
import { InvoicePayment } from './entities/invoice-payment.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { FinanceService } from '../finance/finance.service';
import { MailService } from '../mail/mail.service';
import { InvoicePdfService } from './invoice-pdf.service';
import { AutomationEventBridgeService } from '../automations/services/automation-event-bridge.service';
import { DocumentTemplatesService } from '../document-templates/document-templates.service';
import { DocumentPdfRendererService } from '../document-templates/document-pdf-renderer.service';

describe('InvoicesService', () => {
  let findEInvoice: jest.Mock;
  let service: InvoicesService;
  let invoiceRepo: jest.Mocked<Partial<Repository<Invoice>>>;
  let paymentRepo: jest.Mocked<Partial<Repository<InvoicePayment>>>;
  let orgRepo: jest.Mocked<Partial<Repository<Organization>>>;
  let financeService: jest.Mocked<Partial<FinanceService>>;
  let mailService: jest.Mocked<Partial<MailService>>;
  let pdfService: jest.Mocked<Partial<InvoicePdfService>>;
  let documentTemplatesService: jest.Mocked<Partial<DocumentTemplatesService>>;
  let pdfRenderer: jest.Mocked<Partial<DocumentPdfRendererService>>;
  let automationEventBridgeService: jest.Mocked<
    Partial<AutomationEventBridgeService>
  >;
  let sequenceValue: number;
  let paymentSum: number;

  const tenantId = '11111111-1111-1111-1111-111111111111';
  const invoiceId = '22222222-2222-2222-2222-222222222222';
  const quoteId = '33333333-3333-3333-3333-333333333333';

  const baseInvoice = (): Invoice => ({
    id: invoiceId,
    tenantId,
    quoteId,
    invoiceNumber: 'INV-2026-0001',
    customerId: null,
    customerName: 'Acme Inc',
    customerEmail: 'billing@acme.com',
    currency: 'USD',
    items: [],
    subtotalAmount: 1000,
    discountAmount: 0,
    taxAmount: 0,
    amount: 1000,
    status: InvoiceStatus.ISSUED,
    paymentTerms: 'net_30',
    dueDate: null,
    notes: null,
    paidAt: null,
    paidAmount: 0,
    paidViaAccountId: null,
    sentAt: null,
    voidedAt: null,
    voidedById: null,
    voidReason: null,
    overdueNotifiedAt: null,
    issuedAt: new Date(),
    salesOrderId: null,
    billingScheduleLineId: null,
    stageLabel: null,
    deliveryNoteId: null,
    taxBreakdown: null,
    creditedAmount: 0,
    refundedAmount: 0,
  });

  beforeEach(() => {
    sequenceValue = 0;
    paymentSum = 0;

    invoiceRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation((dto) => ({ ...dto })),
      save: jest.fn().mockImplementation(async (inv) => inv),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      manager: {
        query: jest.fn().mockImplementation(async () => {
          sequenceValue += 1;
          return [{ current_value: sequenceValue }];
        }),
      } as any,
    };

    const qb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getRawOne: jest
        .fn()
        .mockImplementation(async () => ({ sum: String(paymentSum) })),
    };

    paymentRepo = {
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation((dto) => ({ id: 'pay-1', ...dto })),
      save: jest.fn().mockImplementation(async (p) => p),
      createQueryBuilder: jest.fn().mockReturnValue(qb) as any,
    };

    orgRepo = {
      findOne: jest.fn().mockResolvedValue({ id: tenantId, name: 'Acme Org' }),
    };

    financeService = {
      recordInvoicePayment: jest.fn().mockResolvedValue({} as any),
      reverseInvoicePayment: jest.fn().mockResolvedValue({} as any),
    };

    mailService = {
      sendMail: jest.fn().mockResolvedValue(undefined),
    };

    pdfService = {
      generate: jest.fn().mockResolvedValue(Buffer.from('pdf')),
    };

    automationEventBridgeService = {
      handleCrmEvent: jest.fn().mockResolvedValue([]),
    };

    findEInvoice = jest.fn().mockResolvedValue(null);

    // The service works inside a transaction; route its repositories back to
    // the fakes above, looked up lazily because tests replace them per case.
    const manager = {
      getRepository: (entity: { name: string }) => {
        if (entity.name === 'Invoice') {
          return {
            createQueryBuilder: () => {
              const qb: any = {
                setLock: () => qb,
                where: () => qb,
                andWhere: () => qb,
                getOne: () => invoiceRepo.findOne!({}),
              };
              return qb;
            },
            save: (row: Invoice) => invoiceRepo.save!(row),
          };
        }
        if (entity.name === 'InvoicePayment') return paymentRepo;
        if (entity.name === 'Organization') {
          return {
            findOne: jest.fn().mockResolvedValue({ baseCurrency: 'USD' }),
          };
        }
        if (entity.name === 'JournalEntry') {
          return { findOne: jest.fn().mockResolvedValue(null) };
        }
        if (entity.name === 'EInvoice') return { findOne: findEInvoice };
        return { update: jest.fn() };
      },
    };
    const dataSource = {
      transaction: jest.fn((cb: (m: unknown) => unknown) => cb(manager)),
      getRepository: jest.fn(() => ({
        findOne: jest
          .fn()
          .mockResolvedValue({ id: quoteId, quoteNumber: 'QT-2026-0001' }),
      })),
    };

    documentTemplatesService = {
      resolveForDocumentType: jest.fn().mockResolvedValue({
        id: 'tmpl-inv-1',
        name: 'Standard Invoice Template',
        config: DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
      } as any),
    };
    pdfRenderer = {
      render: jest
        .fn()
        .mockResolvedValue(Buffer.from('%PDF-1.4 mock invoice pdf')),
    };

    service = new InvoicesService(
      invoiceRepo as unknown as Repository<Invoice>,
      paymentRepo as unknown as Repository<InvoicePayment>,
      orgRepo as unknown as Repository<Organization>,
      financeService as unknown as FinanceService,
      mailService as unknown as MailService,
      pdfService as unknown as InvoicePdfService,
      automationEventBridgeService as unknown as AutomationEventBridgeService,
      {} as LedgerService,
      dataSource as unknown as DataSource,
      documentTemplatesService as unknown as DocumentTemplatesService,
      pdfRenderer as unknown as DocumentPdfRendererService,
    );
  });

  describe('recordPayment', () => {
    it('records a partial payment and sets status to PARTIALLY_PAID', async () => {
      invoiceRepo.findOne = jest.fn().mockResolvedValue(baseInvoice());
      paymentSum = 400;

      const result = await service.recordPayment(
        tenantId,
        invoiceId,
        { accountId: 'acc-1', amount: 400 },
        'user-1',
      );

      expect(financeService.recordInvoicePayment).toHaveBeenCalledWith(
        tenantId,
        expect.objectContaining({ invoiceId, accountId: 'acc-1', amount: 400 }),
        expect.anything(),
      );
      expect(result.status).toBe(InvoiceStatus.PARTIALLY_PAID);
      expect(result.paidAmount).toBe(400);
      expect(automationEventBridgeService.handleCrmEvent).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'invoice.partially_paid' }),
      );
    });

    it('records the final payment and flips status to PAID', async () => {
      const invoice = { ...baseInvoice(), paidAmount: 400 };
      invoiceRepo.findOne = jest.fn().mockResolvedValue(invoice);
      paymentSum = 1000;

      const result = await service.recordPayment(
        tenantId,
        invoiceId,
        { accountId: 'acc-1', amount: 600 },
        'user-1',
      );

      expect(result.status).toBe(InvoiceStatus.PAID);
      expect(result.paidAt).toBeTruthy();
      expect(automationEventBridgeService.handleCrmEvent).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'invoice.paid' }),
      );
    });

    it('defaults the amount to the remaining balance when omitted', async () => {
      const invoice = { ...baseInvoice(), paidAmount: 300 };
      invoiceRepo.findOne = jest.fn().mockResolvedValue(invoice);
      paymentSum = 1000;

      await service.recordPayment(
        tenantId,
        invoiceId,
        { accountId: 'acc-1' },
        'user-1',
      );

      expect(financeService.recordInvoicePayment).toHaveBeenCalledWith(
        tenantId,
        expect.objectContaining({ amount: 700 }),
        expect.anything(),
      );
    });

    it('refuses a payment dated before the invoice was issued, and says which date to use', async () => {
      invoiceRepo.findOne = jest.fn().mockResolvedValue({
        ...baseInvoice(),
        invoiceNumber: 'INV-2026-0001',
        issuedAt: new Date('2026-11-20T09:30:00Z'),
      });

      await expect(
        service.recordPayment(
          tenantId,
          invoiceId,
          { accountId: 'acc-1', amount: 400, paidAt: '2026-10-11' },
          'user-1',
        ),
      ).rejects.toThrow(
        'INV-2026-0001 was issued on 2026-11-20, so a payment on it cannot be dated 2026-10-11. Use 2026-11-20 or later.',
      );
      expect(financeService.recordInvoicePayment).not.toHaveBeenCalled();
    });

    it('accepts a payment dated the day the invoice was issued, and posts it on that date', async () => {
      invoiceRepo.findOne = jest.fn().mockResolvedValue({
        ...baseInvoice(),
        issuedAt: new Date('2026-11-20T09:30:00Z'),
      });
      paymentSum = 400;

      await service.recordPayment(
        tenantId,
        invoiceId,
        { accountId: 'acc-1', amount: 400, paidAt: '2026-11-20' },
        'user-1',
      );

      expect(financeService.recordInvoicePayment).toHaveBeenCalledWith(
        tenantId,
        expect.objectContaining({ entryDate: new Date('2026-11-20') }),
        expect.anything(),
      );
    });

    it('rejects a payment exceeding the remaining balance', async () => {
      invoiceRepo.findOne = jest.fn().mockResolvedValue(baseInvoice());

      await expect(
        service.recordPayment(
          tenantId,
          invoiceId,
          { accountId: 'acc-1', amount: 5000 },
          'user-1',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects recording a payment on an already-paid invoice', async () => {
      invoiceRepo.findOne = jest
        .fn()
        .mockResolvedValue({ ...baseInvoice(), status: InvoiceStatus.PAID });

      await expect(
        service.recordPayment(
          tenantId,
          invoiceId,
          { accountId: 'acc-1', amount: 100 },
          'user-1',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects recording a payment on a voided invoice', async () => {
      invoiceRepo.findOne = jest.fn().mockResolvedValue({
        ...baseInvoice(),
        status: InvoiceStatus.CANCELLED,
      });

      await expect(
        service.recordPayment(
          tenantId,
          invoiceId,
          { accountId: 'acc-1', amount: 100 },
          'user-1',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('throws NotFoundException for an unknown invoice', async () => {
      invoiceRepo.findOne = jest.fn().mockResolvedValue(null);

      await expect(
        service.recordPayment(
          tenantId,
          'missing',
          { accountId: 'acc-1', amount: 100 },
          'user-1',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('voidInvoice', () => {
    it.each(['SENT', 'ACCEPTED'])(
      'refuses once its e-invoice is %s: only a credit note undoes it',
      async (status) => {
        invoiceRepo.findOne = jest.fn().mockResolvedValue(baseInvoice());
        findEInvoice.mockResolvedValue({ status });

        await expect(
          service.voidInvoice(tenantId, invoiceId, {}, 'user-1'),
        ).rejects.toThrow(/credit note/);
        expect(invoiceRepo.save).not.toHaveBeenCalled();
      },
    );

    it('reverses every recorded payment and cancels the invoice', async () => {
      invoiceRepo.findOne = jest.fn().mockResolvedValue({
        ...baseInvoice(),
        status: InvoiceStatus.PARTIALLY_PAID,
        paidAmount: 400,
      });
      paymentRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'pay-1',
          invoiceId,
          amount: 300,
          accountId: 'acc-1',
        } as InvoicePayment,
        {
          id: 'pay-2',
          invoiceId,
          amount: 100,
          accountId: 'acc-2',
        } as InvoicePayment,
      ]);

      const result = await service.voidInvoice(
        tenantId,
        invoiceId,
        { reason: 'Issued in error' },
        'user-1',
      );

      expect(financeService.reverseInvoicePayment).toHaveBeenCalledTimes(2);
      expect(financeService.reverseInvoicePayment).toHaveBeenCalledWith(
        tenantId,
        expect.objectContaining({
          paymentId: 'pay-1',
          accountId: 'acc-1',
          amount: 300,
        }),
        expect.anything(),
      );
      expect(financeService.reverseInvoicePayment).toHaveBeenCalledWith(
        tenantId,
        expect.objectContaining({
          paymentId: 'pay-2',
          accountId: 'acc-2',
          amount: 100,
        }),
        expect.anything(),
      );
      expect(result.status).toBe(InvoiceStatus.CANCELLED);
      expect(result.voidedById).toBe('user-1');
      expect(result.voidReason).toBe('Issued in error');
      expect(automationEventBridgeService.handleCrmEvent).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'invoice.voided' }),
      );
    });

    it('skips reversal for payments with no recorded account', async () => {
      invoiceRepo.findOne = jest.fn().mockResolvedValue(baseInvoice());
      paymentRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'pay-1',
          invoiceId,
          amount: 300,
          accountId: null,
        },
      ]);

      await service.voidInvoice(tenantId, invoiceId, {}, 'user-1');

      expect(financeService.reverseInvoicePayment).not.toHaveBeenCalled();
    });

    it('rejects voiding an already-voided invoice', async () => {
      invoiceRepo.findOne = jest.fn().mockResolvedValue({
        ...baseInvoice(),
        status: InvoiceStatus.CANCELLED,
      });

      await expect(
        service.voidInvoice(tenantId, invoiceId, {}, 'user-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('getPdf', () => {
    it('resolves template and calls DocumentPdfRendererService.render()', async () => {
      const invoice = baseInvoice();
      invoiceRepo.findOne = jest.fn().mockResolvedValue(invoice);

      const result = await service.getPdf(tenantId, invoiceId);

      expect(
        documentTemplatesService.resolveForDocumentType,
      ).toHaveBeenCalledWith(tenantId, 'INVOICE');
      expect(pdfRenderer.render).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'INVOICE',
          number: invoice.invoiceNumber,
          party: expect.objectContaining({
            name: invoice.customerName,
            email: invoice.customerEmail,
          }),
        }),
        DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
      );
      expect(result).toEqual({
        buffer: Buffer.from('%PDF-1.4 mock invoice pdf'),
        filename: `${invoice.invoiceNumber}.pdf`,
      });
    });

    it('labels the tax with the rate the lines were taxed at', async () => {
      const invoice = {
        ...baseInvoice(),
        items: [
          {
            id: 'l1',
            type: 'product',
            description: 'Gift box',
            quantity: 100,
            unitPrice: 10,
            taxRate: 5,
            subtotal: 1000,
          },
        ],
        taxAmount: 50,
        amount: 1050,
      };
      invoiceRepo.findOne = jest.fn().mockResolvedValue(invoice);

      await service.getPdf(tenantId, invoiceId);

      expect(pdfRenderer.render).toHaveBeenCalledWith(
        expect.objectContaining({
          totals: expect.objectContaining({
            taxes: [{ rate: 5, label: 'Tax', amount: 50 }],
          }),
        }),
        DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
      );
    });

    it("prints a catalog SKU as the item code but not a template's key", async () => {
      invoiceRepo.findOne = jest.fn().mockResolvedValue({
        ...baseInvoice(),
        items: [
          {
            id: 'l1',
            type: 'product',
            description: 'Rigid gift box (200 × 150 × 80mm)',
            sku: 'rigid-box',
            templateId: 'tmpl-1',
            quantity: 10,
            unitPrice: 9,
            subtotal: 90,
          },
          {
            id: 'l2',
            type: 'product',
            description: 'Ribbon, satin 25mm',
            sku: 'RIB-SAT-25',
            quantity: 10,
            unitPrice: 1,
            subtotal: 10,
          },
        ],
      });

      await service.getPdf(tenantId, invoiceId);

      const doc = (pdfRenderer.render as jest.Mock).mock.calls.at(-1)[0];
      expect(doc.items.map((i: { code?: string }) => i.code)).toEqual([
        undefined,
        'RIB-SAT-25',
      ]);
    });

    it('hands the renderer the credit that explains the balance due', async () => {
      invoiceRepo.findOne = jest.fn().mockResolvedValue({
        ...baseInvoice(),
        amount: 4908.75,
        paidAmount: 2000,
        creditedAmount: 198.18,
        refundedAmount: 100,
      });
      await service.getPdf(tenantId, invoiceId);
      const doc = (pdfRenderer.render as jest.Mock).mock.calls.at(-1)[0];
      expect(doc.totals).toMatchObject({
        total: 4908.75,
        amountPaid: 2000,
        credited: 98.18,
        balanceDue: 2810.57,
      });
    });

    it('falls back to DEFAULT_DOCUMENT_TEMPLATE_CONFIG when no custom template is resolved', async () => {
      const invoice = baseInvoice();
      invoiceRepo.findOne = jest.fn().mockResolvedValue(invoice);
      documentTemplatesService.resolveForDocumentType = jest
        .fn()
        .mockResolvedValue(null);

      const result = await service.getPdf(tenantId, invoiceId);

      expect(pdfRenderer.render).toHaveBeenCalledWith(
        expect.anything(),
        DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
      );
      expect(result.filename).toBe(`${invoice.invoiceNumber}.pdf`);
    });
  });

  describe('sendToCustomer', () => {
    it('renders PDF with active template and emails customer', async () => {
      const invoice = baseInvoice();
      invoiceRepo.findOne = jest.fn().mockResolvedValue(invoice);

      await service.sendToCustomer(tenantId, invoiceId);

      expect(
        documentTemplatesService.resolveForDocumentType,
      ).toHaveBeenCalledWith(tenantId, 'INVOICE');
      expect(pdfRenderer.render).toHaveBeenCalled();
      expect(mailService.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: invoice.customerEmail,
          attachments: [
            expect.objectContaining({
              filename: `${invoice.invoiceNumber}.pdf`,
              content: Buffer.from('%PDF-1.4 mock invoice pdf'),
              contentType: 'application/pdf',
            }),
          ],
        }),
      );
    });

    /**
     * Rendering and mailing take seconds. A payment recorded in that window
     * must survive: writing the stale copy back would reset `paidAmount` and
     * `status`, and let the invoice be paid twice.
     */
    it('only writes sentAt, never the stale invoice it loaded before mailing', async () => {
      const stale = baseInvoice();
      const paidMeanwhile = {
        ...baseInvoice(),
        paidAmount: 1000,
        status: InvoiceStatus.PAID,
        sentAt: new Date(),
      };
      invoiceRepo.findOne = jest
        .fn()
        .mockResolvedValueOnce(stale)
        .mockResolvedValueOnce(stale)
        .mockResolvedValue(paidMeanwhile);
      invoiceRepo.update = jest.fn().mockResolvedValue({ affected: 1 });

      const result = await service.sendToCustomer(tenantId, invoiceId);

      expect(invoiceRepo.save).not.toHaveBeenCalled();
      expect(invoiceRepo.update).toHaveBeenCalledWith(
        { id: invoiceId, tenantId },
        { sentAt: expect.any(Date) },
      );
      expect(result.status).toBe(InvoiceStatus.PAID);
      expect(result.paidAmount).toBe(1000);
    });
  });
});
