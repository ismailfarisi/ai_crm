import type { ExprValue } from '../costing/expression';
import { mapRfqItemToTemplate, type RfqItemSpec } from '../costing/rfq';
import type { DielineCovering } from './materials';
import type { DielineSpec } from './spec';

/**
 * The die line of a line that is already costed: the same parameters that
 * priced it, so the drawing and the price cannot be for different boxes.
 *
 * Returns null for templates that are not cut from a flat blank this can draw
 * (labels, fabric bags, sheet metal, bought-in goods).
 */
export function dielineSpecFromCosting(templateKey: string, parameters: Record<string, ExprValue>, title: string): DielineSpec | null {
  const n = (key: string): number | null => {
    const v = Number(parameters[key]);
    return parameters[key] !== undefined && parameters[key] !== '' && Number.isFinite(v) && v > 0 ? v : null;
  };
  const is = (key: string, value: ExprValue) => parameters[key] === value;
  const name = title.trim().slice(0, 120) || 'Box';
  const box = { length_mm: n('length_mm'), width_mm: n('width_mm'), height_mm: n('height_mm') };

  switch (templateKey) {
    case 'rigid-box': {
      const height = box.height_mm;
      return {
        title: name,
        style: 'rigid_lid_and_base',
        ...box,
        sizes_are: 'inside',
        board: 'greyboard',
        board_thickness_mm: n('board_thickness_mm'),
        covering: 'printed_paper',
        turn_in_mm: n('turn_in_mm'),
        // The depth the template buys the lid board for.
        lid_height_mm: height ? Math.max(25, Math.round(height * 0.3)) : null,
      };
    }
    case 'handmade-rigid-box': {
      const covering: DielineCovering = is('covering', 'specialty paper')
        ? 'specialty_paper'
        : is('covering', 'printed paper')
          ? 'printed_paper'
          : 'pu_leather';
      return {
        title: name,
        style: is('closure', 'magnetic') ? 'rigid_magnetic' : 'rigid_lid_and_base',
        ...box,
        sizes_are: 'outside',
        board: 'greyboard',
        board_thickness_mm: 3,
        covering,
        ...(is('lining', 'velvet') || is('lining', 'paper')
          ? { lining: is('lining', 'velvet') ? ('fabric' as const) : ('paper' as const), lining_covers: 'all' as const }
          : {}),
        insert:
          is('insert', 'foam') || is('insert', 'board')
            ? { kind: is('insert', 'foam') ? 'foam' : 'board', thickness_mm: is('insert', 'foam') ? insertDepth(n('insert_depth_mm'), box.height_mm) : 2 }
            : null,
      };
    }
    case 'rigid-cylinder':
      return {
        title: name,
        style: parameters.collar === false ? 'rigid_lid_and_base' : 'rigid_shoulder',
        footprint: 'round',
        length_mm: n('diameter_mm'),
        width_mm: n('diameter_mm'),
        height_mm: n('height_mm'),
        sizes_are: 'outside',
        board: 'greyboard',
        board_thickness_mm: n('wall_mm') ?? 1.5,
        covering: 'printed_paper',
        lid_height_mm: n('lid_height_mm'),
        reveal_mm: parameters.collar === false ? null : (n('collar_height_mm') ?? 8),
      };
    case 'eflute-mailer':
      return { title: name, style: 'mailer', ...box, sizes_are: 'inside', board: 'e_flute' };
    case 'rsc-carton':
      return {
        title: name,
        style: 'shipping_carton',
        ...box,
        sizes_are: 'inside',
        board: 'c_flute',
        // Double wall is a B and a C flute together.
        board_thickness_mm: is('board', 'double wall') ? 7 : null,
      };
    case 'folded-card':
      return {
        title: name,
        style: 'folded_card',
        width_mm: n('folded_w_mm'),
        height_mm: n('folded_h_mm'),
        fold: is('fold', 'top') ? 'top' : is('fold', 'none') ? 'none' : 'side',
      };
    case 'paper-bag':
      return {
        title: name,
        style: 'paper_bag',
        length_mm: n('width_mm'),
        width_mm: n('gusset_mm'),
        height_mm: n('height_mm'),
        board: is('paper', 'kraft 120gsm') ? 'kraft_paper' : 'art_paper',
      };
    default:
      return null;
  }
}

const insertDepth = (asked: number | null, height: number | null): number | null =>
  asked === null ? null : height === null ? asked : Math.min(asked, Math.max(5, height - 12));

/** The die line of an item read from a customer's request, by way of the template that would price it. */
export function dielineSpecFromRfqItem(item: RfqItemSpec): DielineSpec | null {
  const mapping = mapRfqItemToTemplate(item);
  return mapping.templateKey ? dielineSpecFromCosting(mapping.templateKey, mapping.parameters, item.description) : null;
}
