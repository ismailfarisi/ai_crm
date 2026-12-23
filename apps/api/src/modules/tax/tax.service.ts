import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Between,
  In,
  IsNull,
  Not,
  QueryFailedError,
  Repository,
} from 'typeorm';
import {
  buildVat201,
  expectedUaeRate,
  isUaeVatMode,
  type Emirate,
  type Vat201Dto,
  type Vat201PurchaseInput,
  type Vat201SaleInput,
  resolveTaxCode,
  scaleBreakdown,
  taxBreakdown,
  type LineTaxDecision,
  type QuoteLineItem,
  type SalesTaxPreviewDto,
  type TaxBreakdownLine,
  type TaxCodeDto,
  type TaxCodePayload,
  type TaxKind,
  type TaxParty,
  type TaxReportDto,
  type TaxReportRow,
  type TaxRuleDto,
  type TaxRulePayload,
  type VatStatus,
  treatmentAllowed,
  treatmentIsReverseCharge,
} from '@saas/shared';
import { CatalogItem } from '../catalog/entities/catalog-item.entity';
import { Customer } from '../customers/entities/customer.entity';
import { CreditNote } from '../credits/entities/credit-note.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { Branch } from '../organizations/entities/branch.entity';
import { SupplierBill } from '../payables/entities/supplier-bill.entity';
import { ExpenseClaim } from '../finance/entities/expense-claim.entity';
import { Supplier } from '../purchasing/entities/supplier.entity';
import { Invoice, InvoiceStatus } from '../quotes/entities/invoice.entity';
import { TaxCode, TaxRule } from './entities/tax.entity';

const POSTGRES_UNIQUE_VIOLATION = '23505';
const cents = (n: number) => Math.round((n + Number.EPSILON) * 100);

export const toTaxCodeDto = (row: TaxCode): TaxCodeDto => ({
  id: row.id,
  code: row.code,
  name: row.name,
  rate: row.rate,
  kind: row.kind,
  isReverseCharge: row.isReverseCharge,
  treatment: row.treatment,
  ledgerAccountId: row.ledgerAccountId,
  isActive: row.isActive,
});

const toTaxRuleDto = (row: TaxRule): TaxRuleDto => ({
  id: row.id,
  kind: row.kind,
  country: row.country,
  requiresTaxId: row.requiresTaxId,
  taxCodeId: row.taxCodeId,
  priority: row.priority,
});

/**
 * A document's tax breakdown, from what it stores or — for documents from
 * before tax codes — from its lines, scaled to the tax it actually charged.
 */
export function breakdownForInvoice(invoice: Invoice): TaxBreakdownLine[] {
  if (invoice.taxBreakdown?.length) return invoice.taxBreakdown;
  const derived = taxBreakdown(
    (invoice.items ?? [])
      .filter((item) => (item.type ?? 'product') === 'product')
      .map((item) => ({
        net: Number(item.subtotal) || 0,
        rate: Number(item.taxRate) || 0,
        taxCodeId: item.taxCodeId ?? null,
        code: item.taxCode ?? null,
        reverseCharge: item.taxReverseCharge,
      })),
  );
  if (!derived.length) return [];
  return scaleBreakdown(derived, {
    net: Number(invoice.subtotalAmount),
    tax: Number(invoice.taxAmount),
  });
}

@Injectable()
export class TaxService {
  constructor(
    @InjectRepository(TaxCode) private readonly codes: Repository<TaxCode>,
    @InjectRepository(TaxRule) private readonly rules: Repository<TaxRule>,
    @InjectRepository(Customer)
    private readonly customers: Repository<Customer>,
    @InjectRepository(Supplier)
    private readonly suppliers: Repository<Supplier>,
    @InjectRepository(CatalogItem)
    private readonly catalogItems: Repository<CatalogItem>,
    @InjectRepository(Invoice) private readonly invoices: Repository<Invoice>,
    @InjectRepository(CreditNote)
    private readonly creditNotes: Repository<CreditNote>,
    @InjectRepository(SupplierBill)
    private readonly bills: Repository<SupplierBill>,
    @InjectRepository(Organization)
    private readonly organizations: Repository<Organization>,
    @InjectRepository(ExpenseClaim)
    private readonly claims: Repository<ExpenseClaim>,
  ) {}

  /* ------------------------------------------------------------------ *
   * Codes and rules
   * ------------------------------------------------------------------ */

  async listCodes(tenantId: string): Promise<TaxCodeDto[]> {
    const rows = await this.codes.find({
      where: { tenantId },
      order: { kind: 'ASC', code: 'ASC' },
    });
    return rows.map(toTaxCodeDto);
  }

  async createCode(
    tenantId: string,
    payload: TaxCodePayload,
  ): Promise<TaxCodeDto> {
    const input = await this.assertCodeShape(tenantId, payload);
    try {
      return toTaxCodeDto(
        await this.codes.save(this.codes.create({ tenantId, ...input })),
      );
    } catch (err) {
      throw this.duplicate(
        err,
        `A ${input.kind.toLowerCase()} tax code ${input.code} already exists`,
      );
    }
  }

  /**
   * Rate changes are allowed but do not reach back: documents store the rate
   * and breakdown they were issued with. Only quotes priced after the change
   * pick it up.
   */
  async updateCode(
    tenantId: string,
    id: string,
    payload: TaxCodePayload,
  ): Promise<TaxCodeDto> {
    const input = await this.assertCodeShape(tenantId, payload, {
      update: true,
    });
    const row = await this.codes.findOne({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('Tax code not found');
    Object.assign(row, input);
    try {
      return toTaxCodeDto(await this.codes.save(row));
    } catch (err) {
      throw this.duplicate(
        err,
        `A ${input.kind.toLowerCase()} tax code ${input.code} already exists`,
      );
    }
  }

  async listRules(tenantId: string): Promise<TaxRuleDto[]> {
    const rows = await this.rules.find({
      where: { tenantId },
      order: { kind: 'ASC', country: 'ASC' },
    });
    return rows.map(toTaxRuleDto);
  }

  async createRule(
    tenantId: string,
    input: TaxRulePayload,
  ): Promise<TaxRuleDto> {
    const code = await this.codes.findOne({
      where: { id: input.taxCodeId, tenantId },
    });
    if (!code) throw new NotFoundException('Tax code not found');
    if (code.kind !== input.kind) {
      throw new BadRequestException(
        `${code.code} is a ${code.kind.toLowerCase()} code and cannot be used for ${input.kind.toLowerCase()}`,
      );
    }
    try {
      return toTaxRuleDto(
        await this.rules.save(this.rules.create({ tenantId, ...input })),
      );
    } catch (err) {
      throw this.duplicate(
        err,
        `There is already a ${input.kind.toLowerCase()} rule for ${input.country}${input.requiresTaxId ? ' with a tax number' : ''}`,
      );
    }
  }

  async deleteRule(tenantId: string, id: string): Promise<void> {
    const result = await this.rules.delete({ id, tenantId });
    if (!result.affected) throw new NotFoundException('Tax rule not found');
  }

  /* ------------------------------------------------------------------ *
   * Applying
   * ------------------------------------------------------------------ */

  /**
   * Puts the right tax code on every priced line of a quote.
   *
   * The customer's rule decides the treatment. A catalog item's own code
   * still applies under a standard-rate rule — zero-rated books stay
   * zero-rated at home — but a reverse-charge or zero-rated rule overrides
   * it, because an export is an export whatever is being exported.
   *
   * With no rules and no item codes, lines come back exactly as they went in.
   * A code id the client sent is never trusted: it is re-resolved here or
   * dropped.
   */
  async applyToLines(
    tenantId: string,
    items: QuoteLineItem[],
    customerId: string | null,
  ): Promise<QuoteLineItem[]> {
    const [codes, rules] = await Promise.all([
      this.codes.find({ where: { tenantId, kind: 'SALES', isActive: true } }),
      this.rules.find({ where: { tenantId, kind: 'SALES' } }),
    ]);
    const codeById = new Map(codes.map((c) => [c.id, c]));

    const catalogIds = [
      ...new Set(
        items
          .map((i) => i.catalogItemId)
          .filter((v): v is string => Boolean(v)),
      ),
    ];
    const catalog = catalogIds.length
      ? await this.catalogItems.find({
          where: { tenantId, id: In(catalogIds) },
        })
      : [];
    const itemCode = new Map(catalog.map((c) => [c.id, c.taxCodeId]));

    const party = await this.partyForCustomer(tenantId, customerId);
    const resolved = party
      ? resolveTaxCode(
          party,
          'SALES',
          rules.map(toTaxRuleDto),
          codes.map(toTaxCodeDto),
        )
      : null;
    const ruleCode = resolved ? (codeById.get(resolved.code.id) ?? null) : null;

    return items.map((item) => {
      if ((item.type ?? 'product') !== 'product') return item;
      const rest = { ...item };
      delete rest.taxCodeId;
      delete rest.taxCode;
      delete rest.taxReverseCharge;

      const ownCode = item.catalogItemId
        ? codeById.get(itemCode.get(item.catalogItemId) ?? '')
        : undefined;
      const overriding =
        ruleCode && (ruleCode.isReverseCharge || Number(ruleCode.rate) === 0);
      const chosen = overriding ? ruleCode : (ownCode ?? ruleCode);
      if (!chosen) return rest;

      return {
        ...rest,
        taxCodeId: chosen.id,
        taxCode: chosen.code,
        taxRate: chosen.isReverseCharge ? 0 : Number(chosen.rate),
        taxReverseCharge: chosen.isReverseCharge,
      };
    });
  }

  /**
   * What `applyToLines` will do to a quote's lines, so the editor shows the
   * tax before the first save instead of changing the total after it. The
   * same code decides both, by running it on one line of each kind.
   */
  async salesTaxFor(
    tenantId: string,
    customerId: string | null,
    catalogItemIds: string[],
  ): Promise<SalesTaxPreviewDto> {
    const probe = (id: string, catalogItemId?: string): QuoteLineItem => ({
      id,
      type: 'product',
      description: '',
      ...(catalogItemId ? { catalogItemId } : {}),
    });
    const ids = [...new Set(catalogItemIds)];
    const [typed, ...items] = await this.applyToLines(
      tenantId,
      [probe('typed'), ...ids.map((id) => probe(id, id))],
      customerId,
    );
    const decision = (line: QuoteLineItem): LineTaxDecision | null =>
      line.taxCodeId
        ? {
            taxCodeId: line.taxCodeId,
            taxCode: line.taxCode ?? '',
            taxRate: Number(line.taxRate) || 0,
            taxReverseCharge: Boolean(line.taxReverseCharge),
          }
        : null;
    return {
      typed: decision(typed),
      items: Object.fromEntries(items.map((line) => [line.id, decision(line)])),
    };
  }

  /** The purchase code for a supplier, from the purchase rules. */
  async purchaseCodeForSupplier(
    tenantId: string,
    supplierId: string,
  ): Promise<TaxCode | null> {
    const supplier = await this.suppliers.findOne({
      where: { id: supplierId, tenantId },
    });
    if (!supplier) return null;
    const [codes, rules] = await Promise.all([
      this.codes.find({
        where: { tenantId, kind: 'PURCHASE', isActive: true },
      }),
      this.rules.find({ where: { tenantId, kind: 'PURCHASE' } }),
    ]);
    const resolved = resolveTaxCode(
      await this.taxParty(tenantId, supplier),
      'PURCHASE',
      rules.map(toTaxRuleDto),
      codes.map(toTaxCodeDto),
    );
    return resolved
      ? (codes.find((c) => c.id === resolved.code.id) ?? null)
      : null;
  }

  /**
   * The purchase code a new bill defaults to.
   *
   * The purchase rules see only the supplier: in UAE VAT mode a supplier
   * outside the UAE falls to the `*` rule, reverse charge, which the VAT201
   * reports in Box 3 as imported *services*. Goods bought from abroad are
   * imports (Box 6), so when the bill is for goods — it bills purchase-order
   * lines for materials, or is against an order for them — a reverse-charge
   * default becomes the tenant's import-of-goods code. A bill for services or
   * unordered charges keeps reverse charge. Only the default changes: a code
   * chosen on the bill is never second-guessed.
   */
  async purchaseCodeForBill(
    tenantId: string,
    supplierId: string,
    bill: { goods: boolean },
  ): Promise<TaxCode | null> {
    const code = await this.purchaseCodeForSupplier(tenantId, supplierId);
    if (!bill.goods || code?.treatment !== 'REVERSE_CHARGE') return code;
    const imports = await this.codes.find({
      where: {
        tenantId,
        kind: 'PURCHASE',
        treatment: 'IMPORT_GOODS',
        isActive: true,
      },
    });
    return imports.find((c) => c.code === 'IM') ?? imports[0] ?? code;
  }

  /**
   * The purchase code a document carries — the one chosen, else the supplier's
   * from the purchase rules — and the percentage it adds to a net amount.
   * Reverse-charge codes add nothing (the buyer self-accounts); exempt and
   * zero-rated codes have a rate of 0.
   */
  async purchaseTaxFor(
    tenantId: string,
    taxCodeId: string | null | undefined,
    supplierId: string | null | undefined,
  ): Promise<{ code: TaxCode | null; rate: number }> {
    const code = taxCodeId
      ? await this.findCode(tenantId, taxCodeId, 'PURCHASE')
      : supplierId
        ? await this.purchaseCodeForSupplier(tenantId, supplierId)
        : null;
    const rate =
      code && !code.isReverseCharge ? Math.max(0, Number(code.rate) || 0) : 0;
    return { code, rate };
  }

  async findCode(
    tenantId: string,
    id: string,
    kind: TaxKind,
  ): Promise<TaxCode> {
    const code = await this.codes.findOne({ where: { id, tenantId, kind } });
    if (!code)
      throw new NotFoundException(
        `That ${kind.toLowerCase()} tax code does not exist`,
      );
    return code;
  }

  private async partyForCustomer(
    tenantId: string,
    customerId: string | null,
  ): Promise<TaxParty | null> {
    if (!customerId) return null;
    const customer = await this.customers.findOne({
      where: { id: customerId, tenantId },
    });
    return customer ? this.taxParty(tenantId, customer) : null;
  }

  /**
   * The party as the tax rules should see it.
   *
   * In UAE VAT mode the party's VAT status, not its free-text country, says
   * whether it is at home: a registered or unregistered party is in the UAE
   * even when its country was never filled in, so it must not fall through to
   * the `*` rule (zero-rated sale, reverse-charge purchase). Only a party
   * marked outside the UAE keeps its own country. Elsewhere nothing changes.
   */
  private async taxParty(
    tenantId: string,
    party: {
      country: string | null;
      taxId: string | null;
      vatStatus: VatStatus;
    },
  ): Promise<TaxParty> {
    if (party.vatStatus !== 'OUTSIDE_UAE') {
      const organization = await this.organizations.findOne({
        where: { id: tenantId },
      });
      if (organization && isUaeVatMode(organization)) {
        return { country: 'AE', taxId: party.taxId };
      }
    }
    return { country: party.country, taxId: party.taxId };
  }

  /* ------------------------------------------------------------------ *
   * The report
   * ------------------------------------------------------------------ */

  /**
   * Output and input tax for a period, by code.
   *
   * Sales are counted when invoiced and credits when issued, each in its own
   * period — a credit in March for a January sale reduces March's output tax,
   * which is how a return is filed. Purchases are counted when the bill is
   * approved, the point at which it becomes a liability in these books.
   *
   * An expense claim with a tax code is a purchase too: counted when it is
   * approved, and taken back out in the period it is rejected in if that
   * happens afterwards. A voided invoice is treated the same way: counted
   * when issued, taken back out in the period it is voided in.
   */
  async report(tenantId: string, from: Date, to: Date): Promise<TaxReportDto> {
    const { invoices, voided, credits, bills, claims, purchaseCodes } =
      await this.periodDocuments(tenantId, from, to);

    const output = new Accumulator();
    // Reported in base currency, at the rate each document was posted at —
    // the figure that reached the tax account.
    for (const invoice of invoices) {
      output.add(breakdownForInvoice(invoice), 1, invoice.fxRate ?? 1);
    }
    // A void comes back out in the period it was voided in, as the ledger's
    // reversing entry does.
    for (const invoice of voided) {
      output.add(breakdownForInvoice(invoice), -1, invoice.fxRate ?? 1);
    }
    for (const credit of credits) {
      output.add(credit.taxBreakdown ?? [], -1, credit.fxRate ?? 1);
    }

    const input = new Accumulator();
    // Reverse-charge purchases are due as output tax as well as recovered as
    // input tax: the buyer self-assessed both. Kept apart from sales so
    // `reverseChargeNet` still means sales whose customer accounts for it.
    const selfAssessed = new Accumulator();
    const purchaseById = new Map(purchaseCodes.map((c) => [c.id, c]));
    for (const bill of bills) {
      const code = bill.taxCodeId
        ? purchaseById.get(bill.taxCodeId)
        : undefined;
      const line = {
        taxCodeId: code?.id ?? null,
        code: code?.code ?? 'Uncoded',
        rate: code ? Number(code.rate) : 0,
        reverseCharge: code?.isReverseCharge ?? false,
        net: Number(bill.subtotalAmount),
      };
      const rc = Number(bill.reverseChargeTax) || 0;
      input.add(
        [
          {
            ...line,
            // Blocked input tax was paid but cannot be reclaimed.
            tax:
              code?.treatment === 'BLOCKED'
                ? 0
                : Number(bill.taxAmount) + (line.reverseCharge ? rc : 0),
          },
        ],
        1,
        bill.fxRate ?? 1,
      );
      if (line.reverseCharge && rc > 0) {
        selfAssessed.add([{ ...line, tax: rc }], 1, bill.fxRate ?? 1);
      }
    }

    for (const { claim, sign } of claims) {
      const code = purchaseById.get(claim.taxCodeId ?? '');
      const line = {
        taxCodeId: code?.id ?? null,
        code: code?.code ?? 'Uncoded',
        rate: code ? Number(code.rate) : 0,
        reverseCharge: code?.isReverseCharge ?? false,
        // The value before VAT; blocked VAT is not part of it either.
        net: Number(claim.amount) - Number(claim.taxAmount),
      };
      const rc = Number(claim.reverseChargeTax) || 0;
      // What was posted to the tax account at approval, not the code today.
      input.add(
        [{ ...line, tax: Number(claim.recoverableTax) + rc }],
        sign,
        claim.fxRate || 1,
      );
      if (rc > 0) {
        selfAssessed.add([{ ...line, tax: rc }], sign, claim.fxRate || 1);
      }
    }

    const salesRows = output.rows();
    const outputRows = [...salesRows, ...selfAssessed.rows()];
    const inputRows = input.rows();
    const outputTax = sum(outputRows.map((r) => r.tax));
    const inputTax = sum(inputRows.map((r) => r.tax));
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      output: outputRows,
      input: inputRows,
      outputTax,
      inputTax,
      netPayable: sum([outputTax, -inputTax]),
      reverseChargeNet: sum(
        salesRows.filter((r) => r.reverseCharge).map((r) => r.net),
      ),
    };
  }

  /**
   * The VAT201 for a period, in AED, at the rate each document was posted at.
   *
   * Only in UAE VAT mode: the boxes, the emirate split and the dirham amounts
   * mean nothing for a tenant filing anywhere else. Same documents and dates
   * as `report`, so the two always agree on the tax payable.
   */
  async vat201(tenantId: string, from: Date, to: Date): Promise<Vat201Dto> {
    const organization = await this.organizations.findOne({
      where: { id: tenantId },
    });
    if (!organization || !isUaeVatMode(organization)) {
      throw new ConflictException(
        'The VAT201 is available once the organization is in UAE VAT mode: country UAE, a valid TRN and AED as the base currency.',
      );
    }
    const { invoices, voided, credits, bills, claims, purchaseCodes } =
      await this.periodDocuments(tenantId, from, to);
    const salesCodes = await this.codes.find({
      where: { tenantId, kind: 'SALES' },
    });
    const salesById = new Map(salesCodes.map((c) => [c.id, c]));
    const purchaseById = new Map(purchaseCodes.map((c) => [c.id, c]));
    const headOffice = await this.organizations.manager
      .getRepository(Branch)
      .findOne({ where: { tenantId, isHeadOffice: true } });

    const aed = (n: number, rate: number) => cents(n * rate) / 100;
    const sales: Vat201SaleInput[] = [];
    const addSales = (
      lines: TaxBreakdownLine[],
      rate: number,
      creditNote: boolean,
      sign: 1 | -1 = creditNote ? -1 : 1,
    ) => {
      for (const line of lines) {
        const code = line.taxCodeId ? salesById.get(line.taxCodeId) : undefined;
        sales.push({
          treatment:
            code?.treatment ?? (line.reverseCharge ? 'REVERSE_CHARGE' : null),
          rate: Number(line.rate) || 0,
          net: sign * aed(Number(line.net) || 0, rate),
          tax: sign * aed(Number(line.tax) || 0, rate),
          creditNote,
        });
      }
    };
    for (const invoice of invoices)
      addSales(breakdownForInvoice(invoice), invoice.fxRate ?? 1, false);
    for (const credit of credits)
      addSales(credit.taxBreakdown ?? [], credit.fxRate ?? 1, true);
    // A void reverses the sale in the period it is voided in. Voided within
    // the same return it simply nets out; voided later it adjusts an earlier
    // period's tax, as a credit note does.
    for (const invoice of voided) {
      const issuedHere =
        invoice.issuedAt != null &&
        invoice.issuedAt >= from &&
        invoice.issuedAt <= to;
      addSales(
        breakdownForInvoice(invoice),
        invoice.fxRate ?? 1,
        !issuedHere,
        -1,
      );
    }

    const purchases: Vat201PurchaseInput[] = bills.map((bill) => {
      const code = bill.taxCodeId
        ? purchaseById.get(bill.taxCodeId)
        : undefined;
      const rate = bill.fxRate ?? 1;
      return {
        treatment: code?.treatment ?? null,
        rate: code ? Number(code.rate) : 0,
        net: aed(Number(bill.subtotalAmount), rate),
        tax: aed(Number(bill.taxAmount), rate),
        selfAssessed: aed(Number(bill.reverseChargeTax) || 0, rate),
      };
    });

    // Staff-paid purchases sit in the same boxes as bills. One rejected after
    // approval comes back out, negative, in the period it was rejected in.
    for (const { claim, sign } of claims) {
      const code = purchaseById.get(claim.taxCodeId ?? '');
      const rate = claim.fxRate || 1;
      purchases.push({
        treatment: code?.treatment ?? null,
        rate: code ? Number(code.rate) : 0,
        net: sign * aed(Number(claim.amount) - Number(claim.taxAmount), rate),
        tax: sign * aed(Number(claim.recoverableTax), rate),
        selfAssessed: sign * aed(Number(claim.reverseChargeTax) || 0, rate),
      });
    }

    return buildVat201({
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      emirate: (headOffice?.emirate as Emirate | null) ?? null,
      sales,
      purchases,
    });
  }

  /** The documents a return for [from, to] is made of. */
  private async periodDocuments(tenantId: string, from: Date, to: Date) {
    if (!(to > from))
      throw new BadRequestException(
        'The end of the period must be after the start',
      );
    const [invoices, credits, bills, posted, reversed, purchaseCodes, voided] =
      await Promise.all([
        // An invoice stays in the period it was issued in even once voided:
        // the void reverses it in the ledger on the day it is voided, and so
        // here, below. One cancelled with no void date cannot be placed in a
        // period, so it stays out as before.
        this.invoices.find({
          where: [
            {
              tenantId,
              issuedAt: Between(from, to),
              status: Not(InvoiceStatus.CANCELLED),
            },
            {
              tenantId,
              issuedAt: Between(from, to),
              status: InvoiceStatus.CANCELLED,
              voidedAt: Not(IsNull()),
            },
          ],
        }),
        this.creditNotes.find({
          where: { tenantId, status: 'ISSUED', issuedAt: Between(from, to) },
        }),
        this.bills.find({
          where: {
            tenantId,
            approvedAt: Between(from, to),
            status: In(['APPROVED', 'PARTIALLY_PAID', 'PAID']),
          },
        }),
        // Claims with a tax code only: one without carries no VAT and stays
        // out of the return, as every claim did before claims had codes.
        this.claims.find({
          where: {
            tenantId,
            taxCodeId: Not(IsNull()),
            taxPostedAt: Between(from, to),
          },
        }),
        this.claims.find({
          where: {
            tenantId,
            taxCodeId: Not(IsNull()),
            taxPostedAt: Not(IsNull()),
            taxReversedAt: Between(from, to),
          },
        }),
        this.codes.find({ where: { tenantId, kind: 'PURCHASE' } }),
        this.invoices.find({
          where: {
            tenantId,
            status: InvoiceStatus.CANCELLED,
            issuedAt: Not(IsNull()),
            voidedAt: Between(from, to),
          },
        }),
      ]);
    const claims = [
      ...posted.map((claim) => ({ claim, sign: 1 as const })),
      ...reversed.map((claim) => ({ claim, sign: -1 as const })),
    ];
    return { invoices, voided, credits, bills, claims, purchaseCodes };
  }

  /**
   * Checks a code before it is stored, and returns it as it should be stored.
   *
   * In UAE VAT mode the treatment decides: it must be there, allowed for the
   * kind, at the rate the treatment carries, and it — not the checkbox —
   * says whether the code is reverse charge. A purchase reverse charge or
   * import is 5% (the self-assessed tax); a sales reverse charge is a 0%
   * notice. Elsewhere the EU rule stands: reverse charge is 0%.
   *
   * An update that deactivates a code skips the UAE checks: a legacy code
   * whose rate matches no treatment must still be retirable, and an inactive
   * code is never offered on a document.
   */
  private async assertCodeShape(
    tenantId: string,
    input: TaxCodePayload,
    { update = false }: { update?: boolean } = {},
  ): Promise<TaxCodePayload> {
    const organization = await this.organizations.findOne({
      where: { id: tenantId },
    });
    if (!organization || !isUaeVatMode(organization)) {
      if (input.isReverseCharge && Number(input.rate) !== 0) {
        throw new BadRequestException(
          'A reverse charge code is charged at 0% — the customer accounts for the tax',
        );
      }
      return input;
    }
    if (update && input.isActive === false) return input;

    const { kind, treatment } = input;
    if (!treatment) {
      throw new BadRequestException('Choose a VAT treatment for this code');
    }
    if (!treatmentAllowed(kind, treatment)) {
      throw new BadRequestException(
        'That VAT treatment is not available for this kind of tax code',
      );
    }
    const rate = expectedUaeRate(kind, treatment);
    if (Number(input.rate) !== rate) {
      throw new BadRequestException(
        `${treatment} codes are charged at ${rate}%`,
      );
    }
    return {
      ...input,
      isReverseCharge:
        kind === 'PURCHASE'
          ? treatmentIsReverseCharge(treatment)
          : treatment === 'REVERSE_CHARGE',
    };
  }

  private duplicate(err: unknown, message: string): unknown {
    const code = (err as { code?: string }).code;
    return err instanceof QueryFailedError && code === POSTGRES_UNIQUE_VIOLATION
      ? new ConflictException(message)
      : err;
  }
}

const sum = (values: number[]) =>
  cents(values.reduce((s, v) => s + cents(v), 0) / 100) / 100;

class Accumulator {
  private readonly groups = new Map<
    string,
    TaxReportRow & { netC: number; taxC: number }
  >();

  add(lines: TaxBreakdownLine[], sign: 1 | -1, rate = 1): void {
    const seen = new Set<string>();
    for (const line of lines) {
      const key = `${line.taxCodeId ?? line.code}|${line.rate}|${line.reverseCharge}`;
      const g = this.groups.get(key) ?? {
        taxCodeId: line.taxCodeId,
        code: line.code,
        rate: line.rate,
        reverseCharge: line.reverseCharge,
        net: 0,
        tax: 0,
        documents: 0,
        netC: 0,
        taxC: 0,
      };
      g.netC += sign * cents(line.net * rate);
      g.taxC += sign * cents(line.tax * rate);
      if (!seen.has(key)) g.documents += 1;
      seen.add(key);
      this.groups.set(key, g);
    }
  }

  rows(): TaxReportRow[] {
    return [...this.groups.values()]
      .map(({ netC, taxC, ...g }) => ({
        ...g,
        net: netC / 100,
        tax: taxC / 100,
      }))
      .sort((a, b) => b.rate - a.rate || a.code.localeCompare(b.code));
  }
}
