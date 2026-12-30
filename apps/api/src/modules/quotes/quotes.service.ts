import { validateCorrections } from './quote-corrections';
import type { UploadedFileLike } from '../storage/storage.types';
import { quoteSummary, invoiceSummary } from './dashboard-summary';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { CrmEventBusService } from '@/common/events';
import {
  billingPresetStages,
  calculateQuoteTotals,
  withLineSubtotals,
  CreateQuotePayload,
  DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
  formatCustomerAddress,
  formatOrganizationAddress,
  PERMISSIONS,
  quoteDocumentTaxes,
  UniversalDocumentData,
  validateBillingSchedule,
  type BillingStage,
  UpdateQuotePayload,
  type GuardrailViolation,
  blockingQuoteViolations,
  unwaivableQuoteViolations,
  keepStoredQuickCosts,
  type Permission,
  quoteTermsText,
  normalisePaymentTerms,
  paymentTermsFromDays,
  addCalendarDays,
  documentDay,
  type QuoteLineItem,
  type SalesTaxPreviewDto,
} from '@saas/shared';
import { carryProofsOver } from './quote-proofs.service';
import { Quote, QuoteCreatedBy, QuoteStatus } from './entities/quote.entity';
import { Invoice } from './entities/invoice.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { Customer } from '../customers/entities/customer.entity';
import { CostingPolicy } from '../catalog/entities/costing-policy.entity';
import { InvoicesService } from './invoices.service';
import { TemporalService } from '../temporal/temporal.service';
import { quoteWorkflow } from './workflows/quote.workflow';
import {
  approveQuoteSignal,
  manualOverrideSignal,
  rejectQuoteSignal,
} from './workflows/interfaces';
import { AutomationEventBridgeService } from '../automations/services/automation-event-bridge.service';
import { CostingService } from '../catalog/costing.service';
import {
  RfqCostingService,
  type RfqDraft,
} from '../catalog/rfq-costing.service';
import { draftQuestions, draftReviewNotes } from '../catalog/rfq-draft-notes';
import { RbacService } from '../rbac/rbac.service';
import { TaxService } from '../tax/tax.service';
import { fxRateFor } from '../finance/fx';
import { NotificationsService } from '../notifications/notifications.service';
import { DocumentTemplatesService } from '../document-templates/document-templates.service';
import {
  documentLineCode,
  playbookTermsForQuote,
} from '../document-templates/customer-document';
import { DocumentLocalizationService } from '../document-templates/document-localization.service';
import { DocumentPdfRendererService } from '../document-templates/document-pdf-renderer.service';
import {
  ApprovalNotifierService,
  type ApprovalRequestInput,
} from '../approval-notifications/approval-notifier.service';
import {
  allocateNextSequence,
  formatTenantSequenceNumber,
  peekNextSequence,
} from '../../database/tenant-sequence.util';

/**
 * Whether the person saving was sent costs. `false` means they were sent the
 * lines stripped, so what they send cannot carry or clear a costing. Callers
 * other than a person (chat skills, agents) leave it unset.
 */
export interface CostVisibility {
  canSeeCost?: boolean;
}

export interface CreateQuoteOptions extends CostVisibility {
  /**
   * Draft lines from the prompt when an AI quote comes with none. Only for
   * a customer's request that a person will review; a quote made from an
   * order the customer already priced must keep the caller's lines.
   */
  draftFromPrompt?: boolean;
  /**
   * A request already read and costed (an RFQ email, say), used instead of
   * reading the prompt again. Only with `draftFromPrompt`.
   */
  draft?: RfqDraft;
}

@Injectable()
export class QuotesService {
  private readonly logger = new Logger(QuotesService.name);

  constructor(
    @InjectRepository(Quote)
    private readonly quoteRepository: Repository<Quote>,
    @InjectRepository(Invoice)
    private readonly invoiceRepository: Repository<Invoice>,
    private readonly temporalService: TemporalService,
    private readonly invoicesService: InvoicesService,
    private readonly automationEventBridgeService: AutomationEventBridgeService,
    private readonly costingService: CostingService,
    private readonly rbacService: RbacService,
    private readonly taxService: TaxService,
    private readonly notifications: NotificationsService,
    @InjectRepository(Organization)
    private readonly organizationRepository?: Repository<Organization>,
    private readonly documentTemplatesService?: DocumentTemplatesService,
    private readonly pdfRenderer?: DocumentPdfRendererService,
    @Optional()
    private readonly eventBus?: CrmEventBusService,
    @Optional()
    private readonly approvalNotifier?: ApprovalNotifierService,
    @Optional()
    private readonly documentLocalization?: DocumentLocalizationService,
    @Optional()
    private readonly rfqCosting?: RfqCostingService,
  ) {}

  /**
   * An AI quote with no lines yet: read the customer's request and cost what
   * it asks for. Lines that cannot be priced are left off, and what is needed
   * to price them goes in the notes, so nothing is quoted at a made-up price.
   * Returns null when there is nothing to draft from or no AI provider.
   */
  private async draftFromRequest(
    tenantId: string,
    prompt: string,
    userId?: string,
    given?: RfqDraft,
  ): Promise<{
    items: QuoteLineItem[];
    notes: string | null;
    reviewNotes: string | null;
    termsAndConditions: string | null;
    currency?: string;
    customerName?: string;
  } | null> {
    if (!this.rfqCosting && !given) return null;
    try {
      const draft =
        given ??
        (await this.rfqCosting!.draftFromText(tenantId, prompt, userId));
      // Options the customer asked about go in the review notes, not on the quote.
      const priced = draft.lines.filter(
        (line) =>
          line.status === 'priced' && line.item && line.alternativeOf == null,
      );
      // A quote has one currency: lines costed in another are left for a person to price.
      const currency = priced[0]?.currency;
      const otherCurrency = priced.filter(
        (line) => currency && line.currency && line.currency !== currency,
      );
      const items = priced
        .filter((line) => !otherCurrency.includes(line))
        .flatMap((line, index) => {
          const id = `ai-line-${index + 1}`;
          const item = { ...line.item!, id };
          // Tooling billed in full follows its line, still linked to it.
          return line.toolingItem
            ? [
                item,
                {
                  ...line.toolingItem,
                  id: `${id}-tooling`,
                  toolingForLineId: id,
                },
              ]
            : [item];
        });
      const toAsk = [
        ...draftQuestions(draft.lines),
        ...otherCurrency.map(
          (line) =>
            `"${line.spec.description}" is costed in ${line.currency}, not ${currency}: price it in ${currency} by hand.`,
        ),
      ];
      const toCheck = [
        ...new Set(draft.lines.flatMap((line) => line.assumptions)),
      ];
      // All of this is for whoever checks the draft. `notes` prints on the
      // quote and is copied to the order and invoice, so none of it goes there.
      const reviewNotes = [
        toAsk.length
          ? `Ask the customer before sending:\n${toAsk.map((q) => `- ${q}`).join('\n')}`
          : '',
        toCheck.length
          ? `Check:\n${toCheck.map((q) => `- ${q}`).join('\n')}`
          : '',
        draftReviewNotes(draft) ?? '',
      ]
        .filter(Boolean)
        .join('\n\n');
      return {
        items,
        notes: null,
        reviewNotes: reviewNotes || null,
        termsAndConditions: quoteTermsText(draft.replyTerms) || null,
        currency,
        customerName: draft.extraction.customerName ?? undefined,
      };
    } catch (err) {
      this.logger.warn(
        `Could not draft quote lines from the request: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * Who may approve this quote: `quote:approve`, plus the margin override
   * when its lines break the floor or the discount cap.
   */
  private async approvalNoticeFor(
    tenantId: string,
    quote: Quote,
    requestedByUserId: string | null,
  ): Promise<ApprovalRequestInput> {
    const permissions: Permission[] = [PERMISSIONS.QUOTE_APPROVE];
    try {
      const { violations } = await this.recost(
        tenantId,
        quote.items || [],
        quote.customerId,
        quote.currency,
      );
      if (blockingQuoteViolations(violations).length) {
        permissions.push(PERMISSIONS.QUOTE_APPROVE_BELOW_MARGIN);
      }
    } catch {
      // Re-costing is only used to narrow the audience; ask the wider one.
    }
    const quoteNumber = quote.quoteNumber ?? 'A quote';
    return {
      tenantId,
      itemType: 'QUOTE',
      itemId: quote.id,
      requestedByUserId,
      permissions,
      title: `${quoteNumber} for ${quote.customerName}`,
      body: `${Number(quote.totalAmount).toFixed(2)} ${quote.currency}`,
      link: `/quotes/${quote.id}`,
      // What the chat reply needs to run the quote approval skill.
      meta: {
        quote: {
          quoteId: quote.id,
          quoteNumber: quote.quoteNumber ?? '(unnumbered)',
          customerName: quote.customerName,
          totalAmount: Number(quote.totalAmount),
          currency: quote.currency,
          alsoSend: false,
        },
      },
    };
  }

  /**
   * Re-prices every line from the catalog and checks the tenant's floors.
   *
   * Called on the way in for both create and update, so a client-supplied
   * `cost` or line `subtotal` never reaches the database. The browser can send
   * whatever it likes; only what the catalog and the line's own figures say
   * survives.
   */
  private async recost(
    tenantId: string,
    items: QuoteLineItem[],
    customerId: string | null,
    currency: string,
  ): Promise<{ items: QuoteLineItem[]; violations: GuardrailViolation[] }> {
    const {
      items: costed,
      violations,
      staleLineIds,
    } = await this.costingService.recostLines(tenantId, items, currency);
    // Tax after cost: the customer's address picks the code, and the rate on
    // each line follows it. Margin is on the untaxed subtotal, so the
    // violations computed above do not change.
    const recosted = await this.taxService.applyToLines(
      tenantId,
      costed,
      customerId,
    );

    if (staleLineIds.length) {
      this.logger.warn(
        `Quote lines no longer cost against the catalog and were marked manual: ${staleLineIds.join(', ')}`,
      );
    }

    // Last, so nothing above can leave a line with a subtotal the client
    // sent: every save, from the editor, a chat skill, an agent or the API,
    // stores the subtotal the line's own quantity, price and discount give.
    return { items: withLineSubtotals(recosted), violations };
  }

  /** The tax a save will put on a quote's lines, for the editor to show first. */
  salesTaxFor(
    tenantId: string,
    customerId: string | null,
    catalogItemIds: string[],
  ): Promise<SalesTaxPreviewDto> {
    return this.taxService.salesTaxFor(tenantId, customerId, catalogItemIds);
  }

  /** What one unit of a currency is worth in another, to restate a quote. */
  currencyFactor(tenantId: string, from: string, to: string): Promise<number> {
    return this.costingService.currencyFactor(tenantId, from, to);
  }

  /**
   * Enforced here rather than in the controller, and against the actor's own
   * effective permissions rather than their role — the same reasoning as
   * `assertActorCanGrant`. A role-level check would sweep in anyone senior
   * enough to *look* like an approver without actually holding the override.
   */
  private async assertActorMayApprove(
    tenantId: string,
    actorUserId: string | undefined,
    violations: GuardrailViolation[],
    automated = false,
  ): Promise<void> {
    // Warnings (a policy that is not enforced) are shown, never blocking.
    violations = blockingQuoteViolations(violations);
    if (!violations.length) return;

    const [unknown] = unwaivableQuoteViolations(violations);
    if (unknown) throw new BadRequestException(unknown.message);

    // No actor, or an automation acting as its owner, is an automated path.
    // A bot must never be the thing that waives a margin floor — not even
    // one whose owner could.
    const permissions: Permission[] =
      actorUserId && !automated
        ? (await this.rbacService.resolveAccess(actorUserId, tenantId))
            .permissions
        : [];

    if (permissions.includes(PERMISSIONS.QUOTE_APPROVE_BELOW_MARGIN)) return;

    throw new ForbiddenException({
      statusCode: 403,
      error: 'Forbidden',
      message:
        violations.length === 1
          ? violations[0].message
          : `This quote breaks ${violations.length} commercial rules`,
      violations,
    });
  }

  /** Non-mutating preview for the "new quote" UI — must not burn a sequence value. */
  async peekNextQuoteNumber(tenantId: string): Promise<string> {
    const value = await peekNextSequence(
      this.quoteRepository.manager,
      tenantId,
      'quote_number',
    );
    return formatTenantSequenceNumber(
      this.quoteRepository.manager,
      tenantId,
      'quote_number',
      'QT',
      value,
    );
  }

  /** Atomically allocates the next quote number — call only when actually creating a quote. */
  async generateNextQuoteNumber(tenantId: string): Promise<string> {
    const value = await allocateNextSequence(
      this.quoteRepository.manager,
      tenantId,
      'quote_number',
    );
    return formatTenantSequenceNumber(
      this.quoteRepository.manager,
      tenantId,
      'quote_number',
      'QT',
      value,
    );
  }

  /**
   * The quote number always comes from the tenant sequence. A number in the
   * payload is ignored: the editor posts back the number it *previewed*,
   * which another user may have taken since, and a hand-typed number can
   * collide with one the sequence hands out later. `uq_quotes_tenant_number`
   * backs this up; a collision with an old hand-typed number moves on to the
   * next value instead of failing the request.
   */
  async createQuote(
    tenantId: string,
    payload: CreateQuotePayload,
    options: CreateQuoteOptions = {},
  ): Promise<Quote> {
    const mode = payload.createdBy || QuoteCreatedBy.HUMAN;
    const drafted =
      options.draftFromPrompt &&
      (mode as string) === 'AI' &&
      !(payload.items && payload.items.length) &&
      payload.prompt
        ? await this.draftFromRequest(
            tenantId,
            payload.prompt,
            (payload as { actorUserId?: string }).actorUserId,
            options.draft,
          )
        : null;
    // What the caller left out comes from the customer record, then the
    // organisation: an API or chat quote with only a customer id used to go
    // out as "General Customer", in USD, due on receipt, with no email.
    const defaults = await this.newQuoteDefaults(tenantId, payload.customerId);
    const currency = payload.currency || drafted?.currency || defaults.currency;
    const { items } = await this.recost(
      tenantId,
      drafted
        ? drafted.items
        : options.canSeeCost === false
          ? keepStoredQuickCosts(payload.items || [], [])
          : payload.items || [],
      payload.customerId || null,
      currency,
    );
    const totals = calculateQuoteTotals(items);

    const fields = {
      tenantId,
      customerId: payload.customerId || null,
      customerName:
        payload.customerName ||
        drafted?.customerName ||
        defaults.customerName ||
        'General Customer',
      customerEmail: payload.customerEmail || defaults.customerEmail || null,
      createdBy: mode as QuoteCreatedBy,
      title: payload.title || 'Untitled Quote',
      validUntil: payload.validUntil ? new Date(payload.validUntil) : null,
      paymentTerms: payload.paymentTerms
        ? storedPaymentTerms(payload.paymentTerms)
        : defaults.paymentTerms || 'immediate',
      leadTime: storedLeadTime(payload.leadTime),
      currency,
      prompt: payload.prompt || null,
      items,
      subtotalAmount: totals.subtotalAmount,
      discountAmount: totals.discountAmount,
      taxAmount: totals.taxAmount,
      totalAmount: totals.totalAmount,
      termsAndConditions:
        payload.termsAndConditions || drafted?.termsAndConditions || null,
      notes:
        [payload.notes, drafted?.notes].filter(Boolean).join('\n\n') || null,
      reviewNotes:
        [payload.reviewNotes, drafted?.reviewNotes]
          .filter(Boolean)
          .join('\n\n') || null,
      // A quote sent without a schedule (chat, API) starts with the one the
      // organisation set as its default; the editor sends its own.
      billingSchedule: normaliseSchedule(
        payload.billingSchedule === undefined
          ? billingPresetStages(
              (await this.costingService.getPolicy(tenantId))
                .defaultBillingPreset,
            )
          : payload.billingSchedule,
      ),
      status: QuoteStatus.DRAFT,
      // Set below, and only once a workflow is actually running.
      workflowId: null,
    };

    let savedQuote: Quote | undefined;
    for (let attempt = 1; !savedQuote; attempt++) {
      const quoteNumber = await this.generateNextQuoteNumber(tenantId);
      try {
        // The created event is written with the quote, so it commits with it.
        // Its snapshot predates the Temporal start, so `workflowId` is null.
        savedQuote = await this.quoteRepository.manager.transaction(
          async (manager) => {
            const repo = manager.getRepository(Quote);
            const row = await repo.save(
              repo.create({ ...fields, quoteNumber }),
            );
            await this.eventBus?.publish(
              {
                tenantId,
                eventType: 'record.created',
                entityType: 'core',
                entityName: 'quote',
                entityId: row.id,
                actorUserId: (payload as any)?.actorUserId ?? null,
                timestamp: new Date().toISOString(),
                snapshot: {
                  before: null,
                  after: row,
                  changedFields: Object.keys(row ?? {}),
                },
              },
              { manager },
            );
            return row;
          },
        );
      } catch (err) {
        if (
          attempt < MAX_NUMBER_ATTEMPTS &&
          isUniqueViolation(err, 'uq_quotes_tenant_number')
        ) {
          this.logger.warn(
            `${quoteNumber} is already in use for tenant ${tenantId}; allocating the next number`,
          );
          continue;
        }
        throw err;
      }
    }

    const workflowId = `quote-${savedQuote.id}`;
    let started: string | null = null;
    try {
      const client = await this.temporalService.getClient();
      const handle = await client.workflow.start(quoteWorkflow, {
        taskQueue: 'quotes-queue',
        workflowId,
        args: [
          {
            quoteId: savedQuote.id,
            tenantId,
            mode: (mode as string) === 'AI' ? 'AI' : 'HUMAN',
            prompt: savedQuote.prompt ?? undefined,
            title: savedQuote.title,
            items: savedQuote.items,
            totalAmount: Number(savedQuote.totalAmount),
          },
        ],
      });
      started = handle.workflowId;
    } catch (err: unknown) {
      // Not fatal: approval provisions the order itself. But the row must
      // not name a workflow that is not running.
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Temporal workflow start deferred/failed: ${msg}`);
    }
    if (started) {
      await this.quoteRepository.update(
        { id: savedQuote.id, tenantId },
        { workflowId: started },
      );
    }
    return { ...savedQuote, workflowId: started } as Quote;
  }

  /**
   * A new quote's customer details, terms and currency, for whatever the
   * caller did not send: the linked customer's record first, then the
   * organisation's base currency. Never a hard-coded currency.
   */
  async newQuoteDefaults(
    tenantId: string,
    customerId: string | null | undefined,
  ): Promise<{
    customerName: string | null;
    customerEmail: string | null;
    paymentTerms: string | null;
    currency: string;
  }> {
    const customer = customerId
      ? await this.quoteRepository.manager
          .getRepository(Customer)
          .findOne({ where: { id: customerId, tenantId } })
      : null;
    const organization = customer?.currency
      ? null
      : await this.organizationRepository?.findOne({
          where: { id: tenantId },
        });
    const currency =
      customer?.currency ||
      organization?.baseCurrency ||
      // Every organisation has a base currency; this is only reached when
      // the row cannot be read at all.
      'AED';
    return {
      customerName: customer?.companyName || customer?.contactName || null,
      customerEmail: customer?.email || null,
      paymentTerms: customer
        ? paymentTermsFromDays(customer.paymentTermsDays)
        : null,
      currency: currency.trim().toUpperCase(),
    };
  }

  /**
   * Edits a quote under a row lock.
   *
   * The checks below — superseded, accepted, approved — are made against the
   * row as it is, not as the editor last loaded it. The customer can accept
   * while a rep has the editor open; saving the rep's copy used to write
   * `accepted_at` back to NULL. With the lock, a concurrent acceptance either
   * commits first (and is seen here) or waits for this edit (and is refused
   * if the edit killed its link).
   */
  async updateQuote(
    tenantId: string,
    id: string,
    payload: UpdateQuotePayload,
    actorUserId: string | null = null,
    options: CostVisibility = {},
  ): Promise<Quote> {
    const { saved, beforeSnapshot, submittedForApproval } =
      await this.quoteRepository.manager.transaction(async (manager) => {
        const repo = manager.getRepository(Quote);
        const quote = await lockQuote(manager, tenantId, id);
        const beforeSnapshot = { ...quote };

        if (quote.supersededAt) {
          throw new BadRequestException(
            `${quote.quoteNumber ?? 'This quote'} has been replaced by version ${quote.version + 1}. Edit the latest version instead.`,
          );
        }
        // What the customer agrees to. Once they have accepted, changing it would
        // leave an acceptance on record for terms they never saw; before that, a
        // change kills the outstanding link so they cannot accept the old terms.
        const commercialChange = changesCommercialTerms(quote, payload);
        if (commercialChange && quote.acceptedAt) {
          throw new BadRequestException(
            `The customer accepted ${quote.quoteNumber ?? 'this quote'} as it stands. Create a revision to change it.`,
          );
        }

        const nextStatus = payload.status as QuoteStatus | undefined;
        if (nextStatus !== undefined && nextStatus !== quote.status) {
          // Approval runs the workflow (which raises the order and invoice
          // once the customer accepts); rejection tells it too. Setting either directly would skip that.
          if (
            nextStatus === QuoteStatus.APPROVED ||
            nextStatus === QuoteStatus.REJECTED
          ) {
            throw new BadRequestException(
              `Use approve or reject to mark ${quote.quoteNumber ?? 'a quote'} ${nextStatus.toLowerCase()}`,
            );
          }
          // A status change on its own cannot undo an approval; changing
          // what was approved can, and is handled below.
          if (quote.status === QuoteStatus.APPROVED && !commercialChange) {
            throw new BadRequestException(
              `${quote.quoteNumber ?? 'This quote'} is approved. Create a revision to change it.`,
            );
          }
        }

        if (commercialChange) {
          quote.acceptanceTokenHash = null;
          quote.acceptanceExpiresAt = null;
        }

        // The approval covered the terms as they were. Changed terms need a
        // new one, so the quote cannot be sent at prices nobody signed off:
        // back to draft for someone who can approve it themselves, or to the
        // approvers for anyone else (an automated edit included).
        let reopened: QuoteStatus | undefined;
        if (commercialChange && quote.status === QuoteStatus.APPROVED) {
          const mayApprove =
            nextStatus !== QuoteStatus.AWAITING_APPROVAL &&
            actorUserId !== null &&
            (
              await this.rbacService.resolveAccess(actorUserId, tenantId)
            ).permissions.includes(PERMISSIONS.QUOTE_APPROVE);
          reopened = mayApprove
            ? QuoteStatus.DRAFT
            : QuoteStatus.AWAITING_APPROVAL;
        }

        if (payload.billingSchedule !== undefined) {
          if (await this.orderExists(quote.id, manager)) {
            throw new BadRequestException(
              'This quote already has a sales order; change billing on the order instead',
            );
          }
          quote.billingSchedule = normaliseSchedule(payload.billingSchedule);
        }

        if (payload.title !== undefined) {
          quote.title = payload.title;
        }
        // `payload.quoteNumber` is deliberately ignored: a document number is
        // allocated once, from the tenant sequence, and never edited.
        if (payload.customerId !== undefined) {
          quote.customerId = payload.customerId;
        }
        if (payload.customerName !== undefined) {
          quote.customerName = payload.customerName;
        }
        if (payload.customerEmail !== undefined) {
          quote.customerEmail = payload.customerEmail;
        }
        if (payload.validUntil !== undefined) {
          quote.validUntil = payload.validUntil
            ? new Date(payload.validUntil)
            : null;
        }
        if (payload.leadTime !== undefined) {
          quote.leadTime = storedLeadTime(payload.leadTime);
        }
        if (payload.paymentTerms !== undefined) {
          quote.paymentTerms = storedPaymentTerms(
            payload.paymentTerms,
            quote.paymentTerms,
          );
        }
        if (payload.currency !== undefined) {
          quote.currency = payload.currency;
        }
        if (payload.termsAndConditions !== undefined) {
          quote.termsAndConditions = payload.termsAndConditions;
        }
        if (payload.notes !== undefined) {
          quote.notes = payload.notes;
        }
        if (payload.prompt !== undefined) {
          quote.prompt = payload.prompt;
        }
        const targetStatus = reopened ?? nextStatus;
        const submittedForApproval =
          targetStatus === QuoteStatus.AWAITING_APPROVAL &&
          quote.status !== QuoteStatus.AWAITING_APPROVAL;
        if (targetStatus !== undefined) {
          quote.status = targetStatus;
        }
        // A new customer can mean a new tax treatment, so the lines are re-taxed
        // even when the items themselves were not sent.
        // So can a new currency: the costs behind the lines are restated in it.
        if (
          payload.items !== undefined ||
          payload.customerId !== undefined ||
          payload.currency !== undefined
        ) {
          // Someone who cannot see costs was sent the lines without their
          // costing, so their save must not wipe it.
          const sent =
            payload.items !== undefined && options.canSeeCost === false
              ? keepStoredQuickCosts(payload.items, quote.items)
              : payload.items;
          const { items } = await this.recost(
            tenantId,
            sent ?? quote.items ?? [],
            quote.customerId,
            quote.currency,
          );
          quote.items = items;
          const totals = calculateQuoteTotals(items);
          quote.subtotalAmount = totals.subtotalAmount;
          quote.discountAmount = totals.discountAmount;
          quote.taxAmount = totals.taxAmount;
          quote.totalAmount = totals.totalAmount;
        }

        // Safe as a whole-entity save: `quote` was read under the lock in
        // this transaction, so every column it writes back is current.
        const edits =
          payload.corrections === undefined
            ? null
            : validateCorrections(
                beforeSnapshot,
                quote,
                payload.items,
                payload.corrections,
                actorUserId,
              );
        const saved = await repo.save(quote);
        if (edits) {
          // Keep feedback off event snapshots and public documents. Replace
          // earlier votes on the same line and field under the quote lock.
          await manager.query(
            `
            UPDATE quotes SET ai_corrections = COALESCE((
              SELECT jsonb_agg(prior) FROM jsonb_array_elements(ai_corrections) prior
              WHERE NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements($3::jsonb) incoming
                WHERE prior->>'lineId' = incoming->>'lineId' AND prior->>'field' = incoming->>'field'
              )
            ), '[]'::jsonb) || $3::jsonb WHERE tenant_id=$1 AND id=$2`,
            [tenantId, id, JSON.stringify(edits)],
          );
        }

        // Written in this transaction: the event commits with the change.
        if (this.eventBus) {
          const afterSnapshot = { ...saved };
          await this.eventBus.publish(
            {
              tenantId,
              eventType: 'record.updated',
              entityType: 'core',
              entityName: 'quote',
              entityId: saved.id,
              actorUserId: (payload as any)?.actorUserId ?? null,
              timestamp: new Date().toISOString(),
              snapshot: {
                before: beforeSnapshot,
                after: afterSnapshot,
                changedFields: this.eventBus.computeChangedFields(
                  beforeSnapshot,
                  afterSnapshot,
                ),
              },
            },
            { manager },
          );
        }
        if (submittedForApproval && this.approvalNotifier) {
          await this.approvalNotifier.requested(
            await this.approvalNoticeFor(tenantId, saved, actorUserId),
            manager,
          );
        }
        return { saved, beforeSnapshot, submittedForApproval };
      });

    return saved;
  }

  /**
   * Approves or rejects a quote, or passes an override to its workflow.
   *
   * Approval and rejection are decided in one transaction on the locked quote
   * row: its status and `superseded_at` are checked as they are now, only the
   * columns the decision owns are written (a whole-entity save could write a
   * concurrent revision's `superseded_at` back to NULL), and an approve and a
   * reject cannot both win.
   *
   * Approval signs off the price so the quote can go to the customer; it does
   * not create the order. The order follows the customer's acceptance
   * (`provisionAcceptedQuote`), so a customer who asks for changes gets a
   * revision rather than an order someone has to cancel. A quote accepted
   * before it was approved — links issued before approval came first — gets
   * its order here instead, in the same transaction as the approval.
   *
   * Temporal hears about the decision only after it has committed. A signal
   * that fails is logged, not fatal: the decision is on record either way.
   */
  async sendSignal(
    tenantId: string,
    quoteId: string,
    action: 'APPROVE' | 'REJECT' | 'OVERRIDE',
    payload?: any,
    actorUserId?: string,
    options: { automated?: boolean } = {},
  ): Promise<Quote> {
    if (action !== 'APPROVE' && action !== 'REJECT' && action !== 'OVERRIDE') {
      throw new BadRequestException(`Invalid signal action: ${action}`);
    }

    if (action === 'OVERRIDE') {
      const quote = await this.findQuoteById(tenantId, quoteId);
      await this.signalWorkflow(quote, action, payload);
      return quote;
    }

    const { quote, decided, invoicesRaised } =
      await this.quoteRepository.manager.transaction(async (manager) => {
        const repo = manager.getRepository(Quote);
        const quote = await lockQuote(manager, tenantId, quoteId);
        const name = quote.quoteNumber ?? 'This quote';

        if (quote.supersededAt) {
          throw new BadRequestException(
            `${name} has been replaced by a newer revision and cannot be ${action === 'APPROVE' ? 'approved' : 'rejected'}`,
          );
        }

        if (action === 'REJECT') {
          if (quote.status === QuoteStatus.APPROVED) {
            throw new BadRequestException(
              `${name} is already approved. Revise it to change it.`,
            );
          }
          if (quote.status === QuoteStatus.REJECTED) {
            return { quote, decided: false, invoicesRaised: [] as Invoice[] };
          }
          await repo.update(
            { id: quote.id, tenantId },
            { status: QuoteStatus.REJECTED },
          );
          quote.status = QuoteStatus.REJECTED;
          await this.approvalNotifier?.decided(
            {
              tenantId,
              itemType: 'QUOTE',
              itemId: quote.id,
              outcome: 'REJECTED',
              decidedByUserId: actorUserId ?? null,
              comment:
                typeof payload?.reason === 'string' ? payload.reason : null,
            },
            manager,
          );
          return { quote, decided: true, invoicesRaised: [] as Invoice[] };
        }

        if (quote.status === QuoteStatus.REJECTED) {
          throw new BadRequestException(
            `${name} was rejected. Resubmit it for approval first.`,
          );
        }
        if (quote.status === QuoteStatus.APPROVED) {
          // Already decided; nothing is re-costed or re-signalled. Provisioning
          // is idempotent, so for an accepted quote this only fills in an
          // order that is missing.
          const { invoicesRaised } = quote.acceptedAt
            ? await this.createOrderAndClearRetry(tenantId, quote, manager)
            : { invoicesRaised: [] as Invoice[] };
          return { quote, decided: false, invoicesRaised };
        }

        // Approval is the commitment, so it is where the floors bite. Saving a
        // thin draft stays possible — the rep needs to see the number before
        // they can fix it. Re-cost from the catalog first so the check runs on
        // what the job actually costs today, not on what was stored when it
        // was drafted.
        const { items, violations } = await this.recost(
          tenantId,
          quote.items || [],
          quote.customerId,
          quote.currency,
        );
        const totals = calculateQuoteTotals(items);
        await this.assertActorMayApprove(
          tenantId,
          actorUserId,
          violations,
          options.automated,
        );

        // Checked here, before anything is committed, so a bad schedule is a
        // clear refusal rather than an approved quote with no order behind it.
        const problems = quote.billingSchedule?.length
          ? validateBillingSchedule(quote.billingSchedule)
          : [];
        if (problems.length) {
          throw new BadRequestException(
            `Fix the billing schedule before approving: ${problems.join(' ')}`,
          );
        }

        // The invoice this approval raises is booked at today's rate. Checked
        // now, so a missing rate refuses the approval outright.
        await fxRateFor(manager, tenantId, quote.currency, new Date());

        const decision = {
          items,
          subtotalAmount: totals.subtotalAmount,
          discountAmount: totals.discountAmount,
          taxAmount: totals.taxAmount,
          totalAmount: totals.totalAmount,
          status: QuoteStatus.APPROVED,
        };
        await repo.update({ id: quote.id, tenantId }, decision);
        Object.assign(quote, decision);

        // Only a quote the customer has already accepted becomes an order
        // now; the rest wait for acceptance. Same transaction, so if that
        // order cannot be created the approval rolls back with it.
        const { invoicesRaised } = quote.acceptedAt
          ? await this.createOrderAndClearRetry(tenantId, quote, manager)
          : { invoicesRaised: [] as Invoice[] };
        await this.approvalNotifier?.decided(
          {
            tenantId,
            itemType: 'QUOTE',
            itemId: quote.id,
            outcome: 'APPROVED',
            decidedByUserId: actorUserId ?? null,
          },
          manager,
        );
        return { quote, decided: true, invoicesRaised };
      });

    if (decided) {
      await this.signalWorkflow(quote, action, payload);
      // Decided: nobody else needs to be asked.
      await this.notifications.resolve(tenantId, quote.id);
    }

    await this.emitInvoicesIssued(tenantId, quote, invoicesRaised);
    return quote;
  }

  /**
   * The order for an approved quote the customer has accepted.
   *
   * Called when the acceptance is recorded — from the customer's link or by
   * hand — and a no-op until both have happened, so it is safe to call from
   * either side. Idempotent: provisioning finds an existing order and
   * returns it.
   */
  async provisionAcceptedQuote(
    tenantId: string,
    quoteId: string,
  ): Promise<boolean> {
    const { quote, invoicesRaised, ready } =
      await this.quoteRepository.manager.transaction(async (manager) => {
        const quote = await lockQuote(manager, tenantId, quoteId);
        if (
          quote.status !== QuoteStatus.APPROVED ||
          !quote.acceptedAt ||
          quote.supersededAt
        ) {
          return { quote, invoicesRaised: [] as Invoice[], ready: false };
        }
        const { invoicesRaised } = await this.createOrderAndClearRetry(
          tenantId,
          quote,
          manager,
        );
        return { quote, invoicesRaised, ready: true };
      });
    await this.emitInvoicesIssued(tenantId, quote, invoicesRaised);
    return ready;
  }

  private async createOrderAndClearRetry(
    tenantId: string,
    quote: Quote,
    manager: EntityManager,
  ) {
    const result = await this.invoicesService.createFromQuote(
      tenantId,
      quote,
      manager,
    );
    // The locked quote, order, invoices and acknowledgement commit together.
    if (quote.orderRetryAt) {
      await manager
        .getRepository(Quote)
        .update(
          { id: quote.id, tenantId },
          { orderRetryAt: null, orderRetryCount: 0 },
        );
      quote.orderRetryAt = null;
      quote.orderRetryCount = 0;
    }
    return result;
  }

  private async emitInvoicesIssued(
    tenantId: string,
    quote: Quote,
    invoicesRaised: Invoice[],
  ): Promise<void> {
    for (const invoice of invoicesRaised) {
      try {
        await this.automationEventBridgeService.handleCrmEvent({
          tenantId,
          eventType: 'invoice.issued',
          entityId: invoice.id,
          data: {
            invoiceId: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            quoteId: quote.id,
            amount: invoice.amount,
            dueDate: invoice.dueDate,
            customerId: invoice.customerId,
            customerEmail: invoice.customerEmail,
          },
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Failed to emit invoice.issued for invoice ${invoice.id}: ${msg}`,
        );
      }
    }
  }

  /** Best-effort: the decision is already committed by the time this runs. */
  private async signalWorkflow(
    quote: Quote,
    action: 'APPROVE' | 'REJECT' | 'OVERRIDE',
    payload?: any,
  ): Promise<void> {
    const workflowId = quote.workflowId || `quote-${quote.id}`;
    try {
      const client = await this.temporalService.getClient();
      const handle = client.workflow.getHandle(workflowId);
      switch (action) {
        case 'APPROVE':
          await handle.signal(approveQuoteSignal);
          break;
        case 'REJECT':
          await handle.signal(
            rejectQuoteSignal,
            typeof payload === 'string' ? payload : payload?.reason || '',
          );
          break;
        case 'OVERRIDE':
          await handle.signal(manualOverrideSignal, payload);
          break;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Failed to send signal to workflow ${workflowId}: ${msg}`,
      );
    }
  }

  /**
   * What the approve button should say before it is pressed: the quote's
   * margin as the catalog prices it today, and anything blocking approval.
   */
  async evaluateQuote(
    tenantId: string,
    quoteId: string,
  ): Promise<{
    violations: GuardrailViolation[];
    totals: ReturnType<typeof calculateQuoteTotals>;
  }> {
    const quote = await this.findQuoteById(tenantId, quoteId);
    const { items, violations } = await this.recost(
      tenantId,
      quote.items || [],
      quote.customerId,
      quote.currency,
    );
    return { violations, totals: calculateQuoteTotals(items) };
  }

  /**
   * Creates the next version of a quote for a customer who wants changes.
   *
   * The original is kept, marked superseded, and its acceptance link stops
   * working — a customer must never be able to accept terms that have since
   * been replaced. Refused once an order exists: at that point the deal is
   * done and a change is a change to the order, not a new quote.
   */
  async reviseQuote(tenantId: string, id: string): Promise<Quote> {
    return this.quoteRepository.manager
      .transaction(async (manager) => {
        const repo = manager.getRepository(Quote);
        const original = await repo
          .createQueryBuilder('q')
          .setLock('pessimistic_write')
          .where('q.id = :id', { id })
          .andWhere('q.tenant_id = :tenantId', { tenantId })
          .getOne();
        if (!original)
          throw new NotFoundException(`Quote with ID ${id} not found`);
        if (original.supersededAt) {
          throw new BadRequestException(
            `${original.quoteNumber ?? 'This quote'} has already been revised`,
          );
        }
        if (await this.orderExists(original.id, manager)) {
          throw new BadRequestException(
            `${original.quoteNumber ?? 'This quote'} already has a sales order and cannot be revised`,
          );
        }

        // The link keeps its hash so that opening it tells the customer this
        // version was replaced, rather than that the link is invalid. Acceptance
        // itself is refused on `superseded_at`, not on the token.
        original.supersededAt = new Date();
        await repo.update(
          { id: original.id },
          { supersededAt: original.supersededAt },
        );

        const validUntil = await revisionValidUntil(manager, tenantId);
        const baseNumber = (original.quoteNumber ?? '').replace(/-R\d+$/, '');
        const revision = repo.create({
          tenantId,
          quoteNumber: baseNumber ? `${baseNumber}-R${original.version}` : null,
          customerId: original.customerId,
          customerName: original.customerName,
          customerEmail: original.customerEmail,
          createdBy: QuoteCreatedBy.HUMAN,
          title: original.title,
          // A revision is a new offer: valid for the usual period from today,
          // not until the date the old one ran out.
          validUntil,
          paymentTerms: original.paymentTerms,
          leadTime: original.leadTime,
          currency: original.currency,
          prompt: original.prompt,
          items: original.items,
          subtotalAmount: original.subtotalAmount,
          discountAmount: original.discountAmount,
          taxAmount: original.taxAmount,
          totalAmount: original.totalAmount,
          termsAndConditions: original.termsAndConditions,
          notes: original.notes,
          billingSchedule: original.billingSchedule,
          proofRequired: original.proofRequired,
          version: original.version + 1,
          parentQuoteId: original.id,
          status: QuoteStatus.DRAFT,
          workflowId: null,
        });
        const saved = await repo.save(revision);
        await carryProofsOver(manager, tenantId, original.id, saved.id);
        return saved;
      })
      .then(async (saved) => {
        // Outside the transaction: a workflow that starts for a revision that
        // then rolls back would wait for a signal forever.
        await this.startWorkflow(saved);
        return saved;
      });
  }

  /** Records the workflow id only once the workflow is actually running. */
  private async startWorkflow(quote: Quote): Promise<void> {
    let started: string;
    try {
      const client = await this.temporalService.getClient();
      const handle = await client.workflow.start(quoteWorkflow, {
        taskQueue: 'quotes-queue',
        workflowId: `quote-${quote.id}`,
        args: [
          {
            quoteId: quote.id,
            tenantId: quote.tenantId,
            mode: 'HUMAN',
            title: quote.title,
            items: quote.items,
            totalAmount: Number(quote.totalAmount),
          },
        ],
      });
      started = handle.workflowId;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Temporal workflow start deferred/failed: ${msg}`);
      return;
    }
    await this.quoteRepository.update(
      { id: quote.id, tenantId: quote.tenantId },
      { workflowId: started },
    );
    quote.workflowId = started;
  }

  private async orderExists(
    quoteId: string,
    manager = this.quoteRepository.manager,
  ): Promise<boolean> {
    const rows: unknown[] = await manager.query(
      `SELECT 1 FROM "sales_orders" WHERE "quote_id" = $1 LIMIT 1`,
      [quoteId],
    );
    return rows.length > 0;
  }

  readEnquiry(tenantId: string, userId: string, file?: UploadedFileLike) {
    if (!this.rfqCosting)
      throw new BadRequestException('RFQ extraction unavailable');
    return this.rfqCosting.readDocument(tenantId, userId, file);
  }

  private async dashboardCurrency(tenantId: string) {
    const org = await this.organizationRepository?.findOne({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    if (!org?.baseCurrency)
      throw new NotFoundException('Organization currency unavailable');
    return org.baseCurrency;
  }

  async dashboardQuotes(tenantId: string) {
    return quoteSummary(
      this.quoteRepository,
      tenantId,
      await this.dashboardCurrency(tenantId),
    );
  }

  async dashboardInvoices(tenantId: string) {
    return invoiceSummary(
      this.invoiceRepository,
      tenantId,
      await this.dashboardCurrency(tenantId),
    );
  }

  async findAllQuotes(tenantId: string): Promise<Quote[]> {
    return this.quoteRepository.find({
      where: { tenantId },
      order: { createdAt: 'DESC' },
    });
  }

  /** One quote by its number, any case; null when there is none. */
  async findQuoteByNumber(
    tenantId: string,
    quoteNumber: string,
  ): Promise<Quote | null> {
    return this.quoteRepository
      .createQueryBuilder('q')
      .where('q.tenantId = :tenantId', { tenantId })
      .andWhere('upper(q.quoteNumber) = :number', {
        number: quoteNumber.trim().toUpperCase(),
      })
      .getOne();
  }

  /**
   * Quotes still open for a customer whose name contains `name`, newest
   * first: the ones a purchase order from them could be answering.
   */
  async findOpenQuotesForCustomer(
    tenantId: string,
    name: string,
    limit = 10,
  ): Promise<Quote[]> {
    const pattern = `%${name
      .trim()
      .toLowerCase()
      .replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return this.quoteRepository
      .createQueryBuilder('q')
      .where('q.tenantId = :tenantId', { tenantId })
      .andWhere('q.status IN (:...statuses)', {
        statuses: [QuoteStatus.DRAFT, QuoteStatus.AWAITING_APPROVAL],
      })
      .andWhere("lower(q.customerName) LIKE :pattern ESCAPE '\\'", { pattern })
      .orderBy('q.createdAt', 'DESC')
      .take(limit)
      .getMany();
  }

  async findQuoteById(tenantId: string, id: string): Promise<Quote> {
    const quote = await this.quoteRepository.findOne({
      where: { id, tenantId },
    });

    if (!quote) {
      throw new NotFoundException(`Quote with ID ${id} not found`);
    }

    return quote;
  }

  async getPdf(
    tenantId: string,
    id: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const quote = await this.findQuoteById(tenantId, id);
    const organization = await this.organizationRepository?.findOne({
      where: { id: tenantId },
    });
    const customer = quote.customerId
      ? await this.quoteRepository.manager
          .getRepository(Customer)
          .findOne({ where: { id: quote.customerId, tenantId } })
      : null;
    const template =
      await this.documentTemplatesService?.resolveForDocumentType(
        tenantId,
        'QUOTE',
      );

    const address = organization
      ? formatOrganizationAddress(organization).join(', ') || undefined
      : undefined;

    const logoUrl =
      organization?.logoData && organization?.logoContentType
        ? `data:${organization.logoContentType};base64,${organization.logoData.toString('base64')}`
        : undefined;

    // A quote with no terms of its own prints the playbook's, once set.
    const terms =
      quote.termsAndConditions?.trim() ||
      (await playbookTermsForQuote(this.quoteRepository.manager, tenantId));

    const docData: UniversalDocumentData = {
      type: 'QUOTE',
      number: quote.quoteNumber || quote.id,
      status: quote.status,
      issuedAt: quote.createdAt,
      validUntil: quote.validUntil || undefined,
      currency: quote.currency || 'USD',
      organization: {
        name: organization?.legalName || organization?.name || 'Your Company',
        address,
        taxId: organization?.taxId || undefined,
        phone: organization?.phone || undefined,
        email: organization?.email || undefined,
        website: organization?.website || undefined,
        logoUrl,
        country: organization?.country || undefined,
      },
      party: {
        name: quote.customerName || 'Customer',
        address: customer ? formatCustomerAddress(customer) : undefined,
        email: quote.customerEmail || customer?.email || undefined,
        phone: customer?.phone || undefined,
        taxId: customer?.taxId || undefined,
      },
      items: (quote.items || []).map((item) => ({
        code: documentLineCode(item),
        description: item.description || '',
        descriptionAr: item.descriptionAr || undefined,
        quantity: item.quantity != null ? Number(item.quantity) : undefined,
        unit: item.uom || undefined,
        unitPrice: item.unitPrice != null ? Number(item.unitPrice) : undefined,
        discount: item.discount != null ? Number(item.discount) : undefined,
        taxRate: item.taxRate != null ? Number(item.taxRate) : undefined,
        amount:
          item.subtotal != null
            ? Number(item.subtotal)
            : item.quantity != null && item.unitPrice != null
              ? Number(item.quantity) * Number(item.unitPrice)
              : undefined,
      })),
      totals: {
        subtotal: Number(quote.subtotalAmount || 0),
        discounts: Number(quote.discountAmount || 0),
        taxes: quoteDocumentTaxes(quote.items, Number(quote.taxAmount || 0)),
        total: Number(quote.totalAmount || 0),
      },
      notes: [quote.notes, terms].filter(Boolean).join('\n\n') || undefined,
      paymentTerms: quote.paymentTerms || undefined,
      leadTime: quote.leadTime || undefined,
    };

    const config = template?.config ?? DEFAULT_DOCUMENT_TEMPLATE_CONFIG;
    const localized =
      (await this.documentLocalization?.localize(
        tenantId,
        quote.customerId,
        docData,
        config,
      )) ?? docData;
    const buffer = this.pdfRenderer
      ? await this.pdfRenderer.render(localized, config)
      : Buffer.from('');

    return {
      buffer,
      filename: `${quote.quoteNumber || `quote-${quote.id}`}.pdf`,
    };
  }

  async findAllInvoices(tenantId: string): Promise<Invoice[]> {
    const invoices = await this.invoiceRepository.find({
      where: { tenantId },
      order: { issuedAt: 'DESC' },
    });
    return this.withQuoteNumbers(tenantId, invoices);
  }

  /**
   * Fills in each invoice's `quoteNumber` from the quote it was raised off.
   *
   * One query for the whole page rather than a relation on the entity, which
   * would drag the quote's line items and cost model into every invoice list.
   */
  private async withQuoteNumbers(
    tenantId: string,
    invoices: Invoice[],
  ): Promise<Invoice[]> {
    const quoteIds = [
      ...new Set(invoices.map((i) => i.quoteId).filter(Boolean)),
    ];
    if (quoteIds.length === 0) return invoices;

    const quotes = await this.quoteRepository.find({
      where: { tenantId, id: In(quoteIds) },
      select: { id: true, quoteNumber: true },
    });
    const numbers = new Map(quotes.map((q) => [q.id, q.quoteNumber]));

    for (const invoice of invoices) {
      invoice.quoteNumber = numbers.get(invoice.quoteId) ?? null;
    }
    return invoices;
  }
}

/** How long a quote is valid when nothing else says: what the editor offers a new quote. */
export const DEFAULT_QUOTE_VALIDITY_DAYS = 30;

/**
 * The validity date of a new revision: today (UAE calendar) plus the shop's
 * reply-terms validity when it has set one, else the editor's 30 days.
 * Stored as UTC midnight of that day, like every other `validUntil`.
 */
async function revisionValidUntil(
  manager: EntityManager,
  tenantId: string,
  today: Date = new Date(),
): Promise<Date> {
  let days = DEFAULT_QUOTE_VALIDITY_DAYS;
  try {
    const policy = await manager
      .getRepository(CostingPolicy)
      .findOne({ where: { tenantId } });
    const set = Number(policy?.quotingPlaybook?.replyTerms?.validityDays);
    if (Number.isInteger(set) && set > 0) days = set;
  } catch {
    // No playbook to read: the editor's default.
  }
  return new Date(addCalendarDays(documentDay(today), days));
}

/** How many sequence values createQuote tries before giving up on a clash. */
const MAX_NUMBER_ATTEMPTS = 5;

/** Reads a quote `FOR UPDATE` inside the caller's transaction. */
async function lockQuote(
  manager: EntityManager,
  tenantId: string,
  id: string,
): Promise<Quote> {
  const quote = await manager
    .getRepository(Quote)
    .createQueryBuilder('q')
    .setLock('pessimistic_write')
    .where('q.id = :id', { id })
    .andWhere('q.tenant_id = :tenantId', { tenantId })
    .getOne();
  if (!quote) throw new NotFoundException(`Quote with ID ${id} not found`);
  return quote;
}

/** A Postgres unique violation, optionally on one named constraint/index. */
function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const e = err as {
    code?: string;
    constraint?: string;
    driverError?: { code?: string; constraint?: string };
  };
  const code = e?.code ?? e?.driverError?.code;
  const name = e?.constraint ?? e?.driverError?.constraint;
  return code === '23505' && (!constraint || name === constraint);
}

/**
 * Whether an update alters what the customer would be agreeing to.
 *
 * Compared by value, not by presence: the editor sends every field on every
 * save, and a save that changes nothing must not lock an accepted quote or
 * kill a link the customer is about to use. Cost is ignored — it is re-derived
 * from the catalog on every save and is never shown to the customer.
 */
export function changesCommercialTerms(
  quote: Quote,
  payload: UpdateQuotePayload,
): boolean {
  const differs = (next: unknown, current: unknown) =>
    next !== undefined &&
    JSON.stringify(next ?? null) !== JSON.stringify(current ?? null);
  const customerView = (items: QuoteLineItem[] | null | undefined) =>
    (items ?? []).map((item) => [
      item.type ?? 'product',
      item.description ?? '',
      Number(item.quantity) || 0,
      item.uom ?? null,
      Number(item.unitPrice) || 0,
      Number(item.discount) || 0,
      Number(item.taxRate) || 0,
    ]);
  const day = (value: string | Date | null | undefined) =>
    value ? new Date(value).toISOString().slice(0, 10) : null;

  return (
    (payload.items !== undefined &&
      differs(customerView(payload.items), customerView(quote.items))) ||
    (payload.billingSchedule !== undefined &&
      differs(
        normaliseScheduleForCompare(payload.billingSchedule),
        quote.billingSchedule,
      )) ||
    differs(payload.currency, quote.currency) ||
    differs(payload.paymentTerms, quote.paymentTerms) ||
    (payload.leadTime !== undefined &&
      storedLeadTime(payload.leadTime) !== (quote.leadTime ?? null)) ||
    (payload.validUntil !== undefined &&
      day(payload.validUntil) !== day(quote.validUntil)) ||
    differs(payload.termsAndConditions, quote.termsAndConditions) ||
    differs(payload.customerId, quote.customerId) ||
    differs(payload.customerName, quote.customerName)
  );
}

/** The lead time as it is kept: a line of text, or nothing. */
function storedLeadTime(text: string | null | undefined): string | null {
  return text?.trim().slice(0, 120).trim() || null;
}

function normaliseScheduleForCompare(
  stages: BillingStage[] | null | undefined,
): BillingStage[] | null {
  try {
    return normaliseSchedule(stages);
  } catch {
    // Invalid input is a change; the save itself will then refuse it.
    return [] as BillingStage[];
  }
}

/**
 * Terms as they are stored. An invoice takes its due date from them, so text
 * that gives none is refused; a quote that already holds some (saved before
 * this was checked) can still be saved with it unchanged.
 */
function storedPaymentTerms(terms: string, current?: string): string {
  const stored = normalisePaymentTerms(terms);
  if (stored) return stored;
  if (current !== undefined && terms === current) return terms;
  throw new BadRequestException(
    `"${terms}" is not payment terms an invoice can take a due date from. Use immediate, net_<days> (for example net_30) or end_of_month.`,
  );
}

/**
 * A schedule of exactly the default is stored as null, so "no schedule" has
 * one representation and old quotes and new ones read the same. Anything else
 * must be valid on the way in; approval checks again, since the request that
 * saved it may have come from an older client.
 */
function normaliseSchedule(
  stages: BillingStage[] | null | undefined,
): BillingStage[] | null {
  if (!stages || stages.length === 0) return null;
  const cleaned = stages.map((stage) => ({
    kind: stage.kind,
    label:
      String(stage.label ?? '')
        .trim()
        .slice(0, 120) || 'Stage',
    percent: Math.round(Number(stage.percent) * 1000) / 1000,
    ...(stage.amount != null && Number(stage.amount) > 0
      ? { amount: Math.round(Number(stage.amount) * 100) / 100 }
      : {}),
    trigger: stage.trigger ?? 'MANUAL',
  })) as BillingStage[];

  const problems = validateBillingSchedule(cleaned);
  if (
    cleaned.some((s) => !['DEPOSIT', 'MILESTONE', 'FINAL'].includes(s.kind))
  ) {
    problems.push(
      'Each stage must be a deposit, a milestone or the final stage.',
    );
  }
  if (problems.length) {
    throw new BadRequestException(problems.join(' '));
  }
  if (
    cleaned.length === 1 &&
    cleaned[0].percent === 100 &&
    cleaned[0].trigger === 'ON_APPROVAL'
  ) {
    return null;
  }
  return cleaned;
}
