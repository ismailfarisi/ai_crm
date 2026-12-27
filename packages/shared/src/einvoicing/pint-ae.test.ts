import { describe, expect, it } from 'vitest';
import { buildEInvoice, eInvoiceUnitCode, type EInvoiceInput, type EInvoiceLine } from './pint-ae';
import { UNIT_SUGGESTIONS } from '../quotes/units';

const line = (over: Partial<EInvoiceLine> = {}): EInvoiceLine => ({
  description: 'Rigid box 200 x 150 x 60 mm',
  quantity: 5000,
  uom: 'Units',
  unitPrice: 6.55,
  net: 32750,
  taxRate: 5,
  treatment: 'STANDARD',
  ...over,
});

const input = (over: Partial<EInvoiceInput> = {}): EInvoiceInput => ({
  type: 'INVOICE',
  uuid: 'f12f329f-6430-4399-b661-7c5cd9c3a9e6',
  number: 'INV-2027-0001',
  issueDate: '2027-07-01',
  dueDate: '2027-07-31',
  paymentTerms: 'Net 30',
  currency: 'AED',
  fxRate: 1,
  seller: {
    name: 'Gulf Packaging LLC', country: 'AE', trn: '100123456700003',
    legalIdType: 'TL', legalId: '123456', legalIdAuthority: 'Dubai Economy',
    street: 'Al Quoz 3', street2: null, city: 'Dubai', postalCode: null, emirate: 'DXB',
  },
  buyer: {
    name: 'Oud & Co <Perfumes>', country: 'United Arab Emirates', trn: '100765432100003',
    legalIdType: 'TL', legalId: '654321', legalIdAuthority: 'Sharjah EDD',
    street: 'Industrial Area 5', street2: 'Unit 4', city: 'Sharjah', postalCode: null, emirate: 'SHJ',
  },
  lines: [line()],
  subtotal: 32750,
  tax: 1637.5,
  total: 34387.5,
  ...over,
});

const messages = (over: Partial<EInvoiceInput>) => buildEInvoice(input(over)).problems.map((p) => p.message);
const tag = (xml: string | null, name: string) =>
  [...(xml ?? '').matchAll(new RegExp(`<cbc:${name}(?: [^>]*)?>([^<]*)<`, 'g'))].map((m) => m[1]);

describe('buildEInvoice', () => {
  it('states the invoice as it was issued', () => {
    const { xml, problems } = buildEInvoice(input());
    expect(problems).toEqual([]);
    expect(tag(xml, 'InvoiceTypeCode')).toEqual(['380']);
    expect(tag(xml, 'TaxExclusiveAmount')).toEqual(['32750.00']);
    expect(tag(xml, 'PayableAmount')).toEqual(['34387.50']);
    // The network address is the first ten digits of each TRN.
    expect(tag(xml, 'EndpointID')).toEqual(['1001234567', '1007654321']);
    expect(xml).toContain('Oud &amp; Co &lt;Perfumes&gt;');
  });

  it('lists everything missing at once, and makes no file', () => {
    const { seller, buyer } = input();
    const { xml, problems } = buildEInvoice(
      input({
        seller: { ...seller, trn: null, emirate: null },
        buyer: { ...buyer, legalId: null, street: ' ' },
      }),
    );
    expect(xml).toBeNull();
    expect(problems).toEqual([
      { where: 'COMPANY', message: 'Set your emirate' },
      { where: 'COMPANY', message: 'Add your 15-digit TRN' },
      { where: 'CUSTOMER', message: "Add the customer's address (line 1)" },
      { where: 'CUSTOMER', message: "Add the customer's trade licence or registration number" },
    ]);
  });

  it('keeps a line discount so quantity x price less it is the net', () => {
    const { xml } = buildEInvoice(
      input({ lines: [line({ net: 29475 })], subtotal: 29475, tax: 1473.75, total: 30948.75 }),
    );
    expect(xml).toContain('<cbc:AllowanceChargeReason>Discount</cbc:AllowanceChargeReason><cbc:Amount currencyID="AED">3275.00<');
  });

  it('absorbs a cent of stage rounding, and refuses more', () => {
    const three = [1, 2, 3].map(() => line({ quantity: 1, unitPrice: 33.33, net: 33.33 }));
    const { xml, problems } = buildEInvoice(input({ lines: three, subtotal: 100, tax: 5, total: 105 }));
    expect(problems).toEqual([]);
    expect(tag(xml, 'ChargeTotalAmount')).toEqual(['0.01']);
    expect(messages({ lines: three, subtotal: 110, tax: 5.5, total: 115.5 })).toContain(
      'The lines add up to 99.99, not the 110.00 on the document',
    );
  });

  it('turns a negative line into a document discount', () => {
    const { xml } = buildEInvoice(
      input({
        lines: [line(), line({ description: 'Goodwill', quantity: 1, unitPrice: -750, net: -750 })],
        subtotal: 32000, tax: 1600, total: 33600,
      }),
    );
    expect(tag(xml, 'AllowanceTotalAmount')).toEqual(['750.00']);
    expect(tag(xml, 'LineExtensionAmount')).toEqual(['32750.00', '32750.00']);
  });

  it('flags an export and gives the total in dirhams', () => {
    const { buyer } = input();
    const { xml, problems } = buildEInvoice(
      input({
        currency: 'USD', fxRate: 3.6725,
        buyer: { ...buyer, country: 'IN', trn: null, emirate: null, city: 'Mumbai', legalIdAuthority: 'MCA' },
        lines: [line({ unitPrice: 2, net: 10000, taxRate: 0, treatment: 'ZERO_RATED' })],
        subtotal: 10000, tax: 0, total: 10000,
      }),
    );
    expect(problems).toEqual([]);
    expect(tag(xml, 'ProfileExecutionID')).toEqual(['00000001']);
    expect(tag(xml, 'EndpointID')[1]).toBe('9900000099');
    expect(tag(xml, 'DocumentDescription')).toEqual(['AED 36725.00']);
  });

  it('warns, but does not stop, when a UAE customer has no TRN', () => {
    const { buyer } = input();
    const result = buildEInvoice(input({ buyer: { ...buyer, trn: null } }));
    expect(result.warnings).toHaveLength(1);
    expect(tag(result.xml, 'EndpointID')[1]).toBe('9900000098');
  });

  it('refuses what it cannot state truthfully', () => {
    expect(messages({ lines: [line({ taxRate: 0, treatment: null })], tax: 0, total: 32750 })[0]).toMatch(/no VAT code/);
    expect(messages({ lines: [line({ taxRate: 0, treatment: 'EXEMPT' })], tax: 0, total: 32750 })[0]).toMatch(/exempt/);
    expect(messages({ tax: 1600, total: 34350 })[0]).toMatch(/not 5%/);
    expect(messages({ total: 34000 })).toEqual(['The total is not the subtotal plus VAT']);
    expect(messages({ lines: [] })).toContain('There are no priced lines');
  });

  it('asks for a credit note reason and names the invoice it corrects', () => {
    const originalInvoice = { number: 'INV-2027-0001', issueDate: '2027-07-01' };
    expect(messages({ type: 'CREDIT_NOTE', originalInvoice })).toEqual(['Choose why the credit note was issued']);
    const credit = buildEInvoice(input({ type: 'CREDIT_NOTE', originalInvoice, creditReason: 'DL8.61.1.D' }));
    expect(tag(credit.xml, 'CreditNoteTypeCode')).toEqual(['381']);
    expect(credit.xml).toContain('<cac:InvoiceDocumentReference><cbc:ID>INV-2027-0001<');
    // A volume discount must not name one.
    const volume = buildEInvoice(input({ type: 'CREDIT_NOTE', originalInvoice, creditReason: 'VD' }));
    expect(volume.xml).not.toContain('BillingReference');
  });

  it('has a unit code for every unit Kerf suggests', () => {
    const fallback = UNIT_SUGGESTIONS.filter((u) => eInvoiceUnitCode(u) === 'H87');
    expect(fallback).toEqual(['Units', 'Items', 'Pieces']);
    expect(eInvoiceUnitCode('bundles')).toBe('H87');
  });
});
