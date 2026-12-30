import { FileInterceptor } from '@nestjs/platform-express';
import type { UploadedFileLike } from '../storage/storage.types';
import {
  Body,
  ForbiddenException,
  UploadedFile,
  UseInterceptors,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  type BillingStage,
  CreateQuotePayload,
  MarkInvoicePaidPayload,
  PERMISSIONS,
  type QuoteCostCheck,
  type QuoteRecostMode,
  QuoteCreatedBy as SharedQuoteCreatedBy,
  QuoteLineItem,
  QuoteStatus as SharedQuoteStatus,
  RecordInvoicePaymentPayload,
  type SalesTaxPreviewDto,
  stripLineCosts,
  stripTotalsCosts,
  markQuoteAcceptedSchema,
  type MarkQuoteAcceptedPayload,
  sendQuoteSchema,
  type SendQuotePayload,
  UpdateQuotePayload,
  VoidInvoicePayload,
} from '@saas/shared';
import { CurrentUser, RequirePermissions } from '@/common/decorators';
import { z } from 'zod';
import { QuoteCostCheckService } from './quote-cost-check.service';
import { zodBody, zodQuery } from '@/common/pipes/zod-validation.pipe';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { QuotesService } from './quotes.service';
import { QuoteAcceptanceService } from './quote-acceptance.service';
import { InvoicesService } from './invoices.service';
import { Quote } from './entities/quote.entity';
import { Invoice } from './entities/invoice.entity';
import { InvoicePayment } from './entities/invoice-payment.entity';

export class CreateQuoteDto implements CreateQuotePayload {
  title: string;
  quoteNumber?: string;
  customerId?: string | null;
  customerName?: string;
  customerEmail?: string | null;
  validUntil?: string | null;
  paymentTerms?: string;
  leadTime?: string | null;
  currency?: string;
  items: QuoteLineItem[];
  subtotalAmount?: number;
  discountAmount?: number;
  taxAmount?: number;
  totalAmount?: number;
  termsAndConditions?: string | null;
  notes?: string | null;
  prompt?: string | null;
  createdBy?: SharedQuoteCreatedBy;
  billingSchedule?: BillingStage[] | null;
}

export class UpdateQuoteDto implements UpdateQuotePayload {
  corrections?: UpdateQuotePayload['corrections'];
  title?: string;
  quoteNumber?: string;
  customerId?: string | null;
  customerName?: string;
  customerEmail?: string | null;
  validUntil?: string | null;
  paymentTerms?: string;
  leadTime?: string | null;
  currency?: string;
  items?: QuoteLineItem[];
  subtotalAmount?: number;
  discountAmount?: number;
  taxAmount?: number;
  totalAmount?: number;
  termsAndConditions?: string | null;
  notes?: string | null;
  prompt?: string | null;
  createdBy?: SharedQuoteCreatedBy;
  status?: SharedQuoteStatus;
  billingSchedule?: BillingStage[] | null;
}

export class SignalQuoteDto {
  action: 'APPROVE' | 'REJECT' | 'OVERRIDE';
  payload?: any;
}

export class MarkInvoicePaidDto implements MarkInvoicePaidPayload {
  accountId: string;
  paidAmount?: number;
  paidAt?: string;
  notes?: string;
}

export class RecordInvoicePaymentDto implements RecordInvoicePaymentPayload {
  accountId: string;
  amount?: number;
  paidAt?: string;
  notes?: string;
}

export class VoidInvoiceDto implements VoidInvoicePayload {
  reason?: string;
}

const recostSchema = z.object({
  mode: z.enum(['COSTS', 'COSTS_AND_PRICES']),
});

const salesTaxQuerySchema = z.object({
  customerId: z.uuid().optional(),
  /** Comma-separated. */
  catalogItemIds: z
    .string()
    .default('')
    .transform((value) => value.split(',').filter(Boolean))
    .pipe(z.array(z.uuid()).max(100)),
});
type SalesTaxQuery = z.output<typeof salesTaxQuerySchema>;

const currencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Enter a 3-letter currency code');
const currencyFactorQuerySchema = z.object({
  from: currencyCode,
  to: currencyCode,
});
type CurrencyFactorQuery = z.output<typeof currencyFactorQuerySchema>;

@ApiTags('quotes')
@Controller()
export class QuotesController {
  constructor(
    private readonly quotesService: QuotesService,
    private readonly invoicesService: InvoicesService,
    private readonly acceptance: QuoteAcceptanceService,
    private readonly costChecks: QuoteCostCheckService,
  ) {}

  @Get('quotes/cost-changes')
  @RequirePermissions(PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_VIEW_COST)
  @ApiOperation({
    summary: 'Open quotes priced on costs that have since moved',
    description:
      'Compares each open quote (not accepted, not replaced) with what its lines cost at today’s catalog. Changes nothing.',
  })
  costChanges(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<QuoteCostCheck[]> {
    return this.costChecks.openQuotesWithMovedCosts(user.organizationId);
  }

  @Get('quotes/:id/cost-check')
  @RequirePermissions(PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_VIEW_COST)
  @ApiOperation({ summary: 'How far a quote’s costs are from today’s catalog' })
  costCheck(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<QuoteCostCheck> {
    return this.costChecks.check(user.organizationId, id);
  }

  @Post('quotes/:id/recost')
  @RequirePermissions(PERMISSIONS.QUOTE_UPDATE, PERMISSIONS.QUOTE_VIEW_COST)
  @ApiOperation({
    summary: 'Re-cost an open quote at today’s catalog',
    description:
      'COSTS updates only the cost behind each line. COSTS_AND_PRICES also re-prices template lines; not allowed on an approved quote. Accepted quotes keep their costs.',
  })
  recost(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(recostSchema)) body: { mode: QuoteRecostMode },
  ): Promise<Quote> {
    return this.costChecks.recost(user.organizationId, id, body.mode, user.id);
  }

  @Get('quotes/sales-tax')
  @RequirePermissions(PERMISSIONS.QUOTE_READ)
  @ApiOperation({
    summary: 'The tax a save will put on a quote’s lines',
    description:
      'From the customer’s address and the tax rules, or the catalog item’s own code. Null where nothing decides and the rate is chosen by hand.',
  })
  salesTax(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(salesTaxQuerySchema)) query: SalesTaxQuery,
  ): Promise<SalesTaxPreviewDto> {
    return this.quotesService.salesTaxFor(
      user.organizationId,
      query.customerId ?? null,
      query.catalogItemIds,
    );
  }

  @Get('quotes/currency-factor')
  @RequirePermissions(PERMISSIONS.QUOTE_READ)
  @ApiOperation({
    summary: 'What one unit of a currency is worth in another today',
    description: 'Used to restate a quote’s prices when its currency changes.',
  })
  async currencyFactor(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(currencyFactorQuerySchema)) query: CurrencyFactorQuery,
  ): Promise<{ factor: number }> {
    return {
      factor: await this.quotesService.currencyFactor(
        user.organizationId,
        query.from,
        query.to,
      ),
    };
  }

  @Get('quotes/next-number')
  @RequirePermissions(PERMISSIONS.QUOTE_READ)
  @ApiOperation({
    summary: 'Preview next quote number',
    description:
      'Previews the next sequential quote number for tenant without allocating it',
  })
  async getNextQuoteNumber(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<{ nextNumber: string }> {
    const nextNumber = await this.quotesService.peekNextQuoteNumber(
      user.organizationId,
    );
    return { nextNumber };
  }

  @Post('quotes/read-enquiry')
  @RequirePermissions(PERMISSIONS.QUOTE_CREATE, PERMISSIONS.AI_USE)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 },
    }),
  )
  readEnquiry(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file?: UploadedFileLike,
  ) {
    return this.quotesService.readEnquiry(user.organizationId, user.id, file);
  }

  @Post('quotes')
  @RequirePermissions(PERMISSIONS.QUOTE_CREATE)
  @ApiOperation({
    summary: 'Create quote',
    description: 'Creates quote using authenticated user tenant ID',
  })
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateQuoteDto,
  ): Promise<Quote> {
    return withCostsFor(
      user,
      await this.quotesService.createQuote(user.organizationId, dto, {
        canSeeCost: canSeeCost(user),
        draftFromPrompt: true,
      }),
    );
  }

  @Get('quotes')
  @RequirePermissions(PERMISSIONS.QUOTE_READ)
  @ApiOperation({
    summary: 'List quotes',
    description: 'List quotes for tenant',
  })
  async findAllQuotes(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Quote[]> {
    const quotes = await this.quotesService.findAllQuotes(user.organizationId);
    return quotes.map((quote) => withCostsFor(user, quote));
  }

  @Get('quotes/dashboard')
  @RequirePermissions(PERMISSIONS.QUOTE_READ)
  dashboardQuotes(@CurrentUser() user: AuthenticatedUser) {
    return this.quotesService.dashboardQuotes(user.organizationId);
  }

  @Get('quotes/:id')
  @RequirePermissions(PERMISSIONS.QUOTE_READ)
  @ApiOperation({
    summary: 'Get quote',
    description: 'Get single quote by ID',
  })
  async findQuoteById(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<Quote> {
    return withCostsFor(
      user,
      await this.quotesService.findQuoteById(user.organizationId, id),
    );
  }

  @Patch('quotes/:id')
  @RequirePermissions(PERMISSIONS.QUOTE_UPDATE)
  @ApiOperation({
    summary: 'Update quote',
    description: 'Updates quote fields and recalculates totals',
  })
  async updateQuote(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateQuoteDto,
  ): Promise<Quote> {
    if (
      dto.corrections !== undefined &&
      !user.permissions.includes(PERMISSIONS.QUOTE_READ)
    ) {
      throw new ForbiddenException();
    }
    return withCostsFor(
      user,
      await this.quotesService.updateQuote(
        user.organizationId,
        id,
        dto,
        user.id,
        {
          canSeeCost: canSeeCost(user),
        },
      ),
    );
  }

  @Post('quotes/:id/signal')
  @RequirePermissions(PERMISSIONS.QUOTE_APPROVE)
  @ApiOperation({
    summary: 'Send signal',
    description: 'Send signal to quote workflow',
  })
  async sendSignal(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SignalQuoteDto,
  ): Promise<Quote> {
    return withCostsFor(
      user,
      await this.quotesService.sendSignal(
        user.organizationId,
        id,
        dto.action,
        dto.payload,
        user.id,
      ),
    );
  }

  @Post('quotes/:id/acceptance-link')
  @RequirePermissions(PERMISSIONS.QUOTE_UPDATE)
  @ApiOperation({
    summary: 'Create a customer acceptance link',
    description:
      'Issues a single link the customer can open without an account to review and accept the quote. Any earlier link stops working.',
  })
  async createAcceptanceLink(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ url: string; expiresAt: string }> {
    return this.acceptance.createLink(user.organizationId, id);
  }

  @Post('quotes/:id/send')
  @RequirePermissions(PERMISSIONS.QUOTE_UPDATE)
  @ApiOperation({
    summary: 'Email the quote to the customer',
    description:
      'Issues an acceptance link and emails it, with an optional covering note. Defaults to the address on the quote. Any earlier link stops working, exactly as issuing one by hand does.',
  })
  async sendQuoteToCustomer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(sendQuoteSchema)) input: SendQuotePayload,
  ): Promise<{ sentTo: string; url: string; expiresAt: string }> {
    return this.acceptance.sendToCustomer(user.organizationId, id, input);
  }

  @Post('quotes/:id/mark-accepted')
  @RequirePermissions(PERMISSIONS.QUOTE_UPDATE)
  @ApiOperation({
    summary: 'Record that the customer accepted',
    description:
      'For a customer who said yes some other way — a signed PDF, a purchase order, a phone call. Only an approved quote can be accepted, and accepting raises its sales order, exactly as accepting through the link does.',
  })
  async markQuoteAccepted(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(markQuoteAcceptedSchema)) input: MarkQuoteAcceptedPayload,
  ): Promise<Quote> {
    return withCostsFor(
      user,
      await this.acceptance.markAccepted(user.organizationId, id, input.name),
    );
  }

  @Post('quotes/:id/revise')
  @RequirePermissions(PERMISSIONS.QUOTE_CREATE)
  @ApiOperation({
    summary: 'Revise a quote',
    description:
      'Creates the next version as a draft and marks this one superseded. Refused once the quote has a sales order, which it gets when the customer accepts.',
  })
  async reviseQuote(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<Quote> {
    return withCostsFor(
      user,
      await this.quotesService.reviseQuote(user.organizationId, id),
    );
  }

  @Get('quotes/:id/guardrails')
  @RequirePermissions(PERMISSIONS.QUOTE_READ)
  @ApiOperation({
    summary: 'Preview the commercial checks on a quote',
    description:
      'Re-costs the quote from the catalog and returns anything that would block approval, so the editor can warn before the button is pressed',
  })
  async evaluateQuote(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const result = await this.quotesService.evaluateQuote(
      user.organizationId,
      id,
    );
    if (canSeeCost(user)) return result;
    return {
      totals: stripTotalsCosts(result.totals),
      violations: result.violations.map((violation) =>
        violation.code === 'MARGIN_BELOW_FLOOR' ||
        violation.code === 'LINE_BELOW_COST'
          ? {
              ...violation,
              message:
                violation.code === 'LINE_BELOW_COST'
                  ? 'A line is priced below what it costs. Someone who can see costs needs to approve it.'
                  : 'The margin is below the floor. Someone who can see costs needs to approve it.',
              actual: 0,
              limit: 0,
            }
          : violation,
      ),
    };
  }

  @Get('invoices')
  @RequirePermissions(PERMISSIONS.INVOICE_READ)
  @ApiOperation({
    summary: 'List invoices',
    description: 'List invoices for tenant',
  })
  async findAllInvoices(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Invoice[]> {
    return this.quotesService.findAllInvoices(user.organizationId);
  }

  @Get('invoices/dashboard')
  @RequirePermissions(PERMISSIONS.INVOICE_READ)
  dashboardInvoices(@CurrentUser() user: AuthenticatedUser) {
    return this.quotesService.dashboardInvoices(user.organizationId);
  }

  @Get('invoices/:id')
  @RequirePermissions(PERMISSIONS.INVOICE_READ)
  @ApiOperation({
    summary: 'Get invoice',
    description: 'Get single invoice by ID',
  })
  async findInvoiceById(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<Invoice> {
    return this.invoicesService.findById(user.organizationId, id);
  }

  @Patch('invoices/:id/mark-paid')
  @RequirePermissions(PERMISSIONS.INVOICE_MANAGE)
  @ApiOperation({
    summary: 'Mark invoice paid (deprecated)',
    deprecated: true,
    description: 'Deprecated — use POST /invoices/:id/payments',
  })
  async markInvoicePaid(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MarkInvoicePaidDto,
  ): Promise<Invoice> {
    return this.invoicesService.markPaid(user.organizationId, id, dto, user.id);
  }

  @Post('invoices/:id/payments')
  @RequirePermissions(PERMISSIONS.INVOICE_MANAGE)
  @ApiOperation({
    summary: 'Record invoice payment',
    description: 'Records a full or partial payment against a finance account',
  })
  async recordInvoicePayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RecordInvoicePaymentDto,
  ): Promise<Invoice> {
    return this.invoicesService.recordPayment(
      user.organizationId,
      id,
      dto,
      user.id,
    );
  }

  @Get('invoices/:id/payments')
  @RequirePermissions(PERMISSIONS.INVOICE_READ)
  @ApiOperation({
    summary: 'List invoice payments',
    description: 'Lists the payment history recorded against an invoice',
  })
  async findInvoicePayments(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<InvoicePayment[]> {
    return this.invoicesService.findPayments(user.organizationId, id);
  }

  @Post('invoices/:id/void')
  @RequirePermissions(PERMISSIONS.INVOICE_MANAGE)
  @ApiOperation({
    summary: 'Void invoice',
    description:
      'Cancels an invoice, automatically reversing any recorded payments',
  })
  async voidInvoice(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VoidInvoiceDto,
  ): Promise<Invoice> {
    return this.invoicesService.voidInvoice(
      user.organizationId,
      id,
      dto,
      user.id,
    );
  }

  @Post('invoices/:id/send')
  @RequirePermissions(PERMISSIONS.INVOICE_MANAGE)
  @ApiOperation({
    summary: 'Send invoice',
    description: 'Emails the invoice PDF to the customer',
  })
  async sendInvoice(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<Invoice> {
    return this.invoicesService.sendToCustomer(user.organizationId, id);
  }

  @Get('quotes/:id/pdf')
  @RequirePermissions(PERMISSIONS.QUOTE_READ)
  @ApiOperation({
    summary: 'Download quote PDF',
    description: 'Returns the quote as a PDF file',
  })
  async downloadQuotePdf(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const { buffer, filename } = await this.quotesService.getPdf(
      user.organizationId,
      id,
    );
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
    });
    return new StreamableFile(buffer);
  }

  @Get('invoices/:id/pdf')
  @RequirePermissions(PERMISSIONS.INVOICE_READ)
  @ApiOperation({
    summary: 'Download invoice PDF',
    description: 'Returns the invoice as a PDF file',
  })
  async downloadInvoicePdf(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const { buffer, filename } = await this.invoicesService.getPdf(
      user.organizationId,
      id,
    );
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
    });
    return new StreamableFile(buffer);
  }
}

/**
 * Permissions are resolved per request and live on `req.user`, never in the
 * JWT — see `RbacService.resolveAccess`.
 */
function canSeeCost(user: AuthenticatedUser): boolean {
  return (user.permissions ?? []).includes(PERMISSIONS.QUOTE_VIEW_COST);
}

/**
 * A quote as this person may see it: without `quote:view_cost` its lines lose
 * their cost, cost breakdown and quick costing before they leave the server.
 */
function withCostsFor(user: AuthenticatedUser, quote: Quote): Quote {
  if (Object.hasOwn(quote, 'aiCorrections')) {
    quote = { ...quote };
    delete quote.aiCorrections;
  }
  if (canSeeCost(user)) return quote;
  // Review notes name other customers' prices and internal part costs.
  return {
    ...quote,
    items: stripLineCosts(quote.items ?? []),
    reviewNotes: null,
  };
}
