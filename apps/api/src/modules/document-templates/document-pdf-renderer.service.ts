import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import {
  arabicTaxLabel,
  DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
  DOCUMENT_LABELS,
  DOCUMENT_STATUS_LABELS_AR,
  DOCUMENT_TIME_ZONE,
  documentLabel,
  DocumentLabelKey,
  DocumentLanguage,
  DocumentTemplateConfig,
  documentStampStatus,
  documentTaxIdLabelKey,
  formatPaymentTerms,
  isUaeCountry,
  formatTaxLineLabel,
  isRtlDocument,
  localizedLabel,
  toArabicIndicDigits,
  UniversalDocumentData,
  formatDisplayDate,
  quantityWithUnit,
} from '@saas/shared';
import { hasRtl, isolateLtr } from './pdf/bidi-text';
import { installDocumentText } from './pdf/document-text';

/**
 * Characters the built-in PDF fonts can print besides Latin-1: the
 * Windows-1252 extras (curly quotes, dashes, bullet, euro, ...). Anything else
 * pdfkit writes as raw bytes, which shows up as junk or nothing at all.
 */
const WIN_ANSI_EXTRAS = new Set(
  '\u20ac\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u017d' +
    '\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u017e\u0178',
);

const PDF_TEXT_SUBSTITUTES: Record<string, string> = {
  '\u2010': '-', // hyphen
  '\u2011': '-', // non-breaking hyphen
  '\u2012': '\u2013', // figure dash
  '\u2015': '\u2014', // horizontal bar
  '\u2212': '-', // minus sign
  '\u2009': ' ', // thin space
  '\u202f': ' ', // narrow no-break space
  '\u2002': ' ',
  '\u2003': ' ',
  '\u200b': '', // zero-width space
  '\u2032': "'",
  '\u2033': '"',
  '\u2190': '<-',
  '\u2192': '->',
  '\u2264': '<=',
  '\u2265': '>=',
  '\u2248': '~',
  '\u2260': '!=',
  '\u2713': 'v',
  '\u2714': 'v',
};

/**
 * Maps text onto what the built-in (WinAnsi) PDF fonts can print: supported
 * characters pass through, a few look-alikes are swapped in, accents the font
 * lacks are dropped, and anything left becomes "?" rather than garbage.
 */
export function toPdfText(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (
      code < 0x7f ||
      (code >= 0xa0 && code <= 0xff) ||
      WIN_ANSI_EXTRAS.has(ch)
    ) {
      out += ch;
    } else if (ch in PDF_TEXT_SUBSTITUTES) {
      out += PDF_TEXT_SUBSTITUTES[ch];
    } else {
      const base = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
      out +=
        base && [...base].every((c) => c.codePointAt(0)! < 0x7f) ? base : '?';
    }
  }
  return out;
}

function getFont(fontFamily: string, bold = false): string {
  if (fontFamily === 'Times-Roman') {
    return bold ? 'Times-Bold' : 'Times-Roman';
  }
  if (fontFamily === 'Courier') {
    return bold ? 'Courier-Bold' : 'Courier';
  }
  return bold ? 'Helvetica-Bold' : 'Helvetica';
}

function formatMoney(
  amount: number | undefined | null,
  currency = 'USD',
): string {
  if (amount == null) return '—';
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

/**
 * A unit price: cents as usual, but up to four places when it has them. A
 * label priced at 0.074 a piece prints as 0.074, so quantity × unit price is
 * the line total the reader sees.
 */
function formatUnitPrice(
  amount: number | undefined | null,
  currency = 'USD',
): string {
  if (amount == null) return '—';
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: 4,
    }).format(amount);
  } catch {
    return `${currency} ${unitPriceDigits(amount)}`;
  }
}

/** 2 to 4 decimal places, as many as the price needs. */
function unitPriceDigits(amount: number): string {
  return Number(amount).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}

function formatDate(
  value: Date | string | undefined | null,
  arabic = false,
): string {
  return formatDisplayDate(value, { arabic, timeZone: DOCUMENT_TIME_ZONE });
}

function getDocumentTitle(
  type: UniversalDocumentData['type'],
  customLabels?: DocumentTemplateConfig['header']['customLabels'],
): string {
  const labels = customLabels || {};
  switch (type) {
    case 'INVOICE':
      return labels.invoice || 'INVOICE';
    case 'QUOTE':
      return labels.quote || 'QUOTATION';
    case 'STATEMENT':
      return labels.statement || 'STATEMENT OF ACCOUNT';
    case 'DELIVERY_NOTE':
      return labels.deliveryNote || 'PACKING SLIP';
    case 'PURCHASE_ORDER':
      return labels.purchaseOrder || 'PURCHASE ORDER';
    default:
      return type;
  }
}

function getArabicDocumentTitle(
  type: UniversalDocumentData['type'],
  taxRegistered: boolean,
): string {
  switch (type) {
    case 'INVOICE':
      return taxRegistered
        ? DOCUMENT_LABELS.taxInvoice.ar
        : DOCUMENT_LABELS.invoice.ar;
    case 'QUOTE':
      return DOCUMENT_LABELS.quote.ar;
    case 'STATEMENT':
      return DOCUMENT_LABELS.statement.ar;
    case 'DELIVERY_NOTE':
      return DOCUMENT_LABELS.deliveryNote.ar;
    case 'PURCHASE_ORDER':
      return DOCUMENT_LABELS.purchaseOrder.ar;
    default:
      return type;
  }
}

/**
 * The title in the document's language. A UAE invoice from a VAT-registered
 * seller is a tax invoice; the English title keeps any custom label.
 */
function getLocalizedDocumentTitle(
  type: UniversalDocumentData['type'],
  customLabels: DocumentTemplateConfig['header']['customLabels'] | undefined,
  language: DocumentLanguage,
  taxRegistered: boolean,
  joiner: string,
  uaeVatRegistered = false,
): string {
  if (language === 'en') {
    // A VAT-registered UAE seller's invoice must say "Tax Invoice".
    return type === 'INVOICE' && uaeVatRegistered && !customLabels?.invoice
      ? DOCUMENT_LABELS.taxInvoice.en
      : getDocumentTitle(type, customLabels);
  }
  const arabic = getArabicDocumentTitle(type, taxRegistered);
  if (language === 'ar') return arabic;
  const english =
    type === 'INVOICE' && taxRegistered && !customLabels?.invoice
      ? DOCUMENT_LABELS.taxInvoice.en
      : getDocumentTitle(type, customLabels);
  return `${english}${joiner}${arabic}`;
}

interface StatusStyle {
  bg: string;
  text: string;
  border: string;
}

function getStatusStyle(status: string): StatusStyle {
  const s = status.toUpperCase();
  if (['PAID', 'APPROVED', 'DELIVERED', 'COMPLETED', 'ACTIVE'].includes(s)) {
    return { bg: '#f0fdf4', text: '#15803d', border: '#bbf7d0' };
  }
  if (['ISSUED', 'SENT', 'DRAFT', 'PENDING', 'OPEN'].includes(s)) {
    return { bg: '#fffbeb', text: '#b45309', border: '#fde68a' };
  }
  if (['OVERDUE', 'CANCELLED', 'REJECTED', 'VOID'].includes(s)) {
    return { bg: '#fef2f2', text: '#b91c1c', border: '#fecaca' };
  }
  return { bg: '#f8fafc', text: '#475569', border: '#e2e8f0' };
}

function getStatusColor(status: string): string {
  const s = status.toUpperCase();
  if (['PAID', 'APPROVED', 'DELIVERED', 'COMPLETED', 'ACTIVE'].includes(s)) {
    return '#16a34a'; // green
  }
  if (['ISSUED', 'SENT', 'DRAFT', 'PENDING', 'OPEN'].includes(s)) {
    return '#d97706'; // amber
  }
  if (['OVERDUE', 'CANCELLED', 'REJECTED', 'VOID'].includes(s)) {
    return '#dc2626'; // red
  }
  return '#4b5563'; // neutral gray
}

async function safeFetchImageBuffer(url?: string): Promise<Buffer | null> {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  try {
    if (trimmed.startsWith('data:image/')) {
      const commaIdx = trimmed.indexOf(',');
      if (commaIdx !== -1) {
        return Buffer.from(trimmed.substring(commaIdx + 1), 'base64');
      }
    }
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1000);
      try {
        const res = await fetch(trimmed, {
          signal: controller.signal,
        });
        if (!res.ok) return null;
        const arrayBuffer = await res.arrayBuffer();
        return Buffer.from(arrayBuffer);
      } finally {
        clearTimeout(timer);
      }
    }
  } catch {
    return null;
  }
  return null;
}

interface TableColumn {
  id: string;
  label: string;
  width: number;
  align: 'left' | 'right' | 'center';
  x: number;
}

@Injectable()
export class DocumentPdfRendererService {
  async render(
    docData: UniversalDocumentData,
    templateConfig?: DocumentTemplateConfig,
  ): Promise<Buffer> {
    const config: DocumentTemplateConfig = {
      ...DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
      ...(templateConfig || {}),
      branding: {
        ...DEFAULT_DOCUMENT_TEMPLATE_CONFIG.branding,
        ...(templateConfig?.branding || {}),
        margins: {
          ...DEFAULT_DOCUMENT_TEMPLATE_CONFIG.branding.margins,
          ...(templateConfig?.branding?.margins || {}),
        },
      },
      header: {
        ...DEFAULT_DOCUMENT_TEMPLATE_CONFIG.header,
        ...(templateConfig?.header || {}),
        customLabels: {
          ...DEFAULT_DOCUMENT_TEMPLATE_CONFIG.header.customLabels,
          ...(templateConfig?.header?.customLabels || {}),
        },
      },
      parties: {
        ...DEFAULT_DOCUMENT_TEMPLATE_CONFIG.parties,
        ...(templateConfig?.parties || {}),
      },
      itemsTable: {
        ...DEFAULT_DOCUMENT_TEMPLATE_CONFIG.itemsTable,
        ...(templateConfig?.itemsTable || {}),
      },
      totals: {
        ...DEFAULT_DOCUMENT_TEMPLATE_CONFIG.totals,
        ...(templateConfig?.totals || {}),
      },
      footer: {
        ...DEFAULT_DOCUMENT_TEMPLATE_CONFIG.footer,
        ...(templateConfig?.footer || {}),
        bankDetails: {
          ...DEFAULT_DOCUMENT_TEMPLATE_CONFIG.footer.bankDetails,
          ...(templateConfig?.footer?.bankDetails || {}),
        },
      },
      localization: {
        ...DEFAULT_DOCUMENT_TEMPLATE_CONFIG.localization,
        ...(templateConfig?.localization || {}),
      },
    };

    // Pre-fetch logo safely if enabled
    let logoBuffer: Buffer | null = null;
    if (config.header.showLogo && docData.organization?.logoUrl) {
      logoBuffer = await safeFetchImageBuffer(docData.organization.logoUrl);
    }

    return new Promise((resolve, reject) => {
      try {
        const margins = {
          top: config.branding.margins.top ?? 40,
          bottom: config.branding.margins.bottom ?? 40,
          left: config.branding.margins.left ?? 40,
          right: config.branding.margins.right ?? 40,
        };

        const doc = new PDFDocument({
          size: 'A4',
          margins,
          bufferPages: true,
        });
        const language: DocumentLanguage =
          docData.language ?? config.localization.language;
        // Arabic documents mirror the whole layout; bilingual ones keep the
        // English reading order and print Arabic beside it.
        installDocumentText(doc, {
          clean: toPdfText,
          mirror: isRtlDocument(language),
        });

        const chunks: Buffer[] = [];
        doc.on('data', (chunk: Buffer) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);

        const pageWidth = doc.page.width;
        const pageHeight = doc.page.height;
        const contentWidth = pageWidth - margins.left - margins.right;

        const primaryColor = config.branding.primaryColor || '#1e3a8a';
        const secondaryColor = config.branding.secondaryColor || '#64748b';
        const fontFamily = config.branding.fontFamily || 'Helvetica';
        const regularFont = getFont(fontFamily, false);
        const boldFont = getFont(fontFamily, true);

        const density = config.branding.layoutDensity || 'normal';
        const rowPadding =
          density === 'compact' ? 3 : density === 'relaxed' ? 7 : 5;
        const tableFontSize =
          density === 'compact' ? 8.5 : density === 'relaxed' ? 9.5 : 9;

        const L = (key: DocumentLabelKey, joiner?: string) =>
          documentLabel(key, language, joiner);
        const digits = (value: string) =>
          config.localization.digits === 'arabic-indic' && language !== 'en'
            ? toArabicIndicDigits(value)
            : value;
        const money = (amount: number | undefined | null, currency?: string) =>
          digits(formatMoney(amount, currency));
        const unitMoney = (
          amount: number | undefined | null,
          currency?: string,
        ) => digits(formatUnitPrice(amount, currency));
        const date = (value: Date | string | undefined | null) =>
          digits(formatDate(value, language === 'ar'));
        // Phone numbers, emails and TRNs read left to right inside Arabic.
        const ltr = (value: string) =>
          language === 'en' || hasRtl(value) ? value : isolateLtr(value);
        // A colon after "Total / الإجمالي" lands between the two scripts, so
        // bilingual labels go without one.
        const colon = language === 'bilingual' ? '' : ':';
        const labelled = (key: DocumentLabelKey, value: string) =>
          `${L(key)}${colon} ${ltr(value)}`;
        // A UAE seller's documents say TRN, for its number and the customer's.
        const taxIdKey: DocumentLabelKey = documentTaxIdLabelKey(
          docData.organization.country,
          language,
        );
        const both = (english?: string, arabic?: string) => {
          if (language === 'ar') return arabic || english;
          if (language === 'bilingual' && arabic && arabic !== english) {
            return english ? `${english}\n${arabic}` : arabic;
          }
          return english;
        };
        const orgName =
          both(docData.organization.name, docData.organization.nameAr) || '';
        const orgAddress = both(
          docData.organization.address,
          docData.organization.addressAr,
        );
        const partyName = both(docData.party.name, docData.party.nameAr) || '';
        const partyAddress = both(
          docData.party.address,
          docData.party.addressAr,
        );
        const secName =
          both(docData.secondaryParty?.name, docData.secondaryParty?.nameAr) ||
          '';
        const secAddress = both(
          docData.secondaryParty?.address,
          docData.secondaryParty?.addressAr,
        );
        const itemDescription = (
          item: UniversalDocumentData['items'][number],
        ) => both(item.description, item.descriptionAr || undefined) || '';
        // Customer copies carry a stamp only where it tells the reader
        // something (PAID, VOID); never internal workflow (APPROVED, ISSUED).
        const stamp = documentStampStatus(docData.type, docData.status);
        const statusLabel = stamp
          ? localizedLabel(
              stamp.replace(/_/g, ' '),
              DOCUMENT_STATUS_LABELS_AR[stamp] ?? stamp.replace(/_/g, ' '),
              language,
            )
          : null;
        /** Draws the stamp at `top`; returns its height, 0 when there is none. */
        const drawStamp = (top: number, align: 'right' | 'center'): number => {
          if (!stamp || !statusLabel) return 0;
          doc.font(boldFont).fontSize(7.5);
          const badgeWidth = Math.max(54, doc.widthOfString(statusLabel) + 14);
          const badgeHeight = 15;
          const badgeX =
            align === 'center'
              ? margins.left + (contentWidth - badgeWidth) / 2
              : margins.left + contentWidth - badgeWidth;
          const statusSt = getStatusStyle(stamp);
          doc
            .roundedRect(badgeX, top, badgeWidth, badgeHeight, 3)
            .fillAndStroke(statusSt.bg, statusSt.border);
          doc
            .font(boldFont)
            .fontSize(7.5)
            .fillColor(statusSt.text)
            .text(statusLabel, badgeX, top + 3.5, {
              width: badgeWidth,
              align: 'center',
            });
          return badgeHeight;
        };
        const taxLabel = (tax: { rate: number; label: string }) => {
          const english = formatTaxLineLabel(tax);
          return digits(
            localizedLabel(english, arabicTaxLabel(english), language),
          );
        };

        const docTitle = getLocalizedDocumentTitle(
          docData.type,
          config.header.customLabels,
          language,
          !!docData.organization.taxId,
          config.header.layout === 'banner' ? ' / ' : '\n',
          !!docData.organization.taxId &&
            isUaeCountry(docData.organization.country),
        );

        // The Invoice Ninja replica has no ledger table or receipt block, so a
        // statement or packing slip prints in the standard layout.
        if (
          config.header.layout === 'invoice-ninja' &&
          docData.type !== 'STATEMENT' &&
          docData.type !== 'DELIVERY_NOTE'
        ) {
          this.renderInvoiceNinjaLayout(doc, docData, config, {
            logoBuffer,
            regularFont,
            boldFont,
            docTitle,
            orgName,
            partyName,
            partyAddress,
          });
          return;
        }

        let y = margins.top;

        // --- 1. HEADER SECTION ---
        if (config.header.layout === 'banner') {
          // Banner layout: colored bar across top
          const bannerHeight = 56;
          doc.rect(0, 0, pageWidth, bannerHeight).fill(primaryColor);

          // In banner: Company Name / Logo on left, Document Title on right
          let logoDrawn = false;
          let bannerTextX = margins.left;
          if (config.header.showLogo) {
            const logoBoxSize = 38;
            if (logoBuffer) {
              try {
                doc.image(logoBuffer, margins.left, 9, {
                  fit: [logoBoxSize, logoBoxSize],
                });
                logoDrawn = true;
              } catch {
                logoDrawn = false;
              }
            }
            if (!logoDrawn) {
              doc
                .roundedRect(margins.left, 9, logoBoxSize, logoBoxSize, 6)
                .fill('#ffffff22');
              const initials =
                (docData.organization.name || 'ORG')
                  .replace(/[^a-zA-Z0-9]/g, '')
                  .slice(0, 3)
                  .toUpperCase() || 'CRM';
              doc
                .font(boldFont)
                .fontSize(11)
                .fillColor('#ffffff')
                .text(initials, margins.left, 21, {
                  width: logoBoxSize,
                  align: 'center',
                });
              logoDrawn = true;
            }
            bannerTextX = margins.left + logoBoxSize + 10;
          }

          doc
            .font(boldFont)
            .fontSize(15)
            .fillColor('#ffffff')
            .text(orgName, bannerTextX, 19, {
              width: contentWidth / 2 - (bannerTextX - margins.left),
            });

          doc
            .font(boldFont)
            .fontSize(16)
            .fillColor('#ffffff')
            .text(docTitle, margins.left + contentWidth / 2, 19, {
              width: contentWidth / 2,
              align: 'right',
            });

          y = bannerHeight + 14;

          // Below banner: company info on left, metadata & status badge on right
          const leftW = contentWidth * 0.55;
          const rightX = margins.left + leftW + 10;
          const rightW = contentWidth - leftW - 10;

          const metaStartY = y;
          doc.font(regularFont).fontSize(8.5).fillColor('#475569');
          if (config.header.showCompanyAddress && orgAddress) {
            doc.text(orgAddress, margins.left, doc.y, {
              width: leftW,
            });
          }
          if (config.header.showCompanyPhone && docData.organization.phone) {
            doc.text(
              labelled('phone', docData.organization.phone),
              margins.left,
              doc.y,
              { width: leftW },
            );
          }
          if (config.header.showCompanyEmail && docData.organization.email) {
            doc.text(
              labelled('email', docData.organization.email),
              margins.left,
              doc.y,
              { width: leftW },
            );
          }
          if (config.header.showCompanyTaxId && docData.organization.taxId) {
            doc.text(
              labelled(taxIdKey, docData.organization.taxId),
              margins.left,
              doc.y,
              { width: leftW },
            );
          }
          const leftEndY = doc.y;

          let rY = metaStartY;
          doc.font(boldFont).fontSize(10).fillColor('#1e293b');
          doc.text(docData.number, rightX, rY, {
            width: rightW,
            align: 'right',
          });
          rY = doc.y + 2;

          doc.font(regularFont).fontSize(8.5).fillColor(secondaryColor);
          doc.text(labelled('issued', date(docData.issuedAt)), rightX, rY, {
            width: rightW,
            align: 'right',
          });
          rY = doc.y + 2;

          if (docData.dueDate) {
            doc.text(labelled('due', date(docData.dueDate)), rightX, rY, {
              width: rightW,
              align: 'right',
            });
            rY = doc.y + 2;
          }
          if (docData.validUntil) {
            doc.text(
              labelled('validUntil', date(docData.validUntil)),
              rightX,
              rY,
              { width: rightW, align: 'right' },
            );
            rY = doc.y + 2;
          }

          const stampHeight = drawStamp(rY + 3, 'right');
          y =
            Math.max(leftEndY, rY + (stampHeight ? stampHeight + 10 : 0)) + 10;
          doc
            .moveTo(margins.left, y)
            .lineTo(margins.left + contentWidth, y)
            .strokeColor('#e2e8f0')
            .lineWidth(0.75)
            .stroke();
          y += 12;
        } else if (config.header.layout === 'centered') {
          // Centered layout
          let logoDrawn = false;
          if (config.header.showLogo) {
            if (logoBuffer) {
              try {
                const logoW = 120;
                const logoX = margins.left + (contentWidth - logoW) / 2;
                doc.image(logoBuffer, logoX, y, { fit: [logoW, 40] });
                y += 44;
                logoDrawn = true;
              } catch {
                logoDrawn = false;
              }
            }
            if (!logoDrawn) {
              const badgeSize = 42;
              const badgeX = margins.left + (contentWidth - badgeSize) / 2;
              doc
                .roundedRect(badgeX, y, badgeSize, badgeSize, 8)
                .fill(primaryColor);
              const initials =
                (docData.organization.name || 'ORG')
                  .replace(/[^a-zA-Z0-9]/g, '')
                  .slice(0, 3)
                  .toUpperCase() || 'CRM';
              doc
                .font(boldFont)
                .fontSize(12)
                .fillColor('#ffffff')
                .text(initials, badgeX, y + 14, {
                  width: badgeSize,
                  align: 'center',
                });
              y += 48;
              logoDrawn = true;
            }
          }

          doc
            .font(boldFont)
            .fontSize(16)
            .fillColor('#0f172a')
            .text(orgName, margins.left, y, {
              width: contentWidth,
              align: 'center',
            });
          y = doc.y + 3;

          doc.font(regularFont).fontSize(8.5).fillColor('#475569');
          const compLines: string[] = [];
          if (config.header.showCompanyAddress && orgAddress)
            compLines.push(orgAddress);
          const contactParts: string[] = [];
          if (config.header.showCompanyPhone && docData.organization.phone)
            contactParts.push(labelled('phone', docData.organization.phone));
          if (config.header.showCompanyEmail && docData.organization.email)
            contactParts.push(labelled('email', docData.organization.email));
          if (contactParts.length) compLines.push(contactParts.join(' | '));
          if (config.header.showCompanyTaxId && docData.organization.taxId)
            compLines.push(labelled(taxIdKey, docData.organization.taxId));

          for (const line of compLines) {
            doc.text(line, margins.left, y, {
              width: contentWidth,
              align: 'center',
            });
            y = doc.y + 2;
          }

          y += 6;
          doc
            .moveTo(margins.left, y)
            .lineTo(margins.left + contentWidth, y)
            .strokeColor('#e2e8f0')
            .lineWidth(0.75)
            .stroke();
          y += 10;

          // Title & Doc number centered
          doc
            .font(boldFont)
            .fontSize(17)
            .fillColor(primaryColor)
            .text(docTitle, margins.left, y, {
              width: contentWidth,
              align: 'center',
            });
          y = doc.y + 2;

          doc
            .font(boldFont)
            .fontSize(10)
            .fillColor('#1e293b')
            .text(docData.number, margins.left, y, {
              width: contentWidth,
              align: 'center',
            });
          y = doc.y + 3;

          const dateParts: string[] = [
            labelled('issued', date(docData.issuedAt)),
          ];
          if (docData.dueDate)
            dateParts.push(labelled('due', date(docData.dueDate)));
          if (docData.validUntil)
            dateParts.push(labelled('validUntil', date(docData.validUntil)));
          doc
            .font(regularFont)
            .fontSize(8.5)
            .fillColor(secondaryColor)
            .text(dateParts.join('  •  '), margins.left, y, {
              width: contentWidth,
              align: 'center',
            });
          y = doc.y + 4;

          const stampHeight = drawStamp(y, 'center');
          y += stampHeight ? stampHeight + 10 : 0;

          doc
            .moveTo(margins.left, y)
            .lineTo(margins.left + contentWidth, y)
            .strokeColor('#e2e8f0')
            .lineWidth(0.75)
            .stroke();
          y += 12;
        } else {
          // Default: 'split' layout
          const leftW = contentWidth * 0.55;
          const rightX = margins.left + leftW + 10;
          const rightW = contentWidth - leftW - 10;

          const startY = y;
          let logoDrawn = false;
          const logoBoxSize = 40;
          let textStartX = margins.left;

          if (config.header.showLogo) {
            if (logoBuffer) {
              try {
                doc.image(logoBuffer, margins.left, y, {
                  fit: [logoBoxSize, logoBoxSize],
                });
                logoDrawn = true;
              } catch {
                logoDrawn = false;
              }
            }

            if (!logoDrawn) {
              doc
                .roundedRect(margins.left, y, logoBoxSize, logoBoxSize, 6)
                .fill(primaryColor);
              const initials =
                (docData.organization.name || 'ORG')
                  .replace(/[^a-zA-Z0-9]/g, '')
                  .slice(0, 3)
                  .toUpperCase() || 'CRM';
              doc
                .font(boldFont)
                .fontSize(11)
                .fillColor('#ffffff')
                .text(initials, margins.left, y + 13, {
                  width: logoBoxSize,
                  align: 'center',
                });
              logoDrawn = true;
            }

            textStartX = margins.left + logoBoxSize + 10;
          }

          const orgTextW = margins.left + leftW - textStartX;
          let lY = startY;

          doc
            .font(boldFont)
            .fontSize(15)
            .fillColor('#0f172a')
            .text(orgName, textStartX, lY, {
              width: orgTextW,
            });
          lY = doc.y + 2;

          doc.font(regularFont).fontSize(8.5).fillColor('#475569');
          if (config.header.showCompanyAddress && orgAddress) {
            doc.text(orgAddress, textStartX, lY, {
              width: orgTextW,
            });
            lY = doc.y + 2;
          }
          if (config.header.showCompanyPhone && docData.organization.phone) {
            doc.text(
              labelled('phone', docData.organization.phone),
              textStartX,
              lY,
              {
                width: orgTextW,
              },
            );
            lY = doc.y + 2;
          }
          if (config.header.showCompanyEmail && docData.organization.email) {
            doc.text(
              labelled('email', docData.organization.email),
              textStartX,
              lY,
              {
                width: orgTextW,
              },
            );
            lY = doc.y + 2;
          }
          if (config.header.showCompanyTaxId && docData.organization.taxId) {
            doc.text(
              labelled(taxIdKey, docData.organization.taxId),
              textStartX,
              lY,
              {
                width: orgTextW,
              },
            );
            lY = doc.y + 2;
          }
          const leftEndY = Math.max(
            lY,
            startY + (config.header.showLogo ? logoBoxSize + 4 : 0),
          );

          let rY = startY;
          // A long title ("STATEMENT OF ACCOUNT") shrinks to stay on one line.
          doc.font(boldFont).fontSize(18);
          const widestTitleLine = Math.max(
            ...docTitle.split('\n').map((line) => doc.widthOfString(line)),
          );
          const titleSize =
            widestTitleLine > rightW
              ? Math.max(12, Math.floor((18 * rightW) / widestTitleLine))
              : 18;
          doc.fontSize(titleSize).fillColor(primaryColor);
          doc.text(docTitle, rightX, rY, { width: rightW, align: 'right' });
          rY = doc.y + 2;

          doc.font(boldFont).fontSize(10).fillColor('#1e293b');
          doc.text(docData.number, rightX, rY, {
            width: rightW,
            align: 'right',
          });
          rY = doc.y + 3;

          doc.font(regularFont).fontSize(8.5).fillColor(secondaryColor);
          doc.text(labelled('issued', date(docData.issuedAt)), rightX, rY, {
            width: rightW,
            align: 'right',
          });
          rY = doc.y + 2;

          if (docData.dueDate) {
            doc.text(labelled('due', date(docData.dueDate)), rightX, rY, {
              width: rightW,
              align: 'right',
            });
            rY = doc.y + 2;
          }
          if (docData.validUntil) {
            doc.text(
              labelled('validUntil', date(docData.validUntil)),
              rightX,
              rY,
              { width: rightW, align: 'right' },
            );
            rY = doc.y + 2;
          }

          const stampHeight = drawStamp(rY + 3, 'right');
          y =
            Math.max(leftEndY, rY + (stampHeight ? stampHeight + 10 : 0)) + 10;

          // Header bottom divider line
          doc
            .moveTo(margins.left, y)
            .lineTo(margins.left + contentWidth, y)
            .strokeColor('#e2e8f0')
            .lineWidth(0.75)
            .stroke();
          y += 12;
        }

        // --- 2. PARTIES SECTION ---
        const partiesY = y;
        const colW = (contentWidth - 20) / 2;

        let partyLabel = config.parties.billToLabel;
        let partyLabelAr: string = DOCUMENT_LABELS.billTo.ar;
        if (docData.type === 'PURCHASE_ORDER') {
          partyLabel = config.parties.supplierLabel;
          partyLabelAr = DOCUMENT_LABELS.vendor.ar;
        }
        // A packing slip's first party is who is billed; the delivery
        // address is the Ship To beside it.
        partyLabel = localizedLabel(partyLabel, partyLabelAr, language);

        doc
          .font(boldFont)
          .fontSize(8.5)
          .fillColor(secondaryColor)
          .text(partyLabel.toUpperCase(), margins.left, partiesY);
        let pY = partiesY + 12;

        doc
          .font(boldFont)
          .fontSize(9.5)
          .fillColor('#0f172a')
          .text(partyName, margins.left, pY, { width: colW });
        pY = doc.y + 2;

        if (
          docData.party.companyName &&
          docData.party.companyName !== docData.party.name
        ) {
          doc
            .font(regularFont)
            .fontSize(8.5)
            .fillColor('#334155')
            .text(docData.party.companyName, margins.left, pY, { width: colW });
          pY = doc.y + 2;
        }
        if (config.parties.showAddress && partyAddress) {
          doc
            .font(regularFont)
            .fontSize(8.5)
            .fillColor('#475569')
            .text(partyAddress, margins.left, pY, { width: colW });
          pY = doc.y + 2;
        }
        if (config.parties.showEmail && docData.party.email) {
          doc
            .font(regularFont)
            .fontSize(8.5)
            .fillColor('#475569')
            .text(docData.party.email, margins.left, pY, { width: colW });
          pY = doc.y + 2;
        }
        if (config.parties.showPhone && docData.party.phone) {
          doc
            .font(regularFont)
            .fontSize(8.5)
            .fillColor('#475569')
            .text(docData.party.phone, margins.left, pY, { width: colW });
          pY = doc.y + 2;
        }
        if (config.parties.showTaxId && docData.party.taxId) {
          doc
            .font(regularFont)
            .fontSize(8.5)
            .fillColor('#475569')
            .text(labelled(taxIdKey, docData.party.taxId), margins.left, pY, {
              width: colW,
            });
          pY = doc.y + 2;
        }

        let secEndY = partiesY;
        if (docData.secondaryParty) {
          const secX = margins.left + colW + 20;
          doc
            .font(boldFont)
            .fontSize(8.5)
            .fillColor(secondaryColor)
            .text(
              localizedLabel(
                docData.secondaryParty.label || config.parties.shipToLabel,
                DOCUMENT_LABELS.shipTo.ar,
                language,
              ).toUpperCase(),
              secX,
              partiesY,
            );
          let sY = partiesY + 12;

          doc
            .font(boldFont)
            .fontSize(9.5)
            .fillColor('#0f172a')
            .text(secName, secX, sY, { width: colW });
          sY = doc.y + 2;

          if (secAddress) {
            doc
              .font(regularFont)
              .fontSize(8.5)
              .fillColor('#475569')
              .text(secAddress, secX, sY, { width: colW });
            sY = doc.y + 2;
          }
          if (docData.secondaryParty.carrier) {
            doc
              .font(regularFont)
              .fontSize(8.5)
              .fillColor('#475569')
              .text(
                labelled('carrier', docData.secondaryParty.carrier),
                secX,
                sY,
                {
                  width: colW,
                },
              );
            sY = doc.y + 2;
          }
          if (docData.secondaryParty.trackingReference) {
            doc
              .font(regularFont)
              .fontSize(8.5)
              .fillColor('#475569')
              .text(
                labelled('tracking', docData.secondaryParty.trackingReference),
                secX,
                sY,
                { width: colW },
              );
            sY = doc.y + 2;
          }
          secEndY = sY;
        }

        y = Math.max(pY, secEndY) + 16;

        const statementLines =
          docData.type === 'STATEMENT' ? docData.statementLines : undefined;
        if (statementLines) {
          y = this.renderStatementTable(doc, docData, statementLines, y, {
            margins,
            contentWidth,
            pageHeight,
            regularFont,
            boldFont,
            primaryColor,
            tableFontSize,
            rowPadding,
            headerBackgroundColor: config.itemsTable.headerBackgroundColor,
            headerTextColor: config.itemsTable.headerTextColor,
            zebraStriping: config.itemsTable.zebraStriping,
            label: L,
            digits,
            date,
            ltr,
          });
        } else {
          // --- 3. ITEMS TABLE ---
          // A packing slip is quantities only, whatever its template says.
          const t =
            docData.type === 'DELIVERY_NOTE'
              ? {
                  ...config.itemsTable,
                  showUnitPrice: false,
                  showDiscount: false,
                  showTaxRate: false,
                  showLineTotal: false,
                }
              : config.itemsTable;
          const columns: TableColumn[] = [];

          // A column of dashes says nothing, so it shows only when a line has a code.
          const showItemCode =
            t.showItemCode && docData.items.some((item) => !!item.code);
          const codeWidth = showItemCode ? 65 : 0;
          // Number columns are as wide as their widest figure, so a price
          // never wraps mid-number; the description takes what is left.
          doc.font(regularFont).fontSize(tableFontSize);
          const fit = (texts: string[], min: number, max = 120) =>
            Math.min(
              max,
              Math.ceil(
                Math.max(
                  min,
                  ...texts.map((text) => doc.widthOfString(text) + 10),
                ),
              ),
            );
          const qtyWidth = t.showQuantity
            ? fit(
                docData.items.map((item) =>
                  item.quantity != null
                    ? digits(quantityWithUnit(item.quantity, item.unit))
                    : '',
                ),
                45,
              )
            : 0;
          const priceWidth = t.showUnitPrice
            ? fit(
                docData.items.map((item) =>
                  item.unitPrice != null
                    ? unitMoney(item.unitPrice, docData.currency)
                    : '',
                ),
                65,
              )
            : 0;
          const discountWidth = t.showDiscount ? 48 : 0;
          const taxWidth = t.showTaxRate ? 45 : 0;
          const totalColWidth = t.showLineTotal
            ? fit(
                docData.items.map((item) =>
                  item.amount != null
                    ? money(item.amount, docData.currency)
                    : '',
                ),
                70,
              )
            : 0;

          const fixedSum =
            codeWidth +
            qtyWidth +
            priceWidth +
            discountWidth +
            taxWidth +
            totalColWidth;
          const descWidth = Math.max(100, contentWidth - fixedSum);

          if (showItemCode) {
            columns.push({
              id: 'code',
              label: L('itemCode', '\n'),
              width: codeWidth,
              align: 'left',
              x: 0,
            });
          }
          if (t.showDescription) {
            columns.push({
              id: 'description',
              label: L('description', '\n'),
              width: descWidth,
              align: 'left',
              x: 0,
            });
          }
          if (t.showQuantity) {
            columns.push({
              id: 'quantity',
              label: L('quantity', '\n'),
              width: qtyWidth,
              align: 'right',
              x: 0,
            });
          }
          if (t.showUnitPrice) {
            columns.push({
              id: 'unitPrice',
              label: L('unitPrice', '\n'),
              width: priceWidth,
              align: 'right',
              x: 0,
            });
          }
          if (t.showDiscount) {
            columns.push({
              id: 'discount',
              label: L('discountPercent', '\n'),
              width: discountWidth,
              align: 'right',
              x: 0,
            });
          }
          if (t.showTaxRate) {
            columns.push({
              id: 'taxRate',
              label: L('taxPercent', '\n'),
              width: taxWidth,
              align: 'right',
              x: 0,
            });
          }
          if (t.showLineTotal) {
            columns.push({
              id: 'lineTotal',
              label: L('lineTotal', '\n'),
              width: totalColWidth,
              align: 'right',
              x: 0,
            });
          }

          // Calculate column X coordinates
          let cX = margins.left;
          for (const col of columns) {
            col.x = cX;
            cX += col.width;
          }

          const renderTableHeader = (headerY: number): number => {
            const headerHeight = language === 'bilingual' ? 32 : 22;
            const headerBg =
              config.itemsTable.headerBackgroundColor || primaryColor;
            const headerTextColor =
              config.itemsTable.headerTextColor || '#ffffff';

            doc
              .rect(margins.left, headerY, contentWidth, headerHeight)
              .fill(headerBg);

            doc.font(boldFont).fontSize(8).fillColor(headerTextColor);

            for (const col of columns) {
              const pad = 4;
              const x = col.align === 'right' ? col.x : col.x + pad;
              const w = col.width - 8;
              doc.text(col.label.toUpperCase(), x, headerY + 6.5, {
                width: w,
                align: col.align,
              });
            }

            const afterHeaderY = headerY + headerHeight;
            doc
              .moveTo(margins.left, afterHeaderY)
              .lineTo(margins.left + contentWidth, afterHeaderY)
              .strokeColor('#cbd5e1')
              .lineWidth(0.5)
              .stroke();
            return afterHeaderY + 2;
          };

          y = renderTableHeader(y);

          const descCol = columns.find((c) => c.id === 'description');

          if (docData.items && docData.items.length > 0) {
            for (let i = 0; i < docData.items.length; i++) {
              const item = docData.items[i];

              let itemDescHeight = 12;
              if (descCol && item.description) {
                doc.font(regularFont).fontSize(tableFontSize);
                itemDescHeight = doc.heightOfString(itemDescription(item), {
                  width: descCol.width - 8,
                });
              }
              const rowHeight = Math.max(16, itemDescHeight + rowPadding * 2);

              // Pagination threshold
              if (y + rowHeight > pageHeight - margins.bottom - 45) {
                doc.addPage({
                  size: 'A4',
                  margins,
                });
                y = margins.top;
                y = renderTableHeader(y);
              }

              // Zebra striping
              if (config.itemsTable.zebraStriping && i % 2 === 1) {
                doc
                  .rect(margins.left, y, contentWidth, rowHeight)
                  .fill('#f8fafc');
              }

              doc
                .font(regularFont)
                .fontSize(tableFontSize)
                .fillColor('#1e293b');

              for (const col of columns) {
                const pad = 4;
                const cellW = col.width - pad * 2;
                const cellX = col.x + pad;
                const cellY = y + rowPadding;

                let cellText = '—';
                switch (col.id) {
                  case 'code':
                    cellText = item.code || '—';
                    break;
                  case 'description':
                    cellText = itemDescription(item);
                    break;
                  case 'quantity':
                    cellText =
                      item.quantity != null
                        ? digits(quantityWithUnit(item.quantity, item.unit))
                        : '—';
                    break;
                  case 'unitPrice':
                    cellText =
                      item.unitPrice != null
                        ? unitMoney(item.unitPrice, docData.currency)
                        : '—';
                    break;
                  case 'discount':
                    cellText =
                      item.discount != null ? digits(`${item.discount}%`) : '—';
                    break;
                  case 'taxRate':
                    cellText =
                      item.taxRate != null ? digits(`${item.taxRate}%`) : '—';
                    break;
                  case 'lineTotal':
                    cellText =
                      item.amount != null
                        ? money(item.amount, docData.currency)
                        : '—';
                    break;
                }

                doc.text(cellText, cellX, cellY, {
                  width: cellW,
                  align: col.align,
                });
              }

              y += rowHeight;

              // Row separator
              doc
                .moveTo(margins.left, y)
                .lineTo(margins.left + contentWidth, y)
                .strokeColor('#f1f5f9')
                .stroke();
            }
          } else {
            doc
              .font(regularFont)
              .fontSize(8.5)
              .fillColor('#94a3b8')
              .text(L('noItems'), margins.left + 6, y + 6);
            y += 22;
          }
        }

        // --- 4. STATEMENT SUMMARY & AGING TABLE ---
        if (docData.type === 'STATEMENT' && docData.statementSummary) {
          const summary = docData.statementSummary;
          if (y + 110 > pageHeight - margins.bottom - 45) {
            doc.addPage({ size: 'A4', margins });
            y = margins.top;
          }

          y += 12;
          doc
            .font(boldFont)
            .fontSize(9)
            .fillColor(primaryColor)
            .text(L('accountSummary'), margins.left, y);
          y += 13;

          const summaryBoxW = contentWidth / 3;
          doc.rect(margins.left, y, contentWidth, 34).fill('#f8fafc');
          doc
            .rect(margins.left, y, contentWidth, 34)
            .strokeColor('#e2e8f0')
            .stroke();

          doc.font(boldFont).fontSize(7.5).fillColor(secondaryColor);
          doc.text(L('statementPeriod'), margins.left + 8, y + 5);
          doc.text(L('openingBalance'), margins.left + summaryBoxW + 8, y + 5);
          doc.text(
            L('closingBalance'),
            margins.left + summaryBoxW * 2 + 8,
            y + 5,
          );

          doc.font(regularFont).fontSize(8.5).fillColor('#0f172a');
          doc.text(
            `${date(summary.periodFrom)} - ${date(summary.periodTo)}`,
            margins.left + 8,
            y + 17,
          );
          doc.text(
            money(summary.openingBalance, docData.currency),
            margins.left + summaryBoxW + 8,
            y + 17,
          );
          doc
            .font(boldFont)
            .text(
              money(summary.closingBalance, docData.currency),
              margins.left + summaryBoxW * 2 + 8,
              y + 17,
            );

          y += 42;

          doc
            .font(boldFont)
            .fontSize(9)
            .fillColor(primaryColor)
            .text(L('agingBreakdown'), margins.left, y);
          y += 13;

          const agingCols = [
            { label: L('agingCurrent'), value: summary.aging.current },
            { label: L('aging30'), value: summary.aging.days30 },
            { label: L('aging60'), value: summary.aging.days60 },
            { label: L('aging90'), value: (summary.aging as any).days90 ?? 0 },
            { label: L('aging90Plus'), value: summary.aging.days90Plus },
          ];

          const agingColW = contentWidth / agingCols.length;
          doc.rect(margins.left, y, contentWidth, 34).fill('#f1f5f9');
          doc
            .rect(margins.left, y, contentWidth, 34)
            .strokeColor('#cbd5e1')
            .stroke();

          for (let j = 0; j < agingCols.length; j++) {
            const ac = agingCols[j];
            const ax = margins.left + j * agingColW;
            doc
              .font(boldFont)
              .fontSize(7.5)
              .fillColor(secondaryColor)
              .text(ac.label, ax, y + 5, { width: agingColW, align: 'center' });
            doc
              .font(boldFont)
              .fontSize(8.5)
              .fillColor('#0f172a')
              .text(money(ac.value, docData.currency), ax, y + 17, {
                width: agingColW,
                align: 'center',
              });
          }

          y += 44;
        }

        // --- 5. TOTALS SECTION ---
        // A packing slip carries no prices, and a statement's balance is in
        // its ledger and account summary.
        const showTotals =
          docData.type !== 'DELIVERY_NOTE' &&
          !(docData.type === 'STATEMENT' && statementLines);
        if (docData.totals && showTotals) {
          if (y + 110 > pageHeight - margins.bottom - 45) {
            doc.addPage({ size: 'A4', margins });
            y = margins.top;
          }

          y += 10;
          // Bilingual labels ("Balance Due / الرصيد المستحق") need the room.
          const totalsWidth = language === 'bilingual' ? 300 : 230;
          const totalsX = margins.left + contentWidth - totalsWidth;
          const labelWidth = totalsWidth - 115;
          const valueWidth = 115;

          const renderTotalLine = (
            label: string,
            valueStr: string,
            isHighlighted = false,
          ) => {
            doc
              .font(isHighlighted ? boldFont : regularFont)
              .fontSize(isHighlighted ? 11 : 9)
              .fillColor(isHighlighted ? primaryColor : '#334155')
              .text(label, totalsX, y, { width: labelWidth, align: 'left' })
              .text(valueStr, totalsX + labelWidth, y, {
                width: valueWidth,
                align: 'right',
              });
            y += isHighlighted ? 16 : 14;
          };

          if (config.totals.showSubtotal && docData.totals.subtotal != null) {
            renderTotalLine(
              `${L('subtotal')}${colon}`,
              money(docData.totals.subtotal, docData.currency),
            );
          }
          if (
            config.totals.showDiscountTotal &&
            docData.totals.discounts != null &&
            docData.totals.discounts > 0
          ) {
            renderTotalLine(
              `${L('discount')}${colon}`,
              ltr(`-${money(docData.totals.discounts, docData.currency)}`),
            );
          }
          if (
            config.totals.showTaxSummary &&
            docData.totals.taxes &&
            docData.totals.taxes.length > 0
          ) {
            for (const tax of docData.totals.taxes) {
              renderTotalLine(
                `${taxLabel(tax)}${colon}`,
                money(tax.amount, docData.currency),
              );
            }
          }

          doc
            .moveTo(totalsX, y + 2)
            .lineTo(totalsX + totalsWidth, y + 2)
            .strokeColor('#cbd5e1')
            .stroke();
          y += 6;

          if (config.totals.highlightTotal) {
            doc
              .roundedRect(totalsX - 6, y - 3, totalsWidth + 12, 22, 4)
              .fill('#f1f5f9');
            doc
              .font(boldFont)
              .fontSize(10)
              .fillColor(primaryColor)
              .text(`${L('total')}${colon}`, totalsX, y + 3, {
                width: labelWidth,
                align: 'left',
              })
              .text(
                money(docData.totals.total, docData.currency),
                totalsX + labelWidth,
                y + 3,
                {
                  width: valueWidth,
                  align: 'right',
                },
              );
            y += 25;
          } else {
            renderTotalLine(
              `${L('total')}${colon}`,
              money(docData.totals.total, docData.currency),
              false,
            );
          }

          if (
            config.totals.showAmountPaid &&
            docData.totals.amountPaid != null
          ) {
            renderTotalLine(
              `${L('amountPaid')}${colon}`,
              money(docData.totals.amountPaid, docData.currency),
            );
          }
          // Shown whenever there is one: total less paid is not the balance
          // due without it.
          if (
            config.totals.showBalanceDue &&
            (docData.totals.credited ?? 0) > 0
          ) {
            renderTotalLine(
              `${L('credited')}${colon}`,
              ltr(`-${money(docData.totals.credited, docData.currency)}`),
            );
          }
          if (
            config.totals.showBalanceDue &&
            docData.totals.balanceDue != null
          ) {
            doc
              .moveTo(totalsX, y + 2)
              .lineTo(totalsX + totalsWidth, y + 2)
              .strokeColor('#cbd5e1')
              .stroke();
            y += 4;
            renderTotalLine(
              `${L('balanceDue')}${colon}`,
              money(docData.totals.balanceDue, docData.currency),
              true,
            );
          }
        }

        // --- 6. FOOTER / NOTES / BANK DETAILS / SIGNATURE ---
        if (y + 90 > pageHeight - margins.bottom - 45) {
          doc.addPage({ size: 'A4', margins });
          y = margins.top;
        }

        y += 12;

        // Payment terms are for priced documents; a packing slip has none.
        const terms =
          docData.type === 'DELIVERY_NOTE'
            ? undefined
            : docData.paymentTerms
              ? formatPaymentTerms(docData.paymentTerms)
              : config.footer.paymentTerms;
        // pdfkit's `continued` runs cannot be reordered right to left, so
        // Arabic and bilingual documents put the label on its own line.
        const writeLabelledParagraph = (
          key: DocumentLabelKey,
          text: string,
        ) => {
          doc.font(boldFont).fontSize(8.5).fillColor('#1e293b');
          if (language === 'en') {
            doc.text(`${L(key)}: `, margins.left, y, { continued: true });
            doc.font(regularFont).fillColor('#475569').text(text);
          } else {
            doc.text(`${L(key)}${colon}`, margins.left, y, {
              width: contentWidth,
            });
            doc
              .font(regularFont)
              .fillColor('#475569')
              .text(text, margins.left, doc.y, { width: contentWidth });
          }
          y = doc.y + 4;
        };
        if (docData.leadTime) {
          writeLabelledParagraph('leadTime', docData.leadTime);
        }
        if (terms) {
          writeLabelledParagraph('paymentTerms', terms);
        }

        const notes = docData.notes || config.footer.notes;
        if (notes) {
          writeLabelledParagraph('notes', notes);
        }

        const bank = config.footer.bankDetails;
        const hasBankDetails =
          bank &&
          (bank.bankName ||
            bank.accountNumber ||
            bank.routingOrIban ||
            bank.swiftBic);
        if (hasBankDetails) {
          y += 6;
          doc
            .font(boldFont)
            .fontSize(8.5)
            .fillColor(primaryColor)
            .text(L('bankDetails'), margins.left, y);
          y += 11;
          doc.font(regularFont).fontSize(8).fillColor('#475569');
          if (bank.bankName) {
            doc.text(labelled('bank', bank.bankName), margins.left, y);
            y += 10;
          }
          if (bank.accountName) {
            doc.text(
              labelled('accountName', bank.accountName),
              margins.left,
              y,
            );
            y += 10;
          }
          if (bank.accountNumber) {
            doc.text(
              labelled('accountNumber', bank.accountNumber),
              margins.left,
              y,
            );
            y += 10;
          }
          if (bank.routingOrIban) {
            doc.text(labelled('iban', bank.routingOrIban), margins.left, y);
            y += 10;
          }
          if (bank.swiftBic) {
            doc.text(labelled('swift', bank.swiftBic), margins.left, y);
            y += 10;
          }
        }

        if (docData.type === 'DELIVERY_NOTE') {
          // Whoever takes the goods signs for them: name, signature, date.
          if (y + 80 > pageHeight - margins.bottom - 40) {
            doc.addPage({ size: 'A4', margins });
            y = margins.top;
          }
          y += 18;
          doc
            .font(regularFont)
            .fontSize(8.5)
            .fillColor('#334155')
            .text(L('receivedInGoodOrder'), margins.left, y, {
              width: contentWidth,
            });
          y = doc.y + 28;
          const gap = 20;
          const fieldW = (contentWidth - gap * 2) / 3;
          const fields: DocumentLabelKey[] = [
            'receivedBy',
            'signature',
            'date',
          ];
          fields.forEach((key, i) => {
            const fx = margins.left + i * (fieldW + gap);
            doc
              .moveTo(fx, y)
              .lineTo(fx + fieldW, y)
              .strokeColor('#94a3b8')
              .lineWidth(0.75)
              .stroke();
            doc
              .font(regularFont)
              .fontSize(7.5)
              .fillColor('#64748b')
              .text(L(key), fx, y + 4, { width: fieldW });
          });
          y += 24;
        } else if (config.footer.showSignatureBlock) {
          if (y + 60 > pageHeight - margins.bottom - 40) {
            doc.addPage({ size: 'A4', margins });
            y = margins.top;
          }
          y += 16;
          if (docData.type === 'QUOTE' && docData.party?.name) {
            const sigColW = (contentWidth - 40) / 2;
            const rightSigX = margins.left + sigColW + 40;

            doc.font(boldFont).fontSize(8).fillColor('#334155');
            doc.text(
              `${L('for')} ${orgName.replace(/\n/g, ' / ')}:`,
              margins.left,
              y,
            );
            doc.text(
              `${L('acceptedBy')} ${partyName.replace(/\n/g, ' / ')}:`,
              rightSigX,
              y,
            );
            y += 24;

            doc
              .moveTo(margins.left, y)
              .lineTo(margins.left + sigColW, y)
              .moveTo(rightSigX, y)
              .lineTo(rightSigX + sigColW, y)
              .strokeColor('#94a3b8')
              .lineWidth(0.75)
              .stroke();

            doc.font(regularFont).fontSize(7.5).fillColor('#64748b');
            doc.text(L('authorizedSignatureDate'), margins.left, y + 4, {
              width: sigColW,
            });
            doc.text(L('clientSignature'), rightSigX, y + 4, {
              width: sigColW,
            });
            y += 20;
          } else {
            const sigW = 180;
            const sigX = margins.left + contentWidth - sigW;
            doc
              .moveTo(sigX, y + 22)
              .lineTo(sigX + sigW, y + 22)
              .strokeColor('#94a3b8')
              .stroke();
            doc
              .font(regularFont)
              .fontSize(8)
              .fillColor('#64748b')
              .text(
                localizedLabel(
                  config.footer.signatureLabel || 'Authorized Signature',
                  DOCUMENT_LABELS.authorizedSignature.ar,
                  language,
                ),
                sigX,
                y + 26,
                {
                  width: sigW,
                  align: 'center',
                },
              );
            y += 40;
          }
        }

        // --- 7. TWO-PASS PAGE NUMBERING ---
        if (config.footer.showPageNumbers) {
          const pageRange = doc.bufferedPageRange();
          const totalPages = pageRange.count;
          for (let i = pageRange.start; i < pageRange.start + totalPages; i++) {
            doc.switchToPage(i);
            const pageNum = i - pageRange.start + 1;
            const savedBottom = doc.page.margins.bottom;
            doc.page.margins.bottom = 0;
            doc
              .font(regularFont)
              .fontSize(7.5)
              .fillColor(secondaryColor)
              .text(
                digits(
                  localizedLabel(
                    `Page ${pageNum} of ${totalPages}`,
                    `${DOCUMENT_LABELS.page.ar} ${pageNum} ${DOCUMENT_LABELS.of.ar} ${totalPages}`,
                    language,
                  ),
                ),
                margins.left,
                pageHeight - margins.bottom + 8,
                {
                  width: contentWidth,
                  align: 'center',
                  lineBreak: false,
                },
              );
            doc.page.margins.bottom = savedBottom;
          }
        }

        doc.end();
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * A statement of account's ledger: Date | Document | Reference | Debit |
   * Credit | Balance, opening balance first, a running balance on every row
   * and the closing balance last. Amounts print without the currency symbol
   * (it is in the header) so no figure wraps.
   */
  private renderStatementTable(
    doc: PDFKit.PDFDocument,
    docData: UniversalDocumentData,
    lines: NonNullable<UniversalDocumentData['statementLines']>,
    startY: number,
    ctx: {
      margins: { top: number; bottom: number; left: number; right: number };
      contentWidth: number;
      pageHeight: number;
      regularFont: string;
      boldFont: string;
      primaryColor: string;
      tableFontSize: number;
      rowPadding: number;
      headerBackgroundColor?: string;
      headerTextColor?: string;
      zebraStriping?: boolean;
      label: (key: DocumentLabelKey, joiner?: string) => string;
      digits: (value: string) => string;
      date: (value: Date | string | undefined | null) => string;
      ltr: (value: string) => string;
    },
  ): number {
    const { margins, contentWidth, pageHeight, regularFont, boldFont } = ctx;
    const L = ctx.label;
    const amount = (value: number | undefined | null) =>
      value == null || value === 0
        ? ''
        : ctx.ltr(
            ctx.digits(
              value.toLocaleString('en-US', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              }),
            ),
          );
    const balance = (value: number) =>
      ctx.ltr(
        ctx.digits(
          value.toLocaleString('en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          }),
        ),
      );

    const summary = docData.statementSummary;
    const opening = summary?.openingBalance ?? 0;
    const closing =
      summary?.closingBalance ?? lines[lines.length - 1]?.balance ?? opening;
    type Row = {
      date: string;
      document: string;
      reference: string;
      debit: string;
      credit: string;
      balance: string;
      bold?: boolean;
    };
    const rows: Row[] = [
      {
        date: summary ? ctx.date(summary.periodFrom) : '',
        document: L('balanceBroughtForward'),
        reference: '',
        debit: '',
        credit: '',
        balance: balance(opening),
        bold: true,
      },
      ...lines.map((line) => ({
        date: ctx.date(line.date),
        document:
          (docData.language === 'ar'
            ? line.documentAr || line.document
            : docData.language === 'bilingual' && line.documentAr
              ? `${line.document}\n${line.documentAr}`
              : line.document) || '',
        reference: line.reference || '',
        debit: amount(line.debit),
        credit: amount(line.credit),
        balance: balance(line.balance),
      })),
      {
        date: summary ? ctx.date(summary.periodTo) : '',
        document: L('closingBalance'),
        reference: '',
        debit: '',
        credit: '',
        balance: balance(closing),
        bold: true,
      },
    ];

    doc.font(boldFont).fontSize(ctx.tableFontSize);
    const fit = (texts: string[], min: number) =>
      Math.ceil(
        Math.max(min, ...texts.map((text) => doc.widthOfString(text) + 10)),
      );
    const dateW = fit(
      rows.map((r) => r.date),
      62,
    );
    const debitW = fit(
      rows.map((r) => r.debit),
      68,
    );
    const creditW = fit(
      rows.map((r) => r.credit),
      68,
    );
    const balanceW = fit(
      rows.map((r) => r.balance),
      74,
    );
    const rest = Math.max(
      160,
      contentWidth - dateW - debitW - creditW - balanceW,
    );
    // The document column is as wide as it needs (up to half); the reference
    // gets the rest.
    doc.font(regularFont).fontSize(ctx.tableFontSize);
    const documentW = Math.min(
      Math.round(rest * 0.5),
      fit(
        rows.map((r) => r.document.split('\n')[0]),
        90,
      ),
    );
    const referenceW = rest - documentW;
    const ccy = docData.currency;
    const columns: Array<{
      key: keyof Omit<Row, 'bold'>;
      label: string;
      width: number;
      align: 'left' | 'right';
    }> = [
      { key: 'date', label: L('date', '\n'), width: dateW, align: 'left' },
      {
        key: 'document',
        label: L('document', '\n'),
        width: documentW,
        align: 'left',
      },
      {
        key: 'reference',
        label: L('reference', '\n'),
        width: referenceW,
        align: 'left',
      },
      {
        key: 'debit',
        label: `${L('debit', '\n')} (${ccy})`,
        width: debitW,
        align: 'right',
      },
      {
        key: 'credit',
        label: `${L('credit', '\n')} (${ccy})`,
        width: creditW,
        align: 'right',
      },
      {
        key: 'balance',
        label: `${L('balance', '\n')} (${ccy})`,
        width: balanceW,
        align: 'right',
      },
    ];
    let x = margins.left;
    const xs = columns.map((col) => {
      const at = x;
      x += col.width;
      return at;
    });

    const headerHeight = docData.language === 'bilingual' ? 32 : 22;
    const drawHeader = (top: number): number => {
      doc
        .rect(margins.left, top, contentWidth, headerHeight)
        .fill(ctx.headerBackgroundColor || ctx.primaryColor);
      doc
        .font(boldFont)
        .fontSize(8)
        .fillColor(ctx.headerTextColor || '#ffffff');
      columns.forEach((col, i) => {
        doc.text(col.label.toUpperCase(), xs[i] + 4, top + 6.5, {
          width: col.width - 8,
          align: col.align,
        });
      });
      return top + headerHeight + 2;
    };

    let y = drawHeader(startY);
    rows.forEach((row, index) => {
      doc.font(row.bold ? boldFont : regularFont).fontSize(ctx.tableFontSize);
      const height = Math.max(
        ...columns.map((col) =>
          row[col.key]
            ? doc.heightOfString(row[col.key], { width: col.width - 8 })
            : 0,
        ),
        10,
      );
      const rowHeight = Math.max(16, height + ctx.rowPadding * 2);
      if (y + rowHeight > pageHeight - margins.bottom - 45) {
        doc.addPage({ size: 'A4', margins });
        y = drawHeader(margins.top);
      }
      if (ctx.zebraStriping && index % 2 === 1) {
        doc.rect(margins.left, y, contentWidth, rowHeight).fill('#f8fafc');
      }
      doc
        .font(row.bold ? boldFont : regularFont)
        .fontSize(ctx.tableFontSize)
        .fillColor('#1e293b');
      columns.forEach((col, i) => {
        if (!row[col.key]) return;
        doc.text(row[col.key], xs[i] + 4, y + ctx.rowPadding, {
          width: col.width - 8,
          align: col.align,
        });
      });
      y += rowHeight;
      doc
        .moveTo(margins.left, y)
        .lineTo(margins.left + contentWidth, y)
        .strokeColor('#f1f5f9')
        .lineWidth(0.5)
        .stroke();
    });
    return y;
  }

  /**
   * Replica of the tenant's legacy Invoice Ninja design: maroon wedge top
   * right holding the company block, logo top left, centred title between
   * hairlines, client/meta row, charcoal-banded items table, totals beside
   * the terms, and a maroon wave footer with contact details.
   */
  private renderInvoiceNinjaLayout(
    doc: PDFKit.PDFDocument,
    docData: UniversalDocumentData,
    config: DocumentTemplateConfig,
    ctx: {
      logoBuffer: Buffer | null;
      regularFont: string;
      boldFont: string;
      docTitle: string;
      orgName: string;
      partyName: string;
      partyAddress?: string;
    },
  ): void {
    const {
      logoBuffer,
      regularFont,
      boldFont,
      docTitle,
      orgName,
      partyName,
      partyAddress,
    } = ctx;
    // This layout positions everything absolutely, right into the page
    // edges — pdfkit must not auto-break on the template's margins.
    doc.page.margins = { top: 0, bottom: 0, left: 0, right: 0 };
    const PW = doc.page.width;
    const PH = doc.page.height;
    const ACCENT = '#94436e';
    const OLIVE = '#6b8e23';
    const HDR = '#696969';
    const ROWBG = '#f5f5f5';
    const RULE = '#d8d8d8';
    const BLACK = '#000000';
    const LEFT = 13.4;
    const RIGHT = 582.8;
    const TABLE_W = RIGHT - LEFT;
    const BOTTOM_LIMIT = 715;

    const ccy = docData.currency || 'AED';
    const money = (v: number | null | undefined) =>
      v == null
        ? ''
        : `${Number(v).toLocaleString('en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })} ${ccy}`;
    const unitMoney = (v: number | null | undefined) =>
      v == null ? '' : `${unitPriceDigits(v)} ${ccy}`;
    const nDate = (v: Date | string | null | undefined) =>
      formatDisplayDate(v, { timeZone: DOCUMENT_TIME_ZONE }, '');
    const typeName =
      {
        INVOICE: 'Invoice',
        QUOTE: 'Quote',
        PURCHASE_ORDER: 'Purchase Order',
        DELIVERY_NOTE: 'Delivery Note',
        STATEMENT: 'Statement',
      }[docData.type as string] || 'Document';

    const org = docData.organization;
    const COUNTRY_NAMES: Record<string, string> = {
      AE: 'United Arab Emirates',
      SA: 'Saudi Arabia',
      QA: 'Qatar',
      KW: 'Kuwait',
      BH: 'Bahrain',
      OM: 'Oman',
      US: 'United States',
      GB: 'United Kingdom',
      IN: 'India',
    };
    const orgParts = (org.address || '')
      .split(/,\s*/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => COUNTRY_NAMES[s] || s);
    const orgAddrLines =
      orgParts.length > 2
        ? [
            orgParts[0],
            orgParts.slice(1, -1).join(', '),
            orgParts[orgParts.length - 1],
          ]
        : orgParts;
    const companyLines = [
      orgName,
      ...(config.header.showCompanyAddress ? orgAddrLines : []),
      config.header.showCompanyTaxId && org.taxId ? `TRN : ${org.taxId}` : null,
    ].filter(Boolean) as string[];

    const WAVE_TOP: Array<[number, number]> = [
      [0, 788.6],
      [11, 788.6],
      [22, 788.6],
      [44.2, 788.6],
      [66.1, 784.2],
      [88.1, 779.9],
      [110.3, 770.8],
      [132.2, 766.6],
      [154.2, 762.1],
      [176.4, 762.1],
      [198.3, 770.9],
      [220.3, 779.9],
      [242.5, 797.2],
      [264.3, 790.8],
      [286.4, 784],
      [308.5, 753.5],
      [330.4, 751.1],
      [352.5, 748.9],
      [374.6, 775.4],
      [396.5, 779.8],
      [418.5, 784],
      [440.7, 766.7],
      [462.6, 762.1],
      [484.6, 757.6],
      [506.8, 766.7],
      [528.7, 764.3],
      [550.7, 762.1],
      [572.9, 748.9],
      [583.6, 742.3],
      [594.8, 735.7],
    ];

    // Furniture drawn on every page after the content is laid out, so it
    // always sits above anything flowing underneath.
    const drawChrome = () => {
      doc.save();
      doc
        .moveTo(289.5, 3.7)
        .lineTo(594.8, 3.7)
        .lineTo(594.8, 95.4)
        .lineTo(497.1, 95.4)
        .closePath()
        .fill(ACCENT);

      doc.font(regularFont).fontSize(9).fillColor('#ffffff');
      companyLines.forEach((line, i) => {
        doc.text(line, 295, 18 + i * 13.1, {
          width: 290,
          align: 'right',
          lineBreak: false,
        });
      });

      if (logoBuffer && config.header.showLogo) {
        try {
          doc.image(logoBuffer, 12, 10, { fit: [78, 54] });
        } catch {
          /* logo simply doesn't print */
        }
      }

      doc.moveTo(WAVE_TOP[0][0], WAVE_TOP[0][1]);
      for (let i = 1; i < WAVE_TOP.length - 1; i++) {
        const [px, py] = WAVE_TOP[i];
        const [nx, ny] = WAVE_TOP[i + 1];
        doc.quadraticCurveTo(px, py, (px + nx) / 2, (py + ny) / 2);
      }
      doc
        .quadraticCurveTo(
          WAVE_TOP[WAVE_TOP.length - 1][0],
          WAVE_TOP[WAVE_TOP.length - 1][1],
          WAVE_TOP[WAVE_TOP.length - 1][0],
          WAVE_TOP[WAVE_TOP.length - 1][1],
        )
        .lineTo(PW, PH)
        .lineTo(0, PH)
        .closePath()
        .fill(ACCENT);

      doc.font(regularFont).fontSize(8).fillColor('#ffffff');
      if (org.website) doc.text(org.website, 10, 811, { lineBreak: false });
      if (org.email) {
        doc.text(org.email, 0, 811, {
          width: PW,
          align: 'center',
          lineBreak: false,
        });
      }
      if (org.phone) {
        doc.text(org.phone, 0, 811, {
          width: 585,
          align: 'right',
          lineBreak: false,
        });
      }
      doc.restore();
    };

    const hairline = (y: number) => {
      doc
        .moveTo(LEFT, y)
        .lineTo(RIGHT, y)
        .strokeColor(RULE)
        .lineWidth(0.7)
        .stroke();
    };

    // Page 1: hairlines, centred title, client block and meta table.
    for (const ry of [141.2, 182.5, 251.2]) hairline(ry);

    doc
      .font(regularFont)
      .fontSize(24)
      .fillColor('#1a2233')
      .text(docTitle, 0, 150, { width: PW, align: 'center', lineBreak: false });

    let blockY = 191;
    doc
      .font(boldFont)
      .fontSize(9)
      .fillColor(BLACK)
      .text(partyName, 22, blockY, { width: 290 });
    blockY += 13;
    doc.font(regularFont);
    const partyLines = (partyAddress || '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const clientLines =
      partyLines.length > 2
        ? [[partyLines[0], partyLines[1]].join(', '), ...partyLines.slice(2)]
        : partyLines;
    for (const line of clientLines) {
      doc.text(line, 22, blockY, { width: 290, lineBreak: false });
      blockY += 13;
    }
    if (docData.party.taxId && config.parties.showTaxId) {
      doc.text(`TRN ${docData.party.taxId}`, 22, blockY, {
        width: 290,
        lineBreak: false,
      });
    }

    const metaRows: Array<[string, string]> = [
      [`${typeName} Number`, docData.number],
      [`${typeName} Date`, nDate(docData.issuedAt)],
      ['Total', money(docData.totals?.total)],
    ];
    metaRows.forEach(([label, value], i) => {
      doc
        .font(regularFont)
        .fontSize(9)
        .fillColor(BLACK)
        .text(label, 440, 191 + i * 13, { width: 64, lineBreak: false })
        .text(value, 507, 191 + i * 13, { width: 76, lineBreak: false });
    });

    // Items table: charcoal band, white labels, light-grey rows.
    const cols = [
      { label: 'Item', x: 22, w: 107, align: 'left' as const },
      { label: 'Description', x: 146, w: 188, align: 'left' as const },
      {
        label: docData.type === 'PURCHASE_ORDER' ? 'Unit Cost' : 'Unit Price',
        x: 351,
        w: 62,
        align: 'left' as const,
      },
      { label: 'Quantity', x: 429, w: 35, align: 'left' as const },
      { label: 'Tax', x: 480, w: 24, align: 'left' as const },
      { label: 'Amount', x: 504.5, w: 78.5, align: 'right' as const },
    ];
    const drawTableHeader = (top: number) => {
      doc.rect(LEFT, top, TABLE_W, 35).fill(HDR);
      doc.font(regularFont).fontSize(9).fillColor('#ffffff');
      for (const c of cols) {
        doc.text(c.label, c.x, top + 13.5, {
          width: c.w,
          align: c.align,
          lineBreak: false,
        });
      }
      return top + 35;
    };

    let y = drawTableHeader(260.1);

    for (const item of docData.items || []) {
      const name = item.code || (item.description || '').split('\n')[0];
      const desc = item.description || '';
      doc.font(regularFont).fontSize(9);
      const descH = desc ? doc.heightOfString(desc, { width: 188 }) : 0;
      const nameH = name ? doc.heightOfString(name, { width: 107 }) : 0;
      const rowH = Math.max(descH, nameH, 11) + 16;

      if (y + rowH > BOTTOM_LIMIT) {
        doc.addPage();
        doc.page.margins = { top: 0, bottom: 0, left: 0, right: 0 };
        y = drawTableHeader(110);
      }

      doc.rect(LEFT, y, TABLE_W, rowH).fill(ROWBG);
      hairline(y);
      hairline(y + rowH);

      const mid = y + (rowH - 9.5) / 2;
      doc.font(regularFont).fontSize(9).fillColor(OLIVE).text(name, 22, mid, {
        width: 107,
      });
      doc
        .fillColor(BLACK)
        .text(desc, 146, y + 8, { width: 188 })
        .text(unitMoney(item.unitPrice), 351, mid, {
          width: 62,
          lineBreak: false,
        })
        .text(item.quantity != null ? String(item.quantity) : '', 429, mid, {
          width: 35,
          lineBreak: false,
        })
        .text(item.taxRate != null ? `${item.taxRate}%` : '', 480, mid, {
          width: 24,
          lineBreak: false,
        })
        .text(item.amount != null ? money(item.amount) : '', 504.5, mid, {
          width: 78.5,
          align: 'right',
          lineBreak: false,
        });

      y += rowH;
    }

    // Terms left, totals right — side by side under the table.
    if (y + 130 > BOTTOM_LIMIT) {
      doc.addPage();
      doc.page.margins = { top: 0, bottom: 0, left: 0, right: 0 };
      y = 110;
    }
    let ty = y + 40;
    const gy0 = ty;

    doc
      .font(boldFont)
      .fontSize(9)
      .fillColor(BLACK)
      .text(`${typeName} Terms:`, 14, ty, { lineBreak: false });
    ty += 11;
    doc.font(regularFont);
    const writeWrapped = (text: string, gap = 0) => {
      for (const line of (text || '')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)) {
        doc.text(line, 14, ty, { width: 350, lineGap: -1 });
        ty = doc.y + 1 + gap;
      }
    };
    writeWrapped(docData.paymentTerms || '');
    writeWrapped(docData.notes || '');

    let gy = gy0;
    const totalRow = (label: string, value: string) => {
      doc
        .font(regularFont)
        .fontSize(9)
        .fillColor(BLACK)
        .text(label, 401, gy, { width: 80, lineBreak: false })
        .text(value, 483, gy, {
          width: 100,
          align: 'right',
          lineBreak: false,
        });
      gy += 15;
    };
    const t = docData.totals;
    if (t) {
      const discounts = t.discounts || 0;
      totalRow('Net', money((t.subtotal ?? 0) + discounts));
      if (t.subtotal != null) totalRow('Subtotal', money(t.subtotal));
      if (discounts > 0) totalRow('Discount', money(-discounts));
      for (const tax of t.taxes || []) {
        const label = /vat/i.test(tax.label || '')
          ? `VAT ${tax.rate}%`
          : `${tax.label || 'Tax'} ${tax.rate}%`;
        totalRow(label, money(tax.amount));
      }
      totalRow('Total', money(t.total));
      // Invoice Ninja always prints Paid to Date on quotes and invoices.
      if (
        docData.type === 'QUOTE' ||
        docData.type === 'INVOICE' ||
        t.amountPaid != null
      ) {
        totalRow('Paid to Date', money(t.amountPaid ?? 0));
      }
      if ((t.credited ?? 0) > 0) {
        totalRow('Credit Notes', money(-t.credited!));
      }
      if (t.balanceDue != null) {
        totalRow('Balance Due', money(t.balanceDue));
      }
    }

    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      drawChrome();
    }
    doc.end();
  }
}
