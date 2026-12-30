'use client';

import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  costDielineMaterials,
  costedLayers,
  costSetupFor,
  takesLaminate,
  type DielineCostSetup,
  type DielineDrawing,
  type DielineMaterialCostDto,
  type DielineMaterialLine,
  type DielineSpec,
  type MaterialUom,
  type PricedMaterial,
} from '@saas/shared';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/field';
import { Alert, Badge, Card, CardBody, CardHeader, CardTitle, Skeleton } from '@/components/ui/primitives';
import { useDielineMaterialCost, useSaveDielineMaterialCost } from '@/hooks/use-dielines';
import { useOrganization } from '@/hooks/use-organization';
import { formatMoney } from '@/lib/utils';

const UNITS: Record<MaterialUom, [one: string, many: string]> = {
  SHEET: ['sheet', 'sheets'],
  METRE: ['m', 'm'],
  KG: ['kg', 'kg'],
  EACH: ['piece', 'pieces'],
  M2: ['m²', 'm²'],
  M3: ['m³', 'm³'],
  AMOUNT: ['in money', 'in money'],
};
const amount = (n: number, uom: MaterialUom) => `${Number(n.toFixed(3)).toLocaleString('en-GB')} ${UNITS[uom][n === 1 ? 0 : 1]}`;

/** What a sheet or a roll is, so two boards of the same name can be told apart. */
const sizeOf = (m: PricedMaterial) =>
  m.uom === 'SHEET' && m.sheetWidthMm && m.sheetHeightMm ? `${m.sheetWidthMm} x ${m.sheetHeightMm} mm` : m.uom === 'METRE' && m.sheetWidthMm ? `${m.sheetWidthMm} mm roll` : null;

interface MaterialCostCardProps {
  dielineId: string;
  revision: number;
  /** The box on screen, saved or not: the figures follow it as it is changed. */
  spec: DielineSpec;
  drawing: DielineDrawing;
  canManage: boolean;
  unsavedBox: boolean;
}

/** What one box takes in material and costs, at a quantity, layer by layer. */
export function MaterialCostCard(props: MaterialCostCardProps) {
  const { data, isPending, isError } = useDielineMaterialCost(props.dielineId, props.revision, true);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Material cost</CardTitle>
      </CardHeader>
      <CardBody>
        {isPending ? (
          <Skeleton className="h-40 w-full" />
        ) : isError || !data ? (
          <p className="text-sm text-danger">Could not load your materials.</p>
        ) : (
          <MaterialCost {...props} data={data} />
        )}
      </CardBody>
    </Card>
  );
}

function MaterialCost({ dielineId, revision, spec, drawing, canManage, unsavedBox, data }: MaterialCostCardProps & { data: DielineMaterialCostDto }) {
  const currency = useOrganization().data?.baseCurrency;
  const save = useSaveDielineMaterialCost(dielineId, revision);
  const [draft, setDraft] = useState<DielineCostSetup>(data.setup);
  const [quantityText, setQuantityText] = useState(String(data.setup.quantity));
  const [spoilageText, setSpoilageText] = useState(String(Number((data.setup.spoilagePct * 100).toFixed(2))));

  const materials = useMemo(() => Object.fromEntries(data.materials.map((m) => [m.id, m])), [data.materials]);
  const setup = useMemo(() => costSetupFor(spec, drawing, draft), [spec, drawing, draft]);
  const needs = useMemo(() => new Map(costedLayers(drawing, setup).map((n) => [n.key, n])), [drawing, setup]);
  const cost = useMemo(() => costDielineMaterials(drawing, setup, materials), [drawing, setup, materials]);
  const changed = !data.saved || JSON.stringify(setup) !== JSON.stringify(costSetupFor(spec, drawing, data.setup));

  const cuttable = data.materials.filter((m) => sizeOf(m));
  const optionsFrom = (list: PricedMaterial[]) =>
    list.map((m) => ({ value: m.id, label: [m.name, sizeOf(m), m.costConfirmedAt ? null : 'estimate'].filter(Boolean).join(', ') }));
  const money = (n: number, decimals = 2) => formatMoney(n, currency, { decimals });

  const setStock = (key: string, materialId: string) => {
    const stock = { ...setup.stock };
    if (materialId) stock[key] = { ...stock[key], materialId };
    else delete stock[key];
    setDraft({ ...setup, stock });
  };
  const setPart = (key: string, patch: Partial<DielineCostSetup['parts'][number]>) =>
    setDraft({ ...setup, parts: setup.parts.map((p) => (p.key === key ? { ...p, ...patch } : p)) });

  const gaps = cost.lines.filter((l) => l.problem);
  const lineFor = (key: string) => cost.lines.find((l) => l.key === key);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:max-w-md">
        <Input
          label="Quantity"
          inputMode="numeric"
          value={quantityText}
          disabled={!canManage}
          error={Number(quantityText) >= 1 ? undefined : 'Type how many boxes.'}
          onChange={(e) => {
            setQuantityText(e.target.value);
            const n = Math.round(Number(e.target.value));
            if (n >= 1 && n <= 10_000_000) setDraft({ ...setup, quantity: n });
          }}
        />
        <Input
          label="Spoilage (%)"
          inputMode="decimal"
          hint={`Cuts enough for ${cost.cutFor.toLocaleString('en-GB')}`}
          value={spoilageText}
          disabled={!canManage}
          onChange={(e) => {
            setSpoilageText(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value.trim() !== '' && n >= 0 && n <= 100) setDraft({ ...setup, spoilagePct: n / 100 });
          }}
        />
      </div>

      <div className="rounded-xl bg-surface-muted px-4 py-3" aria-live="polite">
        <p className="text-sm text-ink-muted">Material for one box</p>
        <p className="flex flex-wrap items-center gap-2 text-lg font-semibold tabular-nums text-ink">
          {cost.complete ? money(cost.costPerBox) : 'Not known yet'}
          {cost.complete && cost.estimates.length > 0 && <Badge tone="warning">Estimate</Badge>}
        </p>
        <p className="text-sm text-ink-muted">
          {cost.complete
            ? `${money(cost.totalCost)} for ${cost.quantity.toLocaleString('en-GB')}. Material only: labour, printing, overhead and margin are on the quote line.`
            : `${gaps.length} of ${cost.lines.length} ${cost.lines.length === 1 ? 'layer has' : 'layers have'} no figure, so a total would be too low.`}
        </p>
        {cost.complete && cost.estimates.length > 0 && (
          <p className="mt-1 text-sm text-warning">Not confirmed with a supplier: {cost.estimates.join(', ')}.</p>
        )}
      </div>

      {data.suggested.length > 0 && !data.saved && (
        <Alert tone="info">Materials are filled in from your other die lines. Check them, then save.</Alert>
      )}

      <ul className="divide-y divide-border/60">
        {[...needs.values()].map((need) => (
          <Layer
            key={need.key}
            title={need.label}
            sub={need.pieces.map((p) => `${p.name}${p.perBox > 1 ? ` x ${p.perBox}` : ''}`).join(', ')}
            line={lineFor(need.key)}
            money={money}
          >
            <Select
              aria-label={`${need.label} is cut from`}
              placeholder="Choose a sheet or roll"
              options={optionsFrom(cuttable)}
              value={setup.stock[need.key]?.materialId ?? ''}
              disabled={!canManage}
              onChange={(e) => setStock(need.key, e.target.value)}
            />
          </Layer>
        ))}
        {setup.parts.map((part) => {
          const own = part.key.startsWith('extra-');
          return (
            <Layer
              key={part.key}
              title={part.label}
              sub={part.leftOut ? 'Left out of the cost' : own ? null : `${Number(part.perBox.toFixed(4))} a box, from the drawing`}
              line={part.leftOut ? undefined : lineFor(`part:${part.key}`)}
              money={money}
            >
              {own ? (
                <div className="flex flex-wrap items-end gap-2">
                  <Input
                    aria-label="What it is"
                    placeholder="Ribbon, handle, tissue"
                    maxLength={120}
                    value={part.label}
                    disabled={!canManage}
                    containerClassName="min-w-32 flex-1"
                    onChange={(e) => setPart(part.key, { label: e.target.value })}
                  />
                  <Input
                    aria-label={`${part.label || 'Part'}: how much a box takes`}
                    inputMode="decimal"
                    defaultValue={String(part.perBox)}
                    disabled={!canManage}
                    containerClassName="w-20"
                    onChange={(e) => Number(e.target.value) >= 0 && setPart(part.key, { perBox: Number(e.target.value) })}
                  />
                  {canManage && (
                    <Button variant="ghost" size="sm" aria-label={`Remove ${part.label || 'part'}`} onClick={() => setDraft({ ...setup, parts: setup.parts.filter((p) => p.key !== part.key) })}>
                      <Trash2 className="size-4" aria-hidden />
                    </Button>
                  )}
                </div>
              ) : null}
              {!part.leftOut && (
                <Select
                  aria-label={`${part.label} is taken from`}
                  placeholder="Choose a material"
                  options={optionsFrom(data.materials)}
                  value={part.materialId ?? ''}
                  disabled={!canManage}
                  onChange={(e) => setPart(part.key, { materialId: e.target.value || null })}
                />
              )}
              {!own && canManage && (
                <label className="flex min-h-8 items-center gap-2 text-xs text-ink-muted">
                  <input type="checkbox" checked={Boolean(part.leftOut)} onChange={(e) => setPart(part.key, { leftOut: e.target.checked })} />
                  Leave it out
                </label>
              )}
            </Layer>
          );
        })}
      </ul>

      {canManage && takesLaminate(drawing) && (
        <label className="flex min-h-8 items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={Boolean(setup.laminated?.length)}
            onChange={(e) => setDraft({ ...setup, laminated: e.target.checked ? [{ key: 'liner', label: 'Printed sheet' }] : undefined })}
          />
          A printed sheet is glued on to the board
        </label>
      )}

      {canManage && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const used = new Set(setup.parts.map((p) => p.key));
              let n = 1;
              while (used.has(`extra-${n}`)) n++;
              setDraft({ ...setup, parts: [...setup.parts, { key: `extra-${n}`, label: '', perBox: 1, materialId: null }] });
            }}
          >
            <Plus className="size-4" aria-hidden />
            Add another part
          </Button>
          <Button
            size="sm"
            loading={save.isPending}
            disabled={!changed || unsavedBox || setup.parts.some((p) => !p.label.trim())}
            title={unsavedBox ? 'Save the box first' : undefined}
            onClick={() => save.mutate(setup)}
          >
            Save material cost
          </Button>
        </div>
      )}
    </div>
  );
}

function Layer({
  title,
  sub,
  line,
  money,
  children,
}: {
  title: string;
  sub: string | null;
  line: DielineMaterialLine | undefined;
  money: (n: number, decimals?: number) => string;
  children: React.ReactNode;
}) {
  return (
    <li className="grid gap-x-6 gap-y-2 py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-2">
        <div>
          <p className="text-sm font-medium text-ink">{title || 'New part'}</p>
          {sub && <p className="text-xs text-ink-muted">{sub}</p>}
        </div>
        {children}
      </div>
      {line && (
        <div className="min-w-0 text-sm md:text-end">
          {line.problem ? (
            <p className="text-warning">{line.problem}</p>
          ) : (
            <>
              <p className="flex flex-wrap items-center gap-2 font-medium tabular-nums text-ink md:justify-end">
                {money(line.costPerBox)} a box
                {line.estimated && <Badge tone="warning">Estimate</Badge>}
              </p>
              <p className="text-xs tabular-nums text-ink-muted">
                {line.uom && amount(line.purchaseUnits, line.uom)} at {money(line.unitCost, 4).replace(/0{1,2}$/, '')} = {money(line.cost)}
                {line.usedPct !== null && `, ${Math.round(line.usedPct * 100)}% used`}
              </p>
            </>
          )}
          {line.working.length > 0 && !line.problem && (
            <details className="mt-1 text-xs text-ink-muted md:text-start">
              <summary className="min-h-6 cursor-pointer md:text-end">How it is worked out</summary>
              <ul className="mt-1 space-y-1">
                {line.working.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </li>
  );
}
