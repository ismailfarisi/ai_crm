import type { RfqProductKind } from '../costing/rfq';

/**
 * A packaging house's own rules on what it takes on, checked on every RFQ so
 * a quote that breaks one is flagged before anyone prices it.
 *
 * Nothing here refuses a job. A flag says what was found and why it matters;
 * the owner decides.
 */
export interface HouseRules {
  /** Don't take a job whose only box is a shipping mailer. */
  noStandaloneMailer: boolean;
  /** Flag any part made of plastic: film, foam, acrylic, PVC, vinyl. */
  flagPlastics: boolean;
  /**
   * Materials the house builds its work around. An RFQ that mentions one is
   * noted as a fit, and it is never counted as plastic.
   */
  coreMaterials: string[];
  /** The owner's words for each rule, quoted in the flag. */
  wording: { mailer: string | null; plastics: string | null; core: string | null };
}

/** Every rule off: a shop turns on the ones it keeps, in its quoting playbook. */
export const DEFAULT_HOUSE_RULES: HouseRules = {
  noStandaloneMailer: false,
  flagPlastics: false,
  coreMaterials: [],
  wording: { mailer: null, plastics: null, core: null },
};

/** One item as the rules see it: what it is and anything said about it. */
export interface RuleCheckItem {
  kind: RfqProductKind | null;
  description?: string | null;
  insert?: string | null;
  covering?: string | null;
}

export type HouseRuleCode = 'MAILER_ONLY' | 'PLASTIC_PART' | 'CORE_MATERIAL';

export interface HouseRuleFlag {
  code: HouseRuleCode;
  /** `ask`: check with the owner before quoting. `info`: worth knowing. */
  severity: 'ask' | 'info';
  /** Index into the items checked; absent when the flag is about the job. */
  itemIndex?: number;
  /** What was found, e.g. "clear window film". */
  found: string[];
  message: string;
}

/**
 * Leather-look coverings are polyurethane-coated, but a house that works in
 * PU leather does not count them as plastic parts.
 */
const LEATHER_LOOK = /\b(pu|vegan|faux|synthetic|artificial)[\s-]*leather\b|\bleatherette\b/gi;

const PLASTIC_TERMS: { pattern: RegExp; name: string }[] = [
  { pattern: /\bplastics?\b/i, name: 'plastic' },
  { pattern: /\bPVC\b/, name: 'PVC' },
  { pattern: /\bPET\b(?!\s*food)/, name: 'PET' },
  { pattern: /\bAPET\b/, name: 'PET' },
  { pattern: /\b(acrylic|perspex|plexiglass?)\b/i, name: 'acrylic' },
  { pattern: /\bEVA\b/i, name: 'EVA foam' },
  { pattern: /\b(XLPE|PE foam|polyethylene|polyethene|polystyrene|styrofoam)\b/i, name: 'plastic foam' },
  { pattern: /\bfoam\b/i, name: 'foam' },
  { pattern: /\b(polypropylene|PP)\b/, name: 'polypropylene' },
  { pattern: /\b(ABS|polycarbonate)\b/, name: 'hard plastic' },
  { pattern: /\bvinyl\b/i, name: 'vinyl' },
  { pattern: /\bpoly\s*(bag|mailer|sleeve)s?\b/i, name: 'poly bag' },
  { pattern: /\b(cellophane|acetate|blister)\b/i, name: 'clear film' },
  { pattern: /\b(window|clear|transparent)\s+(film|window|sticker|label|lid|pocket)s?\b/i, name: 'clear film' },
  { pattern: /\b(transparent|clear)\b.*\bsticker/i, name: 'clear film sticker' },
  { pattern: /\bbubble\s*wrap\b/i, name: 'bubble wrap' },
];

/** The plastic materials a piece of text mentions, PU leather left out. */
export function plasticTermsIn(text: string | null | undefined): string[] {
  if (!text) return [];
  const cleaned = text.replace(LEATHER_LOOK, ' ');
  const found = new Set<string>();
  for (const term of PLASTIC_TERMS) {
    if (term.pattern.test(cleaned)) found.add(term.name);
  }
  // "foam" is already said more precisely when EVA or plastic foam matched.
  if (found.has('foam') && (found.has('EVA foam') || found.has('plastic foam'))) found.delete('foam');
  return [...found];
}

const mentionsMaterial = (text: string, material: string) =>
  new RegExp(`\\b${material.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s-]*')}\\b`, 'i').test(text);

/** The boxes that make a mailer part of a set rather than the job. */
const PRIMARY_BOXES: RfqProductKind[] = ['rigid_box', 'rigid_cylinder', 'carton'];

/**
 * Checks an RFQ's items against the house rules.
 *
 * The mailer rule is about the job, so a mailer that ships a rigid box the
 * house also makes is fine; a mailer alone is flagged, and more firmly when
 * it is plastic.
 */
export function checkHouseRules(items: RuleCheckItem[], rules: HouseRules): HouseRuleFlag[] {
  const flags: HouseRuleFlag[] = [];
  const said = (rule: string | null) => (rule ? ` Your rule: "${rule}".` : '');

  const texts = items.map((item) =>
    [item.description, item.covering, item.insert].filter((part): part is string => !!part).join(' '),
  );

  if (rules.flagPlastics) {
    items.forEach((item, itemIndex) => {
      const found = plasticTermsIn(texts[itemIndex]);
      if (!found.length) return;
      const name = item.description?.trim() || 'This item';
      flags.push({
        code: 'PLASTIC_PART',
        severity: 'ask',
        itemIndex,
        found,
        message: `${name} has a plastic part (${found.join(', ')}). Check before quoting, or offer a paper or board alternative.${said(rules.wording.plastics)}`,
      });
    });
  }

  if (rules.noStandaloneMailer) {
    const kinds = items.map((item) => item.kind);
    const hasMailer = kinds.includes('shipping_mailer');
    const hasPrimary = kinds.some((kind) => kind !== null && PRIMARY_BOXES.includes(kind));
    if (hasMailer && !hasPrimary) {
      const plasticMailer = items.some(
        (item, i) => item.kind === 'shipping_mailer' && plasticTermsIn(texts[i]).length > 0,
      );
      flags.push({
        code: 'MAILER_ONLY',
        severity: 'ask',
        found: plasticMailer ? ['mailer box', 'plastic'] : ['mailer box'],
        message: `This job is a mailer box with no rigid box to go with it${plasticMailer ? ', and the mailer is plastic' : ''}. Check before quoting.${said(rules.wording.mailer)}`,
      });
    }
  }

  for (const material of rules.coreMaterials) {
    items.forEach((item, itemIndex) => {
      if (!mentionsMaterial(texts[itemIndex], material)) return;
      flags.push({
        code: 'CORE_MATERIAL',
        severity: 'info',
        itemIndex,
        found: [material],
        message: `${item.description?.trim() || 'This item'} is in ${material}, one of your core materials.${said(rules.wording.core)}`,
      });
    });
  }

  return flags;
}
