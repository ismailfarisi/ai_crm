import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import { randomUUID } from 'crypto';
import {
  buildEInvoice,
  CREDIT_REASON_PROBLEM,
  E_INVOICE_TRANSITIONS,
  eInvoiceIsOut,
  emirateFromText,
  formatPaymentTerms,
  isPricedQuoteLine,
  isUaeCountry,
  quoteLineSubtotal,
  todayInDubai,
  type CreditReasonCode,
  type EInvoiceDocumentType,
  type EInvoiceDto,
  type EInvoiceInput,
  type EInvoiceLine,
  type EInvoiceListItemDto,
  type EInvoiceResult,
  type EInvoiceSettingsDto,
  type EInvoiceSettingsPayload,
  type EInvoiceStateDto,
  type EInvoiceStatusPayload,
  type PrepareEInvoicePayload,
  type VatTreatment,
} from '@saas/shared';
import {
  CreditNote,
  CreditNoteLine,
} from '../credits/entities/credit-note.entity';
import { Customer } from '../customers/entities/customer.entity';
import { Branch } from '../organizations/entities/branch.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { Invoice, InvoiceStatus } from '../quotes/entities/invoice.entity';
import { TaxCode } from '../tax/entities/tax.entity';
import { EInvoice, EInvoiceSettings } from './entities/e-invoice.entity';

/** The most recent documents the list shows. */
const LIST_LIMIT = 200;

/**
 * Turns issued invoices and credit notes into UAE e-invoice files, and keeps
 * where each stands with the Accredited Service Provider.
 *
 * Kerf does not send them: a person uploads the file and records the answer.
 * A provider's API, once there is one, moves the same statuses.
 *
 * Works on entities only, never on the modules that own them, so quotes and
 * credits can depend on e-invoices without a cycle.
 */
@Injectable()
export class EInvoicesService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async getSettings(tenantId: string): Promise<EInvoiceSettingsDto | null> {
    const row = await this.settingsRow(this.dataSource.manager, tenantId);
    return row && toSettingsDto(row);
  }

  async saveSettings(
    tenantId: string,
    input: EInvoiceSettingsPayload,
  ): Promise<EInvoiceSettingsDto> {
    const repo = this.dataSource.getRepository(EInvoiceSettings);
    const existing = await repo.findOne({ where: { tenantId } });
    const row = existing
      ? Object.assign(existing, input)
      : repo.create({ tenantId, ...input });
    return toSettingsDto(await repo.save(row));
  }

  /** Issued documents since the start date, newest first. */
  async list(
    tenantId: string,
    types: EInvoiceDocumentType[],
  ): Promise<EInvoiceListItemDto[]> {
    const settings = await this.getSettings(tenantId);
    if (!settings || types.length === 0) return [];
    const rows: Array<
      Omit<EInvoiceListItemDto, 'amount' | 'issuedAt'> & {
        amount: string;
        issuedAt: Date;
      }
    > = await this.dataSource.query(
      `SELECT d.*, e."status"
         FROM (
           SELECT 'INVOICE' AS "documentType", i."id" AS "documentId",
                  i."invoice_number" AS "documentNumber", i."id" AS "invoiceId",
                  i."customer_name" AS "customerName", i."currency",
                  i."amount", i."issued_at" AS "issuedAt"
             FROM "invoices" i
            WHERE i."tenant_id" = $1 AND i."status" <> 'CANCELLED'
           UNION ALL
           SELECT 'CREDIT_NOTE', c."id", c."credit_note_number", c."invoice_id",
                  c."customer_name", c."currency", c."total_amount", c."issued_at"
             FROM "credit_notes" c
            WHERE c."tenant_id" = $1 AND c."status" = 'ISSUED'
         ) d
         LEFT JOIN "e_invoices" e
           ON e."tenant_id" = $1 AND e."document_type" = d."documentType"
          AND e."document_id" = d."documentId"
        WHERE (d."issuedAt" AT TIME ZONE 'Asia/Dubai')::date >= $2::date
          AND d."documentType" = ANY($3::text[])
        ORDER BY d."issuedAt" DESC
        LIMIT ${LIST_LIMIT}`,
      [tenantId, settings.startDate, types],
    );
    return rows.map((r) => ({
      ...r,
      amount: Number(r.amount),
      issuedAt: r.issuedAt.toISOString(),
    }));
  }

  /** Where one document stands, or what it still needs. */
  async state(
    tenantId: string,
    documentType: EInvoiceDocumentType,
    documentId: string,
  ): Promise<EInvoiceStateDto> {
    const manager = this.dataSource.manager;
    const organization = await this.organization(manager, tenantId);
    if (!isUaeCountry(organization.country)) {
      return { applies: false, eInvoice: null, problems: [], warnings: [] };
    }
    const row = await manager
      .getRepository(EInvoice)
      .findOne({ where: { tenantId, documentType, documentId } });
    const eInvoice = row && toDto(row);
    if (eInvoiceIsOut(row?.status)) {
      return { applies: true, eInvoice, problems: [], warnings: [] };
    }
    const { result } = await this.build(manager, tenantId, organization, {
      documentType,
      documentId,
      creditReason: row?.creditReason ?? null,
      uuid: row?.id ?? randomUUID(),
    });
    return {
      applies: true,
      eInvoice,
      // The reason is chosen in the same step that makes the file, so it is
      // not something to go and fix first.
      problems: row?.creditReason
        ? result.problems
        : result.problems.filter((p) => p.message !== CREDIT_REASON_PROBLEM),
      warnings: result.warnings,
    };
  }

  /** Makes the file, or makes it again if it has not gone out. */
  async prepare(
    tenantId: string,
    actorId: string,
    input: PrepareEInvoicePayload,
  ): Promise<EInvoiceDto> {
    const { documentType, documentId } = input;
    return this.dataSource.transaction(async (manager) => {
      const organization = await this.organization(manager, tenantId);
      if (!isUaeCountry(organization.country)) {
        throw new BadRequestException(
          'E-invoices are for businesses in the United Arab Emirates',
        );
      }
      // Holds off a void, or a second click, until this is done.
      await this.lockDocument(manager, tenantId, documentType, documentId);
      const repo = manager.getRepository(EInvoice);
      const existing = await repo.findOne({
        where: { tenantId, documentType, documentId },
      });
      if (existing && eInvoiceIsOut(existing.status)) {
        throw new ConflictException(
          `${existing.documentNumber} has already been sent as an e-invoice`,
        );
      }
      const creditReason =
        documentType === 'CREDIT_NOTE'
          ? (input.creditReason ?? existing?.creditReason ?? null)
          : null;
      const id = existing?.id ?? randomUUID();
      const { result, number } = await this.build(
        manager,
        tenantId,
        organization,
        { documentType, documentId, creditReason, uuid: id },
      );
      if (!result.xml) {
        throw new UnprocessableEntityException(
          result.problems.map((p) => p.message).join('. '),
        );
      }
      const saved = await repo.save(
        Object.assign(existing ?? repo.create({ id, tenantId }), {
          documentType,
          documentId,
          documentNumber: number,
          status: 'READY' as const,
          creditReason,
          xml: result.xml,
          reference: null,
          message: null,
          sentAt: null,
          createdById: actorId,
        }),
      );
      return toDto(saved);
    });
  }

  async findOne(tenantId: string, id: string): Promise<EInvoiceDto> {
    return toDto(await this.row(this.dataSource.manager, tenantId, id));
  }

  async xml(
    tenantId: string,
    id: string,
  ): Promise<{ xml: string; filename: string }> {
    const row = await this.dataSource.getRepository(EInvoice).findOne({
      where: { id, tenantId },
      select: { id: true, xml: true, documentNumber: true },
    });
    if (!row) throw new NotFoundException('E-invoice not found');
    return {
      xml: row.xml,
      filename: `${row.documentNumber.replace(/[^\w.-]+/g, '-')}.xml`,
    };
  }

  /** Records what the provider said. */
  async setStatus(
    tenantId: string,
    id: string,
    input: EInvoiceStatusPayload,
  ): Promise<EInvoiceDto> {
    return this.dataSource.transaction(async (manager) => {
      const found = await this.row(manager, tenantId, id);
      await this.lockDocument(
        manager,
        tenantId,
        found.documentType,
        found.documentId,
      );
      // Read again under the lock: someone may have moved it meanwhile.
      const row = await this.row(manager, tenantId, id);
      if (!E_INVOICE_TRANSITIONS[row.status].includes(input.status)) {
        throw new ConflictException(
          `${row.documentNumber} is ${row.status.toLowerCase()} and cannot be marked ${input.status.toLowerCase()}`,
        );
      }
      row.status = input.status;
      row.reference = input.reference ?? row.reference;
      row.message = input.message;
      if (input.status === 'SENT') row.sentAt = new Date();
      if (input.status === 'READY') {
        row.sentAt = null;
        row.reference = null;
      }
      return toDto(await manager.getRepository(EInvoice).save(row));
    });
  }

  /* ---------------------------------------------------------------- */

  private async build(
    manager: EntityManager,
    tenantId: string,
    organization: Organization,
    of: {
      documentType: EInvoiceDocumentType;
      documentId: string;
      creditReason: CreditReasonCode | null;
      uuid: string;
    },
  ): Promise<{ result: EInvoiceResult; number: string }> {
    const document =
      of.documentType === 'INVOICE'
        ? await this.invoiceInput(manager, tenantId, of.documentId)
        : await this.creditInput(manager, tenantId, of.documentId);
    const { customerId, ...rest } = document;
    const [settings, branches, customer] = await Promise.all([
      this.settingsRow(manager, tenantId),
      manager.getRepository(Branch).find({
        where: { tenantId, isActive: true },
        order: { isHeadOffice: 'DESC', name: 'ASC' },
      }),
      customerId
        ? // A deleted customer's past invoices still have to be reported.
          manager.getRepository(Customer).findOne({
            where: { id: customerId, tenantId },
            withDeleted: true,
          })
        : null,
    ]);
    const result = buildEInvoice({
      ...rest,
      type: of.documentType,
      uuid: of.uuid,
      creditReason: of.creditReason,
      seller: {
        name: organization.legalName || organization.name,
        country: organization.country,
        trn: organization.taxId,
        legalIdType: settings?.legalIdType ?? null,
        legalId: organization.registrationNumber,
        legalIdAuthority: settings?.legalIdAuthority ?? null,
        street: organization.addressLine1,
        street2: organization.addressLine2,
        city: organization.city,
        postalCode: organization.postalCode,
        emirate:
          branches[0]?.emirate ??
          emirateFromText(organization.region) ??
          emirateFromText(organization.city),
      },
      buyer: {
        name: customer?.companyName ?? rest.customerName,
        country: customer?.country ?? null,
        trn: customer?.taxId ?? null,
        legalIdType: customer?.legalIdType ?? null,
        legalId: customer?.legalId ?? null,
        legalIdAuthority: customer?.legalIdAuthority ?? null,
        street: customer?.addressLine1 ?? null,
        street2: customer?.addressLine2 ?? null,
        city: customer?.city ?? null,
        postalCode: customer?.postalCode ?? null,
        emirate: customer?.emirate ?? null,
      },
    });
    return { result, number: rest.number };
  }

  private async invoiceInput(
    manager: EntityManager,
    tenantId: string,
    id: string,
  ): Promise<DocumentInput> {
    const invoice = await manager
      .getRepository(Invoice)
      .findOne({ where: { id, tenantId } });
    if (!invoice) throw new NotFoundException('Invoice not found');
    if (invoice.status === InvoiceStatus.CANCELLED) {
      throw new BadRequestException(
        `${invoice.invoiceNumber} is voided, so it has no e-invoice`,
      );
    }
    const items = (invoice.items ?? []).filter(isPricedQuoteLine);
    const treatments = await this.treatments(
      manager,
      tenantId,
      items.map((i) => i.taxCodeId),
    );
    return {
      number: invoice.invoiceNumber,
      customerId: invoice.customerId,
      customerName: invoice.customerName,
      issueDate: todayInDubai(new Date(invoice.issuedAt)),
      dueDate: invoice.dueDate ? todayInDubai(new Date(invoice.dueDate)) : null,
      paymentTerms: invoice.paymentTerms
        ? formatPaymentTerms(invoice.paymentTerms)
        : null,
      currency: invoice.currency,
      fxRate: Number(invoice.fxRate) || 1,
      lines: items.map((item) => ({
        description: item.description,
        sku: item.sku,
        quantity: Number(item.quantity) || 0,
        uom: item.uom,
        unitPrice: Number(item.unitPrice) || 0,
        net: item.subtotal ?? quoteLineSubtotal(item),
        taxRate: Number(item.taxRate) || 0,
        treatment: item.taxReverseCharge
          ? 'REVERSE_CHARGE'
          : (treatments.get(item.taxCodeId ?? '') ?? null),
      })),
      subtotal: Number(invoice.subtotalAmount),
      tax: Number(invoice.taxAmount),
      total: Number(invoice.amount),
    };
  }

  private async creditInput(
    manager: EntityManager,
    tenantId: string,
    id: string,
  ): Promise<DocumentInput> {
    const note = await manager
      .getRepository(CreditNote)
      .findOne({ where: { id, tenantId } });
    if (!note) throw new NotFoundException('Credit note not found');
    if (note.status !== 'ISSUED' || !note.creditNoteNumber || !note.issuedAt) {
      throw new BadRequestException('Issue the credit note first');
    }
    const [rows, invoice] = await Promise.all([
      manager.getRepository(CreditNoteLine).find({
        where: { creditNoteId: note.id, tenantId },
        order: { sequence: 'ASC' },
      }),
      manager
        .getRepository(Invoice)
        .findOne({ where: { id: note.invoiceId, tenantId } }),
    ]);
    const treatments = await this.treatments(
      manager,
      tenantId,
      rows.map((r) => r.taxCodeId),
    );
    return {
      number: note.creditNoteNumber,
      customerId: note.customerId ?? invoice?.customerId ?? null,
      customerName: note.customerName,
      issueDate: todayInDubai(new Date(note.issuedAt)),
      dueDate: null,
      paymentTerms: null,
      currency: note.currency,
      fxRate: Number(note.fxRate) || 1,
      lines: rows.map((r) => ({
        description: r.description,
        quantity: Number(r.qty),
        unitPrice: Number(r.unitPrice),
        net: Number(r.net),
        taxRate: Number(r.taxRate),
        treatment: r.reverseCharge
          ? 'REVERSE_CHARGE'
          : (treatments.get(r.taxCodeId ?? '') ?? null),
      })),
      subtotal: Number(note.subtotalAmount),
      tax: Number(note.taxAmount),
      total: Number(note.totalAmount),
      originalInvoice: invoice && {
        number: invoice.invoiceNumber,
        issueDate: todayInDubai(new Date(invoice.issuedAt)),
      },
    };
  }

  private async treatments(
    manager: EntityManager,
    tenantId: string,
    codeIds: Array<string | null | undefined>,
  ): Promise<Map<string, VatTreatment | null>> {
    const ids = [...new Set(codeIds.filter((v): v is string => Boolean(v)))];
    if (!ids.length) return new Map();
    const codes = await manager
      .getRepository(TaxCode)
      .find({ where: { tenantId, id: In(ids) } });
    return new Map(codes.map((c) => [c.id, c.treatment]));
  }

  /** Voiding an invoice takes the same lock, so the two cannot cross. */
  private async lockDocument(
    manager: EntityManager,
    tenantId: string,
    documentType: EInvoiceDocumentType,
    id: string,
  ): Promise<void> {
    const entity = documentType === 'INVOICE' ? Invoice : CreditNote;
    const locked = await manager
      .getRepository<Invoice | CreditNote>(entity)
      .createQueryBuilder('d')
      .setLock('pessimistic_write')
      .where('d.id = :id AND d.tenant_id = :tenantId', { id, tenantId })
      .getOne();
    if (!locked) {
      throw new NotFoundException(
        documentType === 'INVOICE'
          ? 'Invoice not found'
          : 'Credit note not found',
      );
    }
    if (locked.status === 'CANCELLED') {
      throw new BadRequestException(
        'It has been voided, so it has no e-invoice',
      );
    }
  }

  private async row(
    manager: EntityManager,
    tenantId: string,
    id: string,
  ): Promise<EInvoice> {
    const row = await manager
      .getRepository(EInvoice)
      .findOne({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('E-invoice not found');
    return row;
  }

  private settingsRow(manager: EntityManager, tenantId: string) {
    return manager
      .getRepository(EInvoiceSettings)
      .findOne({ where: { tenantId } });
  }

  private async organization(
    manager: EntityManager,
    tenantId: string,
  ): Promise<Organization> {
    const organization = await manager
      .getRepository(Organization)
      .findOne({ where: { id: tenantId } });
    if (!organization) throw new NotFoundException('Organization not found');
    return organization;
  }
}

type DocumentInput = Omit<
  EInvoiceInput,
  'type' | 'uuid' | 'seller' | 'buyer' | 'creditReason'
> & { customerId: string | null; customerName: string; lines: EInvoiceLine[] };

const toSettingsDto = (row: EInvoiceSettings): EInvoiceSettingsDto => ({
  legalIdType: row.legalIdType,
  legalIdAuthority: row.legalIdAuthority,
  startDate: row.startDate,
  providerName: row.providerName,
});

const toDto = (row: EInvoice): EInvoiceDto => ({
  id: row.id,
  documentType: row.documentType,
  documentId: row.documentId,
  documentNumber: row.documentNumber,
  status: row.status,
  creditReason: row.creditReason,
  reference: row.reference,
  message: row.message,
  sentAt: row.sentAt?.toISOString() ?? null,
  updatedAt: row.updatedAt.toISOString(),
});
