import { CustomerStatementService } from './customer-statement.service';
import { PDFDocument } from 'pdf-lib';
import { Repository } from 'typeorm';
import { Customer } from './entities/customer.entity';
import { Invoice } from '../quotes/entities/invoice.entity';
import { InvoicePayment } from '../quotes/entities/invoice-payment.entity';
import { DocumentPdfRendererService } from '../document-templates/document-pdf-renderer.service';
import { DocumentTemplatesService } from '../document-templates/document-templates.service';
import { Organization } from '../organizations/entities/organization.entity';
import { DOCUMENT_TIME_ZONE, universalDocumentDataSchema } from '@saas/shared';
import { BadRequestException, NotFoundException } from '@nestjs/common';

describe('CustomerStatementService', () => {
  let service: CustomerStatementService;
  let mockCustomerRepo: Partial<Repository<Customer>>;
  let mockInvoiceRepo: Partial<Repository<Invoice>>;
  let mockPaymentRepo: Partial<Repository<InvoicePayment>>;
  let mockOrgRepo: Partial<Repository<Organization>>;
  let mockCreditNotes: unknown[];
  let mockRefunds: unknown[];
  let mockRenderer: Partial<DocumentPdfRendererService>;
  let mockTemplatesService: Partial<DocumentTemplatesService>;

  beforeEach(() => {
    mockCustomerRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'cust-1',
        name: 'Acme Industries',
        companyName: 'Acme Industries',
        email: 'billing@acme.com',
        phone: '+1 555 1234',
        tenantId: 'org-1',
        currency: 'USD',
      }),
    };
    mockOrgRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'org-1',
        name: 'Northwind',
        email: 'accounts@northwind.com',
        phone: '+1 800 1234',
        addressLine1: '123 Market St',
        city: 'Metropolis',
        country: 'US',
      }),
    };
    mockCreditNotes = [];
    mockRefunds = [];
    mockInvoiceRepo = {
      manager: {
        getRepository: (entity: { name: string }) => ({
          find: jest
            .fn()
            .mockImplementation(async () =>
              entity.name === 'CreditNote' ? mockCreditNotes : mockRefunds,
            ),
        }),
      } as any,
      find: jest.fn().mockResolvedValue([
        {
          id: 'inv-1',
          invoiceNumber: 'INV-2026-0001',
          amount: 1000,
          currency: 'USD',
          issuedAt: new Date('2026-09-10'),
          dueDate: new Date('2026-10-10'),
        },
      ]),
    };
    mockPaymentRepo = {
      find: jest.fn().mockResolvedValue([
        {
          id: 'pay-1',
          invoiceId: 'inv-1',
          amount: 400,
          paidAt: new Date('2026-09-15'),
          notes: 'WIRE-9921',
        },
      ]),
    };
    mockRenderer = {
      render: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.4 test buffer')),
    };
    mockTemplatesService = {
      resolveForDocumentType: jest.fn().mockResolvedValue(null),
    };

    service = new CustomerStatementService(
      mockCustomerRepo as any,
      mockInvoiceRepo as any,
      mockPaymentRepo as any,
      mockOrgRepo as any,
      mockRenderer as any,
      mockTemplatesService as any,
    );
  });

  describe('generateStatementData', () => {
    it('should compute opening balance, transaction ledger, and closing balance', async () => {
      const data = await service.generateStatementData(
        'org-1',
        'cust-1',
        new Date('2026-09-01'),
        new Date('2026-09-30'),
      );

      expect(data.type).toBe('STATEMENT');
      expect(data.party.name).toBe('Acme Industries');
      expect(data.statementSummary).toBeDefined();
      expect(data.statementSummary?.openingBalance).toBe(0);
      expect(data.statementSummary?.closingBalance).toBe(600); // 1000 invoice - 400 payment
      // A ledger of its own, not the quote's item table.
      expect(data.items).toEqual([]);
      expect(data.statementLines).toEqual([
        {
          date: new Date('2026-09-10'),
          document: 'Invoice INV-2026-0001',
          documentAr: 'فاتورة INV-2026-0001',
          reference: 'Due 10 Oct 2026',
          debit: 1000,
          credit: undefined,
          balance: 1000,
        },
        {
          date: new Date('2026-09-15'),
          document: 'Payment received',
          documentAr: 'دفعة مستلمة',
          reference: 'WIRE-9921 · INV-2026-0001',
          debit: undefined,
          credit: 400,
          balance: 600,
        },
      ]);
      expect(data.totals.total).toBe(600);
      expect(data.totals.balanceDue).toBe(600);

      // Validate against shared schema
      const parseResult = universalDocumentDataSchema.safeParse(data);
      expect(parseResult.success).toBe(true);
    });

    it('should calculate opening balance from transactions before the from date', async () => {
      // Prior invoice (500) and prior payment (200) -> opening balance 300
      mockInvoiceRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'inv-prior',
          invoiceNumber: 'INV-2026-0000',
          amount: 500,
          currency: 'USD',
          issuedAt: new Date('2026-08-15'),
          dueDate: new Date('2026-08-30'),
        },
        {
          id: 'inv-current',
          invoiceNumber: 'INV-2026-0001',
          amount: 1000,
          currency: 'USD',
          issuedAt: new Date('2026-09-10'),
          dueDate: new Date('2026-10-10'),
        },
      ]);

      mockPaymentRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'pay-prior',
          invoiceId: 'inv-prior',
          amount: 200,
          paidAt: new Date('2026-08-20'),
          notes: 'WIRE-8800',
        },
        {
          id: 'pay-current',
          invoiceId: 'inv-current',
          amount: 400,
          paidAt: new Date('2026-09-15'),
          notes: 'WIRE-9921',
        },
      ]);

      const data = await service.generateStatementData(
        'org-1',
        'cust-1',
        new Date('2026-09-01'),
        new Date('2026-09-30'),
      );

      expect(data.statementSummary?.openingBalance).toBe(300); // 500 - 200
      expect(data.statementSummary?.closingBalance).toBe(900); // 300 + 1000 - 400
      // Only current period transactions, running on from the opening balance
      expect(data.statementLines?.map((l) => l.balance)).toEqual([1300, 900]);
    });

    it('should calculate aging breakdown for open balances as of the statement end date', async () => {
      const asOf = new Date('2026-09-30');
      mockInvoiceRepo.find = jest.fn().mockResolvedValue([
        // Current: due after asOf
        {
          id: 'inv-curr',
          invoiceNumber: 'INV-CURR',
          amount: 100,
          currency: 'USD',
          issuedAt: new Date('2026-09-20'),
          dueDate: new Date('2026-10-20'),
        },
        // 1-30 days overdue: due 2026-09-15 (15 days overdue)
        {
          id: 'inv-d30',
          invoiceNumber: 'INV-D30',
          amount: 200,
          currency: 'USD',
          issuedAt: new Date('2026-08-15'),
          dueDate: new Date('2026-09-15'),
        },
        // 31-60 days overdue: due 2026-08-15 (46 days overdue)
        {
          id: 'inv-d60',
          invoiceNumber: 'INV-D60',
          amount: 300,
          currency: 'USD',
          issuedAt: new Date('2026-07-15'),
          dueDate: new Date('2026-08-15'),
        },
        // 61-90 days overdue: due 2026-07-15 (77 days overdue)
        {
          id: 'inv-d90',
          invoiceNumber: 'INV-D90',
          amount: 400,
          currency: 'USD',
          issuedAt: new Date('2026-06-15'),
          dueDate: new Date('2026-07-15'),
        },
        // 90+ days overdue: due 2026-05-15 (138 days overdue)
        {
          id: 'inv-d90p',
          invoiceNumber: 'INV-D90P',
          amount: 500,
          currency: 'USD',
          issuedAt: new Date('2026-04-15'),
          dueDate: new Date('2026-05-15'),
        },
      ]);
      mockPaymentRepo.find = jest.fn().mockResolvedValue([]);

      const data = await service.generateStatementData(
        'org-1',
        'cust-1',
        new Date('2026-09-01'),
        asOf,
      );

      const aging = data.statementSummary?.aging;
      expect(aging?.current).toBe(100);
      expect(aging?.days30).toBe(200);
      expect(aging?.days60).toBe(300);
      expect(aging?.days90).toBe(400);
      expect(aging?.days90Plus).toBe(500);
    });

    it('should not leak future payments into historical aging calculation', async () => {
      // Invoice created in June for $1,000, due 2026-07-01.
      // In DB, inv.paidAmount is 1,000 because it was paid in August.
      mockInvoiceRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'inv-june',
          invoiceNumber: 'INV-JUNE',
          amount: 1000,
          paidAmount: 1000,
          currency: 'USD',
          issuedAt: new Date('2026-06-15'),
          dueDate: new Date('2026-07-01'),
        },
      ]);

      // Payment was posted on August 15 (after statement end date June 30)
      mockPaymentRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'pay-future',
          invoiceId: 'inv-june',
          amount: 1000,
          paidAt: new Date('2026-08-15'),
          notes: 'Full payment in August',
        },
      ]);

      // Generating statement as of June 30
      const data = await service.generateStatementData(
        'org-1',
        'cust-1',
        new Date('2026-06-01'),
        new Date('2026-06-30'),
      );

      // As of June 30, payment has not occurred, so $1,000 is still outstanding
      const aging = data.statementSummary?.aging;
      expect(aging?.current).toBe(1000);
      expect(data.totals.balanceDue).toBe(1000);
    });

    it('is in the currency invoiced in, not the one on the customer', async () => {
      // The customer record says USD.
      mockInvoiceRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'inv-1',
          invoiceNumber: 'INV-2026-0001',
          amount: 1000,
          currency: 'AED',
          status: 'ISSUED',
          issuedAt: new Date('2026-06-05'),
          dueDate: new Date('2026-07-05'),
        },
      ]);
      mockPaymentRepo.find = jest.fn().mockResolvedValue([]);
      const data = await service.generateStatementData(
        'org-1',
        'cust-1',
        new Date('2026-06-01'),
        new Date('2026-06-30'),
      );
      expect(data.currency).toBe('AED');
    });

    it('counts credit notes and refunds the way the receivables ageing does', async () => {
      mockInvoiceRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'inv-1',
          invoiceNumber: 'INV-2026-0001',
          amount: 10000,
          paidAmount: 0,
          creditedAmount: 105,
          refundedAmount: 50,
          currency: 'AED',
          status: 'ISSUED',
          issuedAt: new Date('2026-08-01'),
          dueDate: new Date('2026-08-31'),
        },
      ]);
      mockPaymentRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'p',
          invoiceId: 'inv-1',
          amount: 180,
          paidAt: new Date('2026-08-05'),
        },
      ]);
      mockCreditNotes = [
        {
          invoiceId: 'inv-1',
          creditNoteNumber: 'CN-2026-0001',
          totalAmount: 105,
          issuedAt: new Date('2026-09-05'),
        },
      ];
      mockRefunds = [
        { invoiceId: 'inv-1', amount: 50, refundedAt: new Date('2026-09-06') },
      ];

      const data = await service.generateStatementData(
        'org-1',
        'cust-1',
        new Date('2026-09-01'),
        new Date('2026-09-30'),
      );

      // 10,000 − 180 paid − 105 credited + 50 refunded
      expect(data.statementSummary?.openingBalance).toBe(9820);
      expect(data.statementSummary?.closingBalance).toBe(9765);
      expect(data.statementSummary?.aging?.days30).toBe(9765);
      expect(
        data.statementLines?.map((l) => [
          l.document,
          l.reference,
          l.debit ?? -l.credit!,
          l.balance,
        ]),
      ).toEqual([
        ['Credit note CN-2026-0001', 'INV-2026-0001', -105, 9715],
        ['Refund paid to you', 'INV-2026-0001', 50, 9765],
      ]);
    });

    it('names a payment without notes or reference by the invoice it paid', async () => {
      mockInvoiceRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'inv-1',
          invoiceNumber: 'INV-1',
          amount: 500,
          currency: 'USD',
          issuedAt: new Date('2026-09-10'),
          dueDate: new Date('2026-10-10'),
        },
      ]);
      mockPaymentRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'pay-no-notes',
          invoiceId: 'inv-1',
          amount: 250,
          paidAt: new Date('2026-09-15'),
          notes: null,
        },
      ]);

      const data = await service.generateStatementData(
        'org-1',
        'cust-1',
        new Date('2026-09-01'),
        new Date('2026-09-30'),
      );

      expect(data.statementLines?.[1]).toMatchObject({
        document: 'Payment received',
        reference: 'INV-1',
        credit: 250,
        balance: 250,
      });
    });

    it('lists an invoice before the payment against it on the same day, even when the payment was keyed earlier', async () => {
      mockInvoiceRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'inv-1',
          invoiceNumber: 'INV-2026-0007',
          amount: 1050,
          currency: 'AED',
          stageLabel: 'Deposit',
          // Issued in the afternoon; the deposit was recorded that morning.
          issuedAt: new Date('2026-09-10T11:00:00Z'),
          dueDate: new Date('2026-09-10T11:00:00Z'),
        },
      ]);
      mockPaymentRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'pay-1',
          invoiceId: 'inv-1',
          amount: 1050,
          paidAt: new Date('2026-09-10T05:00:00Z'),
          notes: 'TT-1',
        },
      ]);

      const data = await service.generateStatementData(
        'org-1',
        'cust-1',
        '2026-09-01',
        '2026-09-30',
      );

      expect(data.statementLines?.map((l) => [l.document, l.balance])).toEqual([
        ['Invoice INV-2026-0007', 1050],
        ['Payment received', 0],
      ]);
      expect(data.statementLines?.[0].reference).toBe(
        'Deposit · Due 10 Sept 2026',
      );
      expect(data.notes).toBeUndefined();
    });

    it('should throw BadRequestException if dates are invalid or from > to', async () => {
      await expect(
        service.generateStatementData(
          'org-1',
          'cust-1',
          'not-a-date',
          new Date('2026-09-30'),
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.generateStatementData(
          'org-1',
          'cust-1',
          new Date('2026-09-01'),
          'not-a-date',
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.generateStatementData(
          'org-1',
          'cust-1',
          new Date('2026-10-01'),
          new Date('2026-09-01'),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should parse string dates and print the period on the days asked for', async () => {
      const data = await service.generateStatementData(
        'org-1',
        'cust-1',
        '2026-09-01',
        '2026-09-30',
      );

      // The period runs to the end of the UTC day, but the PDF prints dates in
      // Dubai time, where 23:59Z on the 30th is already 1 October.
      const inDubai = (d: unknown) =>
        (d as Date).toLocaleDateString('en-CA', {
          timeZone: DOCUMENT_TIME_ZONE,
        });
      expect(inDubai(data.statementSummary?.periodFrom)).toBe('2026-09-01');
      expect(inDubai(data.statementSummary?.periodTo)).toBe('2026-09-30');
      expect(inDubai(data.issuedAt)).toBe('2026-09-30');
    });

    it('still counts a payment made late on the last day of the period', async () => {
      const lateOnTheDay = new Date('2026-09-30T22:30:00.000Z');
      mockPaymentRepo.find = jest
        .fn()
        .mockResolvedValue([
          { id: 'late', invoiceId: 'inv-1', amount: 100, paidAt: lateOnTheDay },
        ]);

      const data = await service.generateStatementData(
        'org-1',
        'cust-1',
        '2026-09-01',
        '2026-09-30',
      );

      expect(data.totals.amountPaid).toBe(100);
    });

    it('should throw NotFoundException if customer does not exist', async () => {
      mockCustomerRepo.findOne = jest.fn().mockResolvedValue(null);

      await expect(
        service.generateStatementData(
          'org-1',
          'non-existent',
          new Date('2026-09-01'),
          new Date('2026-09-30'),
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('should short-circuit payments lookup when customer has no invoices', async () => {
      mockInvoiceRepo.find = jest.fn().mockResolvedValue([]);
      mockPaymentRepo.find = jest.fn();

      const data = await service.generateStatementData(
        'org-1',
        'cust-1',
        new Date('2026-09-01'),
        new Date('2026-09-30'),
      );

      expect(mockPaymentRepo.find).not.toHaveBeenCalled();
      expect(data.statementSummary?.openingBalance).toBe(0);
      expect(data.statementSummary?.closingBalance).toBe(0);
      expect(data.items).toEqual([]);
    });
  });

  describe('getStatementPdf', () => {
    it('should render PDF via DocumentPdfRendererService', async () => {
      const result = await service.getStatementPdf(
        'org-1',
        'cust-1',
        new Date('2026-09-01'),
        new Date('2026-09-30'),
      );

      expect(result.buffer).toBeInstanceOf(Buffer);
      expect(result.filename).toContain('Statement-Acme_Industries');
      expect(result.filename.endsWith('.pdf')).toBe(true);
      expect(mockRenderer.render).toHaveBeenCalled();
    });

    it('should resolve template and pass template config to renderer', async () => {
      mockTemplatesService.resolveForDocumentType = jest
        .fn()
        .mockResolvedValue({
          id: 'tpl-stmt-1',
          config: { primaryColor: '#2563eb', showWatermark: false },
        });

      await service.getStatementPdf(
        'org-1',
        'cust-1',
        new Date('2026-09-01'),
        new Date('2026-09-30'),
      );

      expect(mockTemplatesService.resolveForDocumentType).toHaveBeenCalledWith(
        'org-1',
        'STATEMENT',
      );
      expect(mockRenderer.render).toHaveBeenCalledWith(expect.any(Object), {
        primaryColor: '#2563eb',
        showWatermark: false,
      });
    });

    it('should render successfully when templatesService is not provided', async () => {
      const serviceWithoutTemplates = new CustomerStatementService(
        mockCustomerRepo as any,
        mockInvoiceRepo as any,
        mockPaymentRepo as any,
        mockOrgRepo as any,
        mockRenderer as any,
      );

      const result = await serviceWithoutTemplates.getStatementPdf(
        'org-1',
        'cust-1',
        new Date('2026-09-01'),
        new Date('2026-09-30'),
      );

      expect(result.buffer).toBeInstanceOf(Buffer);
      expect(mockRenderer.render).toHaveBeenCalledWith(
        expect.any(Object),
        undefined,
      );
    });
  });

  describe('a customer invoiced in several currencies', () => {
    const invoice = (id: string, currency: string, amount: number) => ({
      id,
      invoiceNumber: id.toUpperCase(),
      amount,
      currency,
      issuedAt: new Date('2026-09-10'),
      dueDate: new Date('2026-09-20'),
    });
    const from = new Date('2026-09-01');
    const to = new Date('2026-09-30');

    beforeEach(async () => {
      mockInvoiceRepo.find = jest.fn().mockResolvedValue([
        invoice('inv-aed', 'AED', 1000),
        invoice('inv-usd', 'USD', 200),
        {
          ...invoice('inv-old', 'EUR', 50),
          issuedAt: new Date('2025-01-10'),
        },
      ]);
      mockPaymentRepo.find = jest.fn().mockResolvedValue([
        {
          id: 'p1',
          invoiceId: 'inv-aed',
          amount: 400,
          paidAt: new Date('2026-09-15'),
        },
        {
          id: 'p2',
          invoiceId: 'inv-old',
          amount: 50,
          paidAt: new Date('2025-02-01'),
        },
      ]);
      const page = await PDFDocument.create();
      page.addPage();
      const bytes = Buffer.from(await page.save());
      mockRenderer.render = jest.fn().mockResolvedValue(bytes);
    });

    it('keeps each currency to its own lines, balance and ageing', async () => {
      const aed = await service.generateStatementData(
        'org-1',
        'cust-1',
        from,
        to,
        'AED',
      );
      const usd = await service.generateStatementData(
        'org-1',
        'cust-1',
        from,
        to,
        'USD',
      );
      expect(aed.currency).toBe('AED');
      expect(aed.statementSummary?.closingBalance).toBe(600);
      expect(aed.statementSummary?.aging.days30).toBe(600);
      expect(aed.statementLines).toHaveLength(2);
      expect(usd.currency).toBe('USD');
      expect(usd.statementSummary?.closingBalance).toBe(200);
      expect(usd.statementLines).toHaveLength(1);
      expect(usd.number).not.toBe(aed.number);
    });

    it('refuses to add them up when no currency is named', async () => {
      await expect(
        service.generateStatementData('org-1', 'cust-1', from, to),
      ).rejects.toThrow(/AED, EUR, USD/);
    });

    it('puts one statement per currency in the PDF, leaving out settled old ones', async () => {
      const { buffer } = await service.getStatementPdf(
        'org-1',
        'cust-1',
        from,
        to,
      );
      const printed = (mockRenderer.render as jest.Mock).mock.calls.map(
        ([data]) => data.currency,
      );
      // The customer's own currency first.
      expect(printed).toEqual(['USD', 'AED']);
      expect((await PDFDocument.load(buffer)).getPageCount()).toBe(2);
    });
  });
});
