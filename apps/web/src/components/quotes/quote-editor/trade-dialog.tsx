'use client';

import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  convertLineCost,
  CURRENCY_OPTIONS,
  DEFAULT_UNIT,
  PERMISSIONS,
  priceForMargin,
  quantityWithUnit,
  quickCostSnapshot,
  quoteLineSubtotal,
  type QuickCostInput,
  type QuoteLineItem,
} from '@saas/shared';
import { Alert } from '@/components/ui/primitives';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/field';
import { useDebounced } from '@/hooks/use-catalog';
import { useSuppliers } from '@/hooks/use-suppliers';
import { api, queryKeys } from '@/lib/api/endpoints';
import { useCan } from '@/lib/session-context';
import { cn, formatMoney, formatUnitPrice } from '@/lib/utils';
import { AddButton, CONTROL, Row } from './quick-cost-dialog';

interface TradeDialogProps {
  /** The line to fill in: a new one with no costing, or a traded line to change. */
  line: QuoteLineItem | null;
  currency: string;
  /** Freight is typed, and costs are shown, in this one. */
  baseCurrency: string;
  onClose: () => void;
  onSave: (line: QuoteLineItem) => void;
}

interface BreakRow {
  key: string;
  from: string;
  price: string;
}

let nextKey = 0;
const breakRow = (from = '', price = ''): BreakRow => ({ key: `b${++nextKey}`, from, price });
const text = (value: number | null | undefined) => (value ? String(value) : '');
const percent = (fraction: number) => String(Number((fraction * 100).toFixed(2)));
const positive = (value: string) => Number(value) > 0;

/**
 * Goods bought from a supplier and resold: what they are called on the quote,
 * what the supplier charges and what it takes to land them. The server costs
 * it; the price follows from the margin.
 */
export function TradeDialog({ line, ...rest }: TradeDialogProps) {
  return line ? <TradeForm key={line.id} line={line} {...rest} /> : null;
}

function TradeForm({ line, currency, baseCurrency, onClose, onSave }: TradeDialogProps & { line: QuoteLineItem }) {
  const trade = line.quickCost?.trade;
  const options = useQuery({
    queryKey: queryKeys.quickCostOptions,
    queryFn: api.catalog.quickCostOptions,
    staleTime: 60_000,
  }).data;
  const canReadSuppliers = useCan({ permission: PERMISSIONS.SUPPLIER_READ });
  const suppliers = useQuery({
    queryKey: queryKeys.suppliers({ limit: 100 }),
    queryFn: () => api.suppliers.list({ limit: 100 }),
    enabled: canReadSuppliers,
  }).data?.items;

  const [name, setName] = useState(line.description);
  const [quantityText, setQuantity] = useState(String(line.quantity ?? 1));
  const [uom, setUom] = useState(line.uom || DEFAULT_UNIT);
  const [supplierId, setSupplierId] = useState(trade?.supplierId ?? '');
  const [supplierName, setSupplierName] = useState(trade?.supplierName ?? '');
  const [supplierCurrency, setSupplierCurrency] = useState(trade?.currency || baseCurrency);
  const [unitPrice, setUnitPrice] = useState(text(trade?.unitPrice));
  const [breaks, setBreaks] = useState<BreakRow[]>(() =>
    (trade?.priceBreaks ?? []).map((row) => breakRow(String(row.fromQuantity), String(row.unitPrice))),
  );
  const [minimum, setMinimum] = useState(text(trade?.minimumOrder));
  const [freight, setFreight] = useState(text(trade?.freight));
  const [duty, setDuty] = useState(trade?.dutyPct ? percent(trade.dutyPct) : '');
  const [leadDays, setLeadDays] = useState(text(line.leadTimeDays));
  const [overhead, setOverhead] = useState<string | null>(() => (trade ? percent(line.quickCost!.overheadPct) : null));
  // A line already priced opens at the margin it was sold at.
  const [margin, setMargin] = useState<string | null>(null);

  const quantity = Number(quantityText) || 0;
  const discount = Number(line.discount) || 0;
  const overheadText = overhead ?? (options ? percent(options.tradeOverheadPct) : '');
  const soldAt = useMemo(() => {
    const subtotal = quoteLineSubtotal(line);
    return trade && line.cost && subtotal > 0 ? (subtotal - Number(line.cost.totalCost)) / subtotal : null;
  }, [line, trade]);
  const startMargin = soldAt ?? (options ? (options.tradeMarginPct ?? options.targetMarginPct) : null);
  const marginText = margin ?? (startMargin === null ? '' : percent(startMargin));
  const marginBad = marginText !== '' && !(Number(marginText) < 100);

  // Only complete rows are costed; a half-filled row waits quietly.
  const quickCost = useMemo<QuickCostInput>(
    () => ({
      materials: line.quickCost?.materials ?? [],
      hours: line.quickCost?.hours ?? [],
      boughtIn: line.quickCost?.boughtIn ?? [],
      ...(line.quickCost?.dielineId ? { dielineId: line.quickCost.dielineId } : {}),
      ...(line.quickCost?.operations ? { operations: line.quickCost.operations } : {}),
      trade: {
        supplierId: supplierId || null,
        supplierName: supplierName.trim() || null,
        currency: supplierCurrency === baseCurrency ? null : supplierCurrency,
        unitPrice: Number(unitPrice) || 0,
        priceBreaks: breaks
          .filter((row) => positive(row.from) && positive(row.price))
          .map((row) => ({ fromQuantity: Number(row.from), unitPrice: Number(row.price) })),
        minimumOrder: Number(minimum) || null,
        freight: Number(freight) || null,
        dutyPct: Number(duty) ? Math.min(1, Number(duty) / 100) : null,
      },
      overheadPct: Math.min(1, Math.max(0, Number(overheadText) / 100 || 0)),
      costedForQuantity: line.quickCost?.costedForQuantity ?? (quantity || 1),
    }),
    [line, supplierId, supplierName, supplierCurrency, baseCurrency, unitPrice, breaks, minimum, freight, duty, overheadText, quantity],
  );

  const asked = useMemo(
    () => ({ quickCost, quantity, unitPrice: 0, discount, currency }),
    [quickCost, quantity, discount, currency],
  );
  const settled = useDebounced(asked, 300);
  const ready = positive(unitPrice) && quantity > 0;
  const query = useQuery({
    queryKey: ['catalog', 'quick-cost', 'preview', settled],
    queryFn: () => api.catalog.quickCost(settled),
    enabled: ready && settled.quantity > 0 && (settled.quickCost.trade?.unitPrice ?? 0) > 0,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const preview = ready && !query.isError ? (query.data ?? null) : null;
  const isPricing = settled !== asked || query.isFetching;
  const cost = preview?.breakdown.trade;

  const worked =
    preview && !marginBad
      ? priceForMargin(preview.breakdown.unitCost * preview.currencyFactor, Number(marginText) / 100 || 0, discount)
      : null;
  // Changing the supplier or the lead time alone never nudges the price.
  const unchanged =
    margin === null && soldAt !== null && preview &&
    Math.abs(preview.breakdown.totalCost * preview.currencyFactor - Number(line.cost?.totalCost)) < 0.01;
  const price = unchanged ? Number(line.unitPrice) : worked;

  const books = (value: number) => formatMoney(value, baseCurrency);
  const chooseSupplier = (id: string) => {
    const chosen = suppliers?.find((row) => row.id === id);
    setSupplierId(id);
    setSupplierName(chosen?.companyName ?? '');
    if (chosen?.currency) setSupplierCurrency(chosen.currency);
    if (chosen?.leadTimeDays && !leadDays) setLeadDays(String(chosen.leadTimeDays));
  };

  const save = () => {
    if (!preview || price === null) return;
    const next: QuoteLineItem = {
      ...line,
      description: name.trim(),
      quantity,
      uom: uom.trim() || DEFAULT_UNIT,
      unitPrice: price,
      leadTimeDays: Math.round(Number(leadDays)) || undefined,
      quickCost,
      cost: convertLineCost(quickCostSnapshot(preview.breakdown), preview.currencyFactor),
    };
    onSave({ ...next, subtotal: quoteLineSubtotal(next) });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={trade ? `Change ${line.description || 'this item'}` : 'Buy and resell'}
      description="For goods you buy from a supplier and sell on as they are."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!name.trim() || price === null || isPricing}>
            {trade ? 'Save' : 'Add to quote'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Input
          label="Product name"
          value={name}
          required
          maxLength={300}
          placeholder="Glass jar with bamboo lid, 250 ml"
          hint="Prints on the quote, the order and the packing slip."
          onChange={(e) => setName(e.target.value)}
        />
        <div className="grid gap-4 sm:grid-cols-3">
          <Input label="Quantity" inputMode="decimal" value={quantityText} onChange={(e) => setQuantity(e.target.value)} />
          <Input label="Sold by" list="quote-line-units" value={uom} onChange={(e) => setUom(e.target.value)} />
          <Input
            label="Lead time (days)"
            inputMode="numeric"
            value={leadDays}
            hint="From order to delivery."
            onChange={(e) => setLeadDays(e.target.value)}
          />
        </div>

        <fieldset className="space-y-4 border-t border-border/40 pt-4">
          <legend className="text-xs font-semibold text-ink">What the supplier charges</legend>
          <div className="grid gap-4 sm:grid-cols-3">
            {canReadSuppliers ? (
              <label className="block text-sm font-medium text-ink">
                Supplier
                <select
                  value={supplierId}
                  onChange={(e) => chooseSupplier(e.target.value)}
                  className={cn(CONTROL, 'mt-1.5 h-10 w-full font-normal')}
                >
                  <option value="">Not chosen yet</option>
                  {supplierId && !suppliers?.some((row) => row.id === supplierId) && (
                    <option value={supplierId}>{supplierName || 'Current supplier'}</option>
                  )}
                  {(suppliers ?? []).map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.companyName}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <Input label="Supplier" value={supplierName} onChange={(e) => setSupplierName(e.target.value)} />
            )}
            <label className="block text-sm font-medium text-ink">
              Currency
              <select
                value={supplierCurrency}
                onChange={(e) => setSupplierCurrency(e.target.value)}
                className={cn(CONTROL, 'mt-1.5 h-10 w-full font-normal')}
              >
                {[...new Set([baseCurrency, supplierCurrency, ...CURRENCY_OPTIONS.map((row) => row.code)])].map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </label>
            <Input
              label="Price for one"
              required
              inputMode="decimal"
              value={unitPrice}
              placeholder="0.00"
              onChange={(e) => setUnitPrice(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            {breaks.map((row) => (
              <Row
                key={row.key}
                removeLabel="Remove price break"
                onRemove={() => setBreaks((prev) => prev.filter((other) => other.key !== row.key))}
              >
                <span className="text-xs text-ink-muted">From</span>
                <input
                  aria-label="Price break: from quantity"
                  inputMode="decimal"
                  value={row.from}
                  placeholder="1000"
                  onChange={(e) =>
                    setBreaks((prev) => prev.map((other) => (other.key === row.key ? { ...other, from: e.target.value } : other)))
                  }
                  className={cn(CONTROL, 'w-28 text-right tabular-nums')}
                />
                <span className="text-xs text-ink-muted">up, {supplierCurrency}</span>
                <input
                  aria-label="Price break: price for one"
                  inputMode="decimal"
                  value={row.price}
                  placeholder="0.00"
                  onChange={(e) =>
                    setBreaks((prev) => prev.map((other) => (other.key === row.key ? { ...other, price: e.target.value } : other)))
                  }
                  className={cn(CONTROL, 'w-28 text-right tabular-nums')}
                />
                <span className="text-xs text-ink-muted">each</span>
              </Row>
            ))}
            <AddButton onClick={() => setBreaks((prev) => [...prev, breakRow()])}>
              Add a lower price for a bigger quantity
            </AddButton>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Input label="Minimum order" inputMode="decimal" value={minimum} onChange={(e) => setMinimum(e.target.value)} />
            <Input
              label={`Freight for the order (${baseCurrency})`}
              inputMode="decimal"
              value={freight}
              placeholder="0.00"
              onChange={(e) => setFreight(e.target.value)}
            />
            <Input
              label="Customs duty (%)"
              inputMode="decimal"
              value={duty}
              placeholder="0"
              hint="Of the goods and freight."
              onChange={(e) => setDuty(e.target.value)}
            />
          </div>
        </fieldset>

        <div className="grid gap-4 border-t border-border/40 pt-4 sm:grid-cols-2">
          <Input
            label="Overhead (%)"
            inputMode="decimal"
            value={overheadText}
            hint="Your rate for traded goods is under Settings, Costing rules."
            onChange={(e) => setOverhead(e.target.value)}
          />
          <Input
            label="Margin (%)"
            inputMode="decimal"
            value={marginText}
            error={marginBad ? 'Under 100' : undefined}
            hint={
              options && options.tradeMarginPct === null && soldAt === null
                ? 'No margin is set for traded goods, so this starts at your lowest margin. Set one under Settings, Costing rules.'
                : 'What you keep of the price, after every cost.'
            }
            onChange={(e) => setMargin(e.target.value)}
          />
        </div>

        <div
          className={cn('space-y-1 rounded-xl bg-surface-muted px-4 py-3 text-sm tabular-nums', isPricing && 'opacity-60')}
          aria-live="polite"
        >
          {!ready ? (
            <p className="text-ink-muted">Type the quantity and what the supplier charges for one to see your price.</p>
          ) : query.isError ? (
            <p className="text-danger">{query.error instanceof Error ? query.error.message : 'Could not work out the cost'}</p>
          ) : !preview || !cost ? (
            <p className="text-ink-muted">Working out the cost…</p>
          ) : (
            <>
              <p className="text-ink">
                Goods {books(cost.goods)}
                {cost.freight > 0 && ` + freight ${books(cost.freight)}`}
                {cost.duty > 0 && ` + duty ${books(cost.duty)}`}
                {preview.breakdown.overheadCost > 0 && ` + overhead ${books(preview.breakdown.overheadCost)}`}
                {` = ${books(preview.breakdown.totalCost)}, or ${formatUnitPrice(preview.breakdown.unitCost, baseCurrency)} each.`}
              </p>
              {cost.rate !== 1 && (
                <p className="text-xs text-ink-muted">
                  At {supplierCurrency} {cost.supplierPrice} each and {Number(cost.rate.toPrecision(6))} {baseCurrency} to 1 {supplierCurrency}.
                </p>
              )}
              {price !== null && (
                <p className="font-semibold text-ink">
                  Your price: {formatUnitPrice(price, currency)} each
                </p>
              )}
            </>
          )}
        </div>
        {preview && cost && cost.leftOver > 0 && (
          <Alert tone="warning">
            The supplier&apos;s minimum is {quantityWithUnit(Number(minimum), uom)}. You would be left with{' '}
            {quantityWithUnit(cost.leftOver, uom)} worth {books(cost.leftOverCost)}, which this price does not cover.
          </Alert>
        )}
      </div>
    </Dialog>
  );
}
