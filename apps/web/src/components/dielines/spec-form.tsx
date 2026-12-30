'use client';

import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  BOARD_INFO,
  COVERING_INFO,
  CUTOUT_PLACES,
  DIELINE_BOARDS,
  DIELINE_COVERINGS,
  DIELINE_LININGS,
  DIELINE_SHAPES,
  DIELINE_STYLE_LABELS,
  DIELINE_STYLES,
  EDGE_PROFILES,
  isRigidStyle,
  LINING_INFO,
  SHAPED_STYLES,
  type DielineCutout,
  type DielineLoosePart,
  type DielinePanelSpec,
  type DielinePocket,
  type DielineSpec,
} from '@saas/shared';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/field';

const words = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replaceAll('_', ' ');
const choices = (values: readonly string[], label: (v: string) => string = words) => values.map((value) => ({ value, label: label(value) }));

const liningChoices = choices(DIELINE_LININGS, (l) => LINING_INFO[l as keyof typeof LINING_INFO].label);

/** A number that can be half typed ("12.") without losing its dot. */
export function Mm({
  label,
  value,
  onChange,
  hint,
  signed = false,
  unit = 'mm',
}: {
  label: string;
  value: number | null | undefined;
  onChange: (value: number | null) => void;
  hint?: string;
  signed?: boolean;
  unit?: string;
}) {
  const [text, setText] = useState(value == null ? '' : String(value));
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    // Changed from outside: a suggestion taken, or the change undone.
    setSeen(value);
    if (Number(text) !== value || text === '') setText(value == null ? '' : String(value));
  }
  const parsed = text.trim() === '' ? null : Number(text.replace(',', '.'));
  const bad = parsed !== null && (!Number.isFinite(parsed) || (!signed && parsed < 0));
  return (
    <Input
      label={unit ? `${label} (${unit})` : label}
      inputMode="decimal"
      value={text}
      hint={hint}
      error={bad ? 'Type a number.' : undefined}
      onChange={(event) => {
        const next = event.target.value;
        setText(next);
        const n = next.trim() === '' ? null : Number(next.replace(',', '.'));
        if (n === null || (Number.isFinite(n) && (signed || n >= 0))) {
          const kept = n === 0 && !signed ? null : n;
          setSeen(kept);
          onChange(kept);
        }
      }}
    />
  );
}

type Opening = DielineCutout | DielinePocket;

/** Windows on the box, or pockets in its insert: the same fields but for the face. */
function Openings<T extends Opening>({
  title,
  addLabel,
  items,
  blank,
  onChange,
}: {
  title: string;
  addLabel: string;
  items: T[];
  blank: T;
  onChange: (items: T[]) => void;
}) {
  const set = (i: number, patch: Partial<Opening>) => onChange(items.map((item, j) => (j === i ? { ...item, ...patch } : item)));
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-semibold text-ink">{title}</legend>
      {items.map((item, i) => (
        <div key={i} className="space-y-3 rounded-xl border border-border p-3" role="group" aria-label={item.label || `${title} ${i + 1}`}>
          <div className="grid grid-cols-2 gap-3">
            {'on' in item && (
              <Select label="On" options={choices(CUTOUT_PLACES)} value={item.on} onChange={(e) => set(i, { on: e.target.value } as Partial<Opening>)} />
            )}
            <Select
              label="Shape"
              // A free outline comes from the AI: it cannot be drawn in a list of fields.
              options={choices(DIELINE_SHAPES.filter((s) => s !== 'polygon' || item.shape === 'polygon'))}
              value={item.shape}
              onChange={(e) => set(i, { shape: e.target.value as Opening['shape'] })}
            />
            <Mm label="Width" value={item.width_mm} onChange={(v) => v && set(i, { width_mm: v })} />
            <Mm label="Height" value={item.height_mm} onChange={(v) => v && set(i, { height_mm: v })} />
            <Mm label="Right of centre" signed value={item.from_centre_x_mm ?? 0} onChange={(v) => set(i, { from_centre_x_mm: v })} />
            <Mm label="Above centre" signed value={item.from_centre_y_mm ?? 0} onChange={(v) => set(i, { from_centre_y_mm: v })} />
          </div>
          <Button variant="ghost" size="sm" onClick={() => onChange(items.filter((_, j) => j !== i))}>
            <Trash2 className="size-4" aria-hidden />
            Remove
          </Button>
        </div>
      ))}
      <Button variant="outline" size="sm" onClick={() => onChange([...items, blank])}>
        <Plus className="size-4" aria-hidden />
        {addLabel}
      </Button>
    </fieldset>
  );
}

/** Everything a description says, as fields. What a style does not use is not shown. */
export function SpecForm({ spec, onChange }: { spec: DielineSpec; onChange: (spec: DielineSpec) => void }) {
  const set = (patch: Partial<DielineSpec>) => onChange({ ...spec, ...patch });
  const { style } = spec;
  const rigid = isRigidStyle(style);
  const shaped = SHAPED_STYLES.includes(style);
  const boxed = !['folded_card', 'paper_bag', 'parts_only', 'custom_fold'].includes(style);
  const insert = spec.insert ?? null;
  const loose = spec.loose_parts ?? [];
  const setLoose = (i: number, patch: Partial<DielineLoosePart>) =>
    set({ loose_parts: loose.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const panels = spec.panels ?? [];
  const setPanel = (i: number, patch: Partial<DielinePanelSpec>) => set({ panels: panels.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const sizes: [keyof DielineSpec & ('length_mm' | 'width_mm' | 'height_mm'), string][] =
    style === 'parts_only'
      ? []
      : style === 'folded_card'
        ? [['width_mm', 'Folded width'], ['height_mm', 'Folded height']]
        : style === 'paper_bag'
          ? [['length_mm', 'Width'], ['width_mm', 'Gusset'], ['height_mm', 'Height']]
          : [['length_mm', 'Length'], ['width_mm', 'Width'], ['height_mm', 'Height']];

  return (
    <div className="space-y-5">
      <Input label="Name" value={spec.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} />
      <Select
        label="Style"
        options={choices(DIELINE_STYLES.filter((s) => s !== 'custom_fold' || style === s), (s) => DIELINE_STYLE_LABELS[s as DielineSpec['style']])}
        value={style}
        onChange={(e) => set({ style: e.target.value as DielineSpec['style'] })}
      />
      {sizes.length > 0 && (
        <div className="grid grid-cols-3 gap-3">
          {sizes.map(([key, label]) => (
            <Mm key={key} label={label} value={spec[key]} onChange={(v) => set({ [key]: v })} />
          ))}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        {boxed && (
          <Select
            label="Sizes are"
            options={choices(['inside', 'outside'])}
            value={spec.sizes_are ?? 'inside'}
            onChange={(e) => set({ sizes_are: e.target.value as 'inside' | 'outside' })}
          />
        )}
        {shaped && (
          <Select
            label="Floor shape"
            options={choices(DIELINE_SHAPES.filter((s) => s !== 'polygon' || spec.footprint === 'polygon'))}
            value={spec.footprint ?? 'rectangle'}
            onChange={(e) => set({ footprint: e.target.value as DielineSpec['footprint'] })}
          />
        )}
        {shaped && spec.footprint === 'rounded_rectangle' && (
          <Mm label="Corner radius" value={spec.footprint_corner_radius_mm} onChange={(v) => set({ footprint_corner_radius_mm: v })} />
        )}
        <Select
          label="Board"
          placeholder="Usual for the style"
          options={choices(DIELINE_BOARDS, (b) => BOARD_INFO[b as keyof typeof BOARD_INFO].label)}
          value={spec.board ?? ''}
          onChange={(e) => set({ board: (e.target.value || null) as DielineSpec['board'] })}
        />
        <Mm label="Board thickness" value={spec.board_thickness_mm} onChange={(v) => set({ board_thickness_mm: v })} hint="Measure the real board" />
        {rigid && (
          <>
            <Select
              label="Covering"
              options={choices(DIELINE_COVERINGS, (c) => COVERING_INFO[c as keyof typeof COVERING_INFO].label)}
              value={spec.covering ?? 'printed_paper'}
              onChange={(e) => set({ covering: e.target.value as DielineSpec['covering'] })}
            />
            <Mm label="Covering thickness" value={spec.covering_thickness_mm} onChange={(v) => set({ covering_thickness_mm: v })} />
            <Mm label="Turn-in" value={spec.turn_in_mm} onChange={(v) => set({ turn_in_mm: v })} />
            <Select
              label="Lining"
              placeholder="Paper on the floor"
              options={liningChoices}
              value={spec.lining ?? ''}
              onChange={(e) => set({ lining: (e.target.value || null) as DielineSpec['lining'] })}
            />
            {spec.lining && (
              <Select
                label="Lining covers"
                options={[
                  { value: 'floor', label: 'The floor only' },
                  { value: 'all', label: 'Floor, walls and lid' },
                ]}
                value={spec.lining_covers ?? 'floor'}
                onChange={(e) => set({ lining_covers: e.target.value as 'floor' | 'all' })}
              />
            )}
          </>
        )}
        {(style === 'rigid_lid_and_base' || style === 'rigid_shoulder' || (style === 'folding_tray' && spec.with_lid)) && (
          <Mm label="Lid depth" value={spec.lid_height_mm} onChange={(v) => set({ lid_height_mm: v })} />
        )}
        {style === 'rigid_shoulder' && <Mm label="Collar showing" value={spec.reveal_mm} onChange={(v) => set({ reveal_mm: v })} />}
        {style === 'tuck_end' && (
          <Select label="Tuck" options={choices(['reverse', 'straight'])} value={spec.tuck ?? 'reverse'} onChange={(e) => set({ tuck: e.target.value as 'reverse' | 'straight' })} />
        )}
        {style === 'rigid_hinged' && (
          <Select
            label="Held shut by"
            options={[
              { value: 'magnets', label: 'Magnets' },
              { value: 'none', label: 'Nothing' },
            ]}
            value={spec.closure ?? 'magnets'}
            onChange={(e) => set({ closure: e.target.value as DielineSpec['closure'] })}
          />
        )}
        {style === 'rigid_drawer' && (
          <Select
            label="Pull"
            options={choices(['ribbon', 'thumb_notch', 'none'])}
            value={spec.pull ?? 'ribbon'}
            onChange={(e) => set({ pull: e.target.value as DielineSpec['pull'] })}
          />
        )}
        {style === 'folded_card' && (
          <Select label="Folds at the" options={choices(['side', 'top', 'none'])} value={spec.fold ?? 'side'} onChange={(e) => set({ fold: e.target.value as DielineSpec['fold'] })} />
        )}
      </div>
      {style === 'folding_tray' && (
        <label className="flex min-h-8 items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={Boolean(spec.with_lid)} onChange={(e) => set({ with_lid: e.target.checked })} />
          Draw a matching lid as well
        </label>
      )}
      {style === 'rigid_hinged' && (
        <label className="flex min-h-8 items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={Boolean(spec.collar)} onChange={(e) => set({ collar: e.target.checked })} />
          An inner collar that the lid closes over
        </label>
      )}
      {shaped && (
        <div className="grid grid-cols-3 gap-3">
          <Select
            label="Top edge"
            options={choices(EDGE_PROFILES, (p) => (p === 'battlement' ? 'Castle teeth' : words(p)))}
            value={spec.wall_edge?.profile ?? 'plain'}
            onChange={(e) =>
              set({ wall_edge: e.target.value === 'plain' ? null : { ...spec.wall_edge, profile: e.target.value as (typeof EDGE_PROFILES)[number] } })
            }
          />
          {spec.wall_edge && (
            <>
              <Mm label="Depth" value={spec.wall_edge.depth_mm} onChange={(v) => spec.wall_edge && set({ wall_edge: { ...spec.wall_edge, depth_mm: v } })} />
              <Mm label="Repeat" value={spec.wall_edge.pitch_mm} onChange={(v) => spec.wall_edge && set({ wall_edge: { ...spec.wall_edge, pitch_mm: v } })} />
            </>
          )}
        </div>
      )}
      {(boxed || style === 'custom_fold') && (
        <Openings<DielineCutout>
          title="Windows and openings"
          addLabel="Add an opening"
          items={spec.cutouts ?? []}
          blank={{ on: 'lid', shape: 'rectangle', width_mm: 60, height_mm: 40 }}
          onChange={(cutouts) => set({ cutouts })}
        />
      )}
      {boxed && style !== 'sleeve' && (
        <div className="space-y-3">
          <Select
            label="Insert"
            options={[
              { value: 'none', label: 'None' },
              { value: 'foam', label: 'Foam with pockets' },
              { value: 'board', label: 'Board with pockets' },
              { value: 'dividers', label: 'Dividers' },
            ]}
            value={insert?.kind ?? 'none'}
            onChange={(e) => {
              const kind = e.target.value as 'none' | 'foam' | 'board' | 'dividers';
              set({ insert: kind === 'none' ? null : { ...insert, kind, ...(kind === 'dividers' ? { rows: insert?.rows ?? 2, columns: insert?.columns ?? 3 } : {}) } });
            }}
          />
          {insert && insert.kind !== 'none' && (
            <div className="grid grid-cols-3 gap-3">
              <Mm label={insert.kind === 'dividers' ? 'Divider height' : 'Thickness'} value={insert.thickness_mm} onChange={(v) => set({ insert: { ...insert, thickness_mm: v } })} />
              {insert.kind === 'dividers' && (
                <>
                  <Mm label="Rows" unit="" value={insert.rows} onChange={(v) => set({ insert: { ...insert, rows: v ? Math.min(12, Math.round(v)) || 1 : null } })} />
                  <Mm label="Columns" unit="" value={insert.columns} onChange={(v) => set({ insert: { ...insert, columns: v ? Math.min(12, Math.round(v)) || 1 : null } })} />
                </>
              )}
            </div>
          )}
          {insert && (insert.kind === 'foam' || insert.kind === 'board') && (
            <Select
              label="Insert covered in"
              placeholder="Nothing"
              options={liningChoices}
              value={insert.covered_in ?? ''}
              onChange={(e) => set({ insert: { ...insert, covered_in: (e.target.value || null) as DielineSpec['lining'] } })}
            />
          )}
          {insert && (insert.kind === 'foam' || insert.kind === 'board') && (
            <Openings<DielinePocket>
              title="Pockets"
              addLabel="Add a pocket"
              items={insert.pockets ?? []}
              blank={{ shape: 'rounded_rectangle', corner_radius_mm: 4, width_mm: 50, height_mm: 50 }}
              onChange={(pockets) => set({ insert: { ...insert, pockets } })}
            />
          )}
        </div>
      )}
      {loose.length > 0 && (
        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-ink">Loose parts</legend>
          {loose.map((p, i) => (
            <div key={i} role="group" aria-label={p.name} className="space-y-3 rounded-xl border border-border p-3">
              <div className="grid grid-cols-2 gap-3">
                <Input label="Name" value={p.name} maxLength={80} onChange={(e) => setLoose(i, { name: e.target.value })} />
                <Mm label="Per box" unit="" value={p.per_box ?? 1} onChange={(v) => setLoose(i, { per_box: v ? Math.round(v) || 1 : null })} />
                <Mm label="Width" value={p.width_mm} onChange={(v) => v && setLoose(i, { width_mm: v })} />
                <Mm label="Height" value={p.height_mm} onChange={(v) => v && setLoose(i, { height_mm: v })} />
              </div>
              <Button variant="ghost" size="sm" onClick={() => set({ loose_parts: loose.filter((_, j) => j !== i) })}>
                <Trash2 className="size-4" aria-hidden />
                Remove
              </Button>
            </div>
          ))}
        </fieldset>
      )}
      {style === 'custom_fold' && (
        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-ink">Panels</legend>
          <p className="text-xs text-ink-muted">Each panel folds up from the one it is joined to. To add or move one, ask for the change in words.</p>
          {panels.map((p, i) => (
            <div key={p.id} role="group" aria-label={p.label || p.id} className="rounded-xl border border-border p-3">
              <p className="mb-2 text-sm font-medium text-ink">{p.label || p.id}</p>
              <div className="grid grid-cols-3 gap-3">
                <Mm label="Width" value={p.width_mm} onChange={(v) => v && setPanel(i, { width_mm: v })} />
                <Mm label="Height" value={p.height_mm} onChange={(v) => v && setPanel(i, { height_mm: v })} />
                {p.joined_to && <Mm label="Fold" unit="degrees" signed value={p.fold_degrees ?? 90} onChange={(v) => setPanel(i, { fold_degrees: v })} />}
              </div>
            </div>
          ))}
        </fieldset>
      )}
    </div>
  );
}
