/**
 * UAE e-invoices: an invoice or credit note as Peppol PINT AE XML (UBL 2.1).
 *
 * Pure, so the same input always gives the same file. It never guesses: what
 * the standard requires and Kerf does not hold comes back as a problem in
 * plain words, and there is no XML until every problem is fixed.
 *
 * Follows PINT AE billing 1.0 (docs.peppol.eu/poac/ae). Comments such as
 * `ibr-147-ae` name the published rule a piece of code satisfies.
 */
import type { Emirate, VatTreatment } from '../tax/uae';
import { EMIRATES, isValidTrn, normaliseTrn } from '../tax/uae';
import { normaliseCountry } from '../tax/tax';

/** What kind of document a legal registration number comes from. */
export const LEGAL_ID_TYPES = ['TL', 'EID', 'PAS', 'CD'] as const;
export type LegalIdType = (typeof LEGAL_ID_TYPES)[number];
export const LEGAL_ID_TYPE_LABELS: Record<LegalIdType, string> = {
  TL: 'Trade licence',
  EID: 'Emirates ID',
  PAS: 'Passport',
  CD: 'Cabinet decision',
};

/** Why a credit note was issued, from the VAT law (Article 61) and PINT AE. */
export const CREDIT_REASON_CODES = [
  'DL8.61.1.A',
  'DL8.61.1.B',
  'DL8.61.1.C',
  'DL8.61.1.D',
  'DL8.61.1.E',
  'VD',
] as const;
export type CreditReasonCode = (typeof CREDIT_REASON_CODES)[number];
export const CREDIT_REASON_LABELS: Record<CreditReasonCode, string> = {
  'DL8.61.1.A': 'The supply was cancelled',
  'DL8.61.1.B': 'The VAT treatment changed because the supply changed',
  'DL8.61.1.C': 'The agreed price changed',
  'DL8.61.1.D': 'The goods or services were returned',
  'DL8.61.1.E': 'VAT was charged or applied in error',
  VD: 'Volume discount',
};

export type EInvoiceDocumentType = 'INVOICE' | 'CREDIT_NOTE';

export interface EInvoiceParty {
  name: string | null;
  /** ISO code or a country name. */
  country: string | null;
  trn: string | null;
  legalIdType: LegalIdType | null;
  legalId: string | null;
  /** Who issued the licence; for a passport, the two-letter country code. */
  legalIdAuthority: string | null;
  street: string | null;
  street2: string | null;
  city: string | null;
  postalCode: string | null;
  emirate: Emirate | null;
}

export interface EInvoiceLine {
  description: string;
  sku?: string | null;
  quantity: number;
  uom?: string | null;
  unitPrice: number;
  /** Untaxed amount after the line's discount, to the cent, as printed. */
  net: number;
  taxRate: number;
  /** From the line's tax code; null when it has none. */
  treatment: VatTreatment | null;
}

export interface EInvoiceInput {
  type: EInvoiceDocumentType;
  uuid: string;
  number: string;
  /** 'YYYY-MM-DD' in the UAE. */
  issueDate: string;
  dueDate: string | null;
  paymentTerms: string | null;
  currency: string;
  /** AED for one unit of `currency`. */
  fxRate: number;
  seller: EInvoiceParty;
  buyer: EInvoiceParty;
  lines: EInvoiceLine[];
  /** The document's own totals. The file states these or is not made. */
  subtotal: number;
  tax: number;
  total: number;
  creditReason?: CreditReasonCode | null;
  /** The invoice a credit note corrects. */
  originalInvoice?: { number: string; issueDate: string } | null;
}

export interface EInvoiceProblem {
  where: 'COMPANY' | 'CUSTOMER' | 'DOCUMENT';
  message: string;
}

export interface EInvoiceResult {
  problems: EInvoiceProblem[];
  /** Worth a look, but the file is valid without it. */
  warnings: string[];
  xml: string | null;
}

/** Its own constant: screens ask for the reason instead of listing it. */
export const CREDIT_REASON_PROBLEM = 'Choose why the credit note was issued';

/** Predefined Peppol addresses: the document is reported, not delivered. */
const ENDPOINT_NOT_ON_NETWORK = '9900000098';
const ENDPOINT_EXPORT = '9900000099';

/** UN/ECE Rec 20 codes for Kerf's units. Anything else goes out as "piece". */
const UNIT_CODES: Record<string, string> = {
  units: 'H87', items: 'H87', pieces: 'H87', sets: 'SET', pairs: 'PR', thousand: 'MIL',
  kg: 'KGM', g: 'GRM', tonne: 'TNE', lb: 'LBR', oz: 'ONZ',
  m: 'MTR', cm: 'CMT', mm: 'MMT', km: 'KMT', ft: 'FOT', in: 'INH', 'linear m': 'LM',
  'm²': 'MTK', 'cm²': 'CMK', 'ft²': 'FTK', sheet: 'XST',
  l: 'LTR', ml: 'MLT', 'm³': 'MTQ', gal: 'GLL',
  box: 'XBX', carton: 'XCT', pallet: 'XPX', roll: 'XRO', reel: 'XRL', drum: 'XDR', bag: 'XBG', packages: 'XPK',
  hours: 'HUR', days: 'DAY', weeks: 'WEE', months: 'MON', services: 'C62', licenses: 'C62',
};
export const eInvoiceUnitCode = (uom: string | null | undefined): string =>
  UNIT_CODES[(uom ?? '').trim().toLowerCase()] ?? 'H87';

type Category = 'S' | 'Z' | 'O';

const cents = (n: number) => Math.round((n + Number.EPSILON * Math.sign(n)) * 100);
const round2 = (n: number) => cents(n) / 100;
/** Prices and quantities carry up to six decimals (ibr-002-ae). */
const upTo6 = (n: number) => String(Number(n.toFixed(6)));
const money = (n: number) => round2(n).toFixed(2);

/** Text for XML: escaped, and without the control characters XML forbids. */
const esc = (value: string) =>
  value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const text = (v: string | null | undefined) => (v ?? '').trim();

/** `<cbc:Name attr="…">value</cbc:Name>`, or nothing for an empty value. */
const cbc = (name: string, value: string | null | undefined, attrs = '') =>
  text(value) ? `<cbc:${name}${attrs}>${esc(text(value))}</cbc:${name}>` : '';
const cac = (name: string, ...children: string[]) => {
  const body = children.join('');
  return body ? `<cac:${name}>${body}</cac:${name}>` : '';
};

export function buildEInvoice(input: EInvoiceInput): EInvoiceResult {
  const problems: EInvoiceProblem[] = [];
  const warnings: string[] = [];
  const need = (where: EInvoiceProblem['where'], ok: unknown, message: string) => {
    if (!ok) problems.push({ where, message });
  };

  const isCredit = input.type === 'CREDIT_NOTE';
  const { seller, buyer } = input;
  const buyerCountry = normaliseCountry(buyer.country);
  const buyerInUae = buyerCountry === 'AE';

  checkParty('COMPANY', seller, true, need);
  need('COMPANY', isValidTrn(seller.trn), 'Add your 15-digit TRN');
  need('CUSTOMER', buyerCountry, "Set the customer's country");
  checkParty('CUSTOMER', buyer, buyerInUae, need);
  if (buyerInUae && text(buyer.trn)) {
    need('CUSTOMER', isValidTrn(buyer.trn), "The customer's TRN is not 15 digits");
  } else if (buyerInUae) {
    warnings.push(
      'The customer has no TRN, so this is reported to the FTA but not delivered to them electronically. Sales to private individuals do not need an e-invoice for now.',
    );
  }
  if (isCredit) {
    need('DOCUMENT', input.creditReason, CREDIT_REASON_PROBLEM);
    need(
      'DOCUMENT',
      input.creditReason === 'VD' || input.originalInvoice,
      'The invoice this credit note corrects was not found',
    );
  }

  /* ---- lines ---- */

  const priced = input.lines.map((line, i) => ({
    ...line,
    net: round2(line.net),
    category: categoryOf(line, i + 1, need),
  }));
  // A line that takes money off is an allowance on the document: the standard
  // does not accept a negative price.
  const lines = priced.filter((l) => l.net >= 0 && l.unitPrice >= 0);
  const allowances = priced
    .filter((l) => !(l.net >= 0 && l.unitPrice >= 0))
    .map((l) => ({ amount: -l.net, reason: text(l.description) || 'Discount', category: l.category }));
  need('DOCUMENT', lines.length > 0, 'There are no priced lines');

  // Splitting an order into stages can leave the lines a cent or two off the
  // total that was billed. State that as rounding; anything more is a fault.
  const sum = (rows: { net: number }[]) => round2(rows.reduce((s, r) => s + r.net, 0));
  const lineTotal = sum(lines);
  const drift = round2(input.subtotal - sum(priced));
  if (drift !== 0 && lines.length > 0) {
    if (Math.abs(cents(drift)) <= Math.max(2, priced.length)) {
      const largest = lines.reduce((a, b) => (b.net > a.net ? b : a));
      allowances.push({ amount: -drift, reason: 'Rounding', category: largest.category });
    } else {
      need('DOCUMENT', false, `The lines add up to ${money(sum(priced))}, not the ${money(input.subtotal)} on the document`);
    }
  }

  /* ---- VAT per category ---- */

  const categories = (['S', 'Z', 'O'] as const)
    .filter((c) => lines.some((l) => l.category === c) || allowances.some((a) => a.category === c))
    .map((category) => {
      const net = round2(
        sum(lines.filter((l) => l.category === category)) -
          allowances.filter((a) => a.category === category).reduce((s, a) => s + a.amount, 0),
      );
      return { category, net, tax: category === 'S' ? round2(input.tax) : 0 };
    });
  const standard = categories.find((c) => c.category === 'S');
  // aligned-ibrp-s-09 allows two cents between the VAT and 5% of the net.
  need(
    'DOCUMENT',
    Math.abs(cents(input.tax) - cents((standard?.net ?? 0) * 0.05)) <= 2,
    `The VAT of ${money(input.tax)} is not 5% of the ${money(standard?.net ?? 0)} charged at the standard rate`,
  );
  need(
    'DOCUMENT',
    cents(input.total) === cents(input.subtotal) + cents(input.tax),
    'The total is not the subtotal plus VAT',
  );
  need('DOCUMENT', input.currency === 'AED' || input.fxRate > 0, 'There is no exchange rate to AED');

  if (problems.length > 0) return { problems, warnings, xml: null };

  /* ---- the file ---- */

  const cur = ` currencyID="${esc(input.currency)}"`;
  const foreign = input.currency !== 'AED';
  const toAed = (n: number) => money(foreign ? n * input.fxRate : n);
  // Nothing on it is within the scope of VAT: a commercial invoice (480), or
  // its credit note (81), rather than a tax invoice.
  const outOfScope = categories.every((c) => c.category === 'O');
  const isExport = !buyerInUae && !standard;
  const taxCategory = (name: string, category: Category) =>
    cac(name, cbc('ID', category), category === 'O' ? '' : cbc('Percent', category === 'S' ? '5' : '0'), VAT_SCHEME);

  const root = isCredit ? 'CreditNote' : 'Invoice';
  const totalAllowance = round2(allowances.filter((a) => a.amount > 0).reduce((s, a) => s + a.amount, 0));
  const totalCharge = round2(-allowances.filter((a) => a.amount < 0).reduce((s, a) => s + a.amount, 0));

  const body = [
    cbc('CustomizationID', 'urn:peppol:pint:billing-1@ae-1'),
    cbc('ProfileID', 'urn:peppol:bis:billing'),
    cbc('ProfileExecutionID', isExport ? '00000001' : '00000000'),
    cbc('ID', input.number),
    cbc('UUID', input.uuid),
    cbc('IssueDate', input.issueDate),
    isCredit
      ? cbc('CreditNoteTypeCode', outOfScope ? '81' : '381')
      : cbc('DueDate', input.dueDate ?? input.issueDate) + cbc('InvoiceTypeCode', outOfScope ? '480' : '380'),
    cbc('DocumentCurrencyCode', input.currency),
    foreign ? cbc('TaxCurrencyCode', 'AED') : '',
    isCredit ? cac('DiscrepancyResponse', cbc('ResponseCode', input.creditReason)) : '',
    // A volume discount must not name one invoice (ibr-055-ae).
    isCredit && input.creditReason !== 'VD' && input.originalInvoice
      ? cac(
          'BillingReference',
          cac(
            'InvoiceDocumentReference',
            cbc('ID', input.originalInvoice.number),
            cbc('IssueDate', input.originalInvoice.issueDate),
          ),
        )
      : '',
    foreign
      ? cac(
          'AdditionalDocumentReference',
          cbc('ID', 'AED'),
          cbc('DocumentTypeCode', 'aedtotal-incl-vat'),
          cbc('DocumentDescription', `AED ${toAed(input.total)}`),
        )
      : '',
    cac('AccountingSupplierParty', party(seller, tinOf(seller.trn)!)),
    cac(
      'AccountingCustomerParty',
      party(buyer, (buyerInUae && tinOf(buyer.trn)) || (isExport ? ENDPOINT_EXPORT : ENDPOINT_NOT_ON_NETWORK)),
    ),
    isExport ? cac('Delivery', cac('DeliveryLocation', address('Address', buyer))) : '',
    isCredit ? '' : cac('PaymentMeans', '<cbc:PaymentMeansCode name="Instrument not defined">1</cbc:PaymentMeansCode>'),
    cac('PaymentTerms', cbc('Note', input.paymentTerms)),
    ...allowances.map((a) =>
      cac(
        'AllowanceCharge',
        cbc('ChargeIndicator', a.amount < 0 ? 'true' : 'false'),
        cbc('AllowanceChargeReason', a.reason),
        cbc('Amount', money(Math.abs(a.amount)), cur),
        taxCategory('TaxCategory', a.category),
      ),
    ),
    foreign
      ? cac(
          'TaxExchangeRate',
          cbc('SourceCurrencyCode', input.currency),
          cbc('TargetCurrencyCode', 'AED'),
          cbc('CalculationRate', upTo6(input.fxRate)),
        )
      : '',
    cac(
      'TaxTotal',
      cbc('TaxAmount', money(input.tax), cur),
      cbc('TaxIncludedIndicator', 'false'),
      ...categories.map((c) =>
        cac(
          'TaxSubtotal',
          cbc('TaxableAmount', money(c.net), cur),
          cbc('TaxAmount', money(c.tax), cur),
          taxCategory('TaxCategory', c.category),
        ),
      ),
    ),
    foreign ? cac('TaxTotal', cbc('TaxAmount', toAed(input.tax), ' currencyID="AED"')) : '',
    cac(
      'LegalMonetaryTotal',
      cbc('LineExtensionAmount', money(lineTotal), cur),
      cbc('TaxExclusiveAmount', money(input.subtotal), cur),
      cbc('TaxInclusiveAmount', money(input.total), cur),
      totalAllowance > 0 ? cbc('AllowanceTotalAmount', money(totalAllowance), cur) : '',
      totalCharge > 0 ? cbc('ChargeTotalAmount', money(totalCharge), cur) : '',
      cbc('PayableAmount', money(input.total), cur),
    ),
    ...lines.map((line, i) => {
      const unit = ` unitCode="${eInvoiceUnitCode(line.uom)}"`;
      const price = Number(line.unitPrice.toFixed(6));
      const quantity = Number(line.quantity.toFixed(6));
      // The line's discount, and any rounding in it, so that quantity x price
      // less this is exactly the amount printed (ibr-147-ae).
      const off = round2(round2(quantity * price) - line.net);
      const vat = line.category === 'S' ? round2(line.net * 0.05) : 0;
      const description = text(line.description) || text(line.sku) || 'Item';
      return cac(
        isCredit ? 'CreditNoteLine' : 'InvoiceLine',
        cbc('ID', String(i + 1)),
        cbc(isCredit ? 'CreditedQuantity' : 'InvoicedQuantity', upTo6(quantity), unit),
        cbc('LineExtensionAmount', money(line.net), cur),
        off !== 0
          ? cac(
              'AllowanceCharge',
              cbc('ChargeIndicator', off < 0 ? 'true' : 'false'),
              cbc('AllowanceChargeReason', off < 0 ? 'Rounding' : 'Discount'),
              cbc('Amount', money(Math.abs(off)), cur),
            )
          : '',
        cac(
          'Item',
          cbc('Description', description),
          cbc('Name', (text(line.sku) || description.split('\n')[0]).slice(0, 200)),
          text(line.sku) ? cac('SellersItemIdentification', cbc('ID', line.sku)) : '',
          taxCategory('ClassifiedTaxCategory', line.category),
        ),
        cac(
          'Price',
          cbc('PriceAmount', upTo6(price), cur),
          cbc('BaseQuantity', '1', unit),
          cac(
            'AllowanceCharge',
            cbc('ChargeIndicator', 'false'),
            cbc('Amount', '0', cur),
            cbc('BaseAmount', upTo6(price), cur),
          ),
        ),
        cac(
          'ItemPriceExtension',
          cbc('Amount', toAed(line.net + vat), ' currencyID="AED"'),
          cac('TaxTotal', cbc('TaxAmount', toAed(vat), ' currencyID="AED"')),
        ),
      );
    }),
  ].join('');

  return {
    problems,
    warnings,
    xml:
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      `<${root} xmlns="urn:oasis:names:specification:ubl:schema:xsd:${root}-2"` +
      ' xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"' +
      ' xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">' +
      `${body}</${root}>\n`,
  };
}

const VAT_SCHEME = '<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>';

type Need = (where: EInvoiceProblem['where'], ok: unknown, message: string) => void;

function checkParty(where: 'COMPANY' | 'CUSTOMER', p: EInvoiceParty, inUae: boolean, need: Need) {
  const whose = where === 'COMPANY' ? 'your' : "the customer's";
  need(where, text(p.name), `Add ${whose} legal name`);
  need(where, text(p.street), `Add ${whose} address (line 1)`);
  need(where, text(p.city), `Add ${whose} city`);
  if (inUae) need(where, p.emirate && EMIRATES.includes(p.emirate), `Set ${whose} emirate`);
  need(where, text(p.legalId), `Add ${whose} trade licence or registration number`);
  if (!text(p.legalId)) return;
  need(where, p.legalIdType, `Say what kind of document ${whose} registration number comes from`);
  if (p.legalIdType === 'TL') {
    need(where, text(p.legalIdAuthority), `Add the authority that issued ${whose} trade licence`);
  }
  if (p.legalIdType === 'PAS') {
    need(where, /^[A-Z]{2}$/.test(text(p.legalIdAuthority)), `Give the country of ${whose} passport as two letters, such as IN`);
  }
}

function categoryOf(line: EInvoiceLine, n: number, need: Need): Category {
  const rate = Number(line.taxRate) || 0;
  // Lines from before tax codes, or a one-line deposit, carry only a rate.
  // The rate of a deposit is worked back from its rounded VAT: 4.98 is 5.
  const treatment = line.treatment ?? (Math.abs(rate - 5) < 0.5 ? 'STANDARD' : null);
  switch (treatment) {
    case 'STANDARD':
      need('DOCUMENT', Math.abs(rate - 5) < 0.5, `Line ${n} is standard-rated but charged at ${rate}%, not 5%`);
      return 'S';
    case 'ZERO_RATED':
      need('DOCUMENT', rate === 0, `Line ${n} is zero-rated but charged at ${rate}%`);
      return 'Z';
    case 'OUT_OF_SCOPE':
      need('DOCUMENT', rate === 0, `Line ${n} is out of scope of VAT but charged at ${rate}%`);
      return 'O';
    case null:
      need('DOCUMENT', false, `Line ${n} is charged at ${rate}% with no VAT code to say why`);
      return 'S';
    default:
      need(
        'DOCUMENT',
        false,
        `Line ${n} is ${treatment === 'EXEMPT' ? 'exempt' : 'under the reverse charge'}: Kerf cannot make an e-invoice for that yet, so enter it in your provider's portal`,
      );
      return 'S';
  }
}

const hasUaeTrn = (p: EInvoiceParty) => isValidTrn(p.trn) && normaliseCountry(p.country) === 'AE';

/** The tax identification number is the first ten digits of the TRN. */
const tinOf = (trn: string | null) => (isValidTrn(trn) ? normaliseTrn(trn)!.slice(0, 10) : null);

function address(name: string, p: EInvoiceParty): string {
  const country = normaliseCountry(p.country);
  return cac(
    name,
    cbc('StreetName', p.street),
    cbc('AdditionalStreetName', p.street2),
    cbc('CityName', p.city),
    cbc('PostalZone', p.postalCode),
    // Mandatory everywhere; abroad Kerf keeps no region, so the city stands in.
    cbc('CountrySubentity', country === 'AE' ? p.emirate : p.city),
    cac('Country', cbc('IdentificationCode', country)),
  );
}

function party(p: EInvoiceParty, endpoint: string): string {
  const authority = text(p.legalIdAuthority) ? ` schemeAgencyName="${esc(text(p.legalIdAuthority))}"` : '';
  return cac(
    'Party',
    cbc('EndpointID', endpoint, ' schemeID="0235"'),
    // Without a TRN the buyer still has to be identified (ibr-135-ae).
    hasUaeTrn(p) ? '' : cac('PartyIdentification', cbc('ID', p.legalId)),
    address('PostalAddress', p),
    hasUaeTrn(p)
      ? cac('PartyTaxScheme', cbc('CompanyID', normaliseTrn(p.trn)), VAT_SCHEME)
      : '',
    cac(
      'PartyLegalEntity',
      cbc('RegistrationName', p.name),
      cbc('CompanyID', p.legalId, ` schemeAgencyID="${p.legalIdType}"${authority}`),
    ),
  );
}
