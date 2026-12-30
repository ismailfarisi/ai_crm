'use client';

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Save,
  Send,
  Printer,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertCircle,
  Undo2,
  ClipboardList,
} from 'lucide-react';
import type {
  BillingStage,
  QuoteDto,
  QuoteLineItem,
  QuoteStatus,
  QuoteCreatedBy,
  CreateQuotePayload,
  UpdateQuotePayload,
  GuardrailViolation,
} from '@saas/shared';
import {
  applySalesTax,
  billingPresetStages,
  convertQuoteLine,
  calculateQuoteTotals,
  quoteCorrections,
  DEFAULT_UNIT,
  depositSchedule,
  evaluateGuardrails,
  blockingQuoteViolations,
  DEFAULT_COSTING_POLICY,
  unwaivableQuoteViolations,
  PERMISSIONS,
  quoteLineSubtotal,
} from '@saas/shared';
import { useCostingPolicy } from '@/hooks/use-catalog';
import { useTaxCodes } from '@/hooks/use-credits';
import { useOrganization } from '@/hooks/use-organization';
import { useLeaveGuard } from '@/hooks/use-leave-guard';
import { useMediaQuery } from '@/hooks/use-media-query';
import { useSalesTaxPreview } from '@/hooks/use-sales-tax-preview';
import { api } from '@/lib/api/endpoints';
import { useSession } from '@/lib/session-context';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/field';
import { toast } from 'sonner';
import { cn, formatUnitPrice } from '@/lib/utils';

import { QuoteStatusPipeline } from '../quote-status-pipeline';
import { QuoteCorrections, correctionKey } from './quote-corrections';
import { QuoteHistory } from './quote-history';
import { CustomerMemoryPanel } from './customer-memory-panel';
import { QuoteHeaderForm, type QuoteHeaderFormData } from './quote-header-form';
import { QuoteLinesTable, formatCurrency } from './quote-lines-table';
import { QuoteTotalsCard } from './quote-totals-card';
import { QuoteTabsSection } from './quote-tabs-section';
import { QuoteAiDrawer, type GeneratedQuoteDraft } from './quote-ai-drawer';
import { QuotePrintModal } from './quote-print-modal';
import { AddLineFlow } from './add-line-flow';
import { EditTemplateLine } from './edit-template-line';
import { MarginBadge, QuoteMarginCard } from './quote-margin-card';
import { QuoteCostChangeBanner } from './quote-cost-change-banner';
import { QuoteReviewNotes } from './quote-review-notes';
import { QuoteBillingCard } from './quote-billing-card';
import { QuoteActionMenu, type QuoteMenuAction } from './quote-action-menu';
import { lineMargin, linesWithoutCost, marginFloor as marginFloorOf, marginStatus } from './margin-status';
import { thirtyDaysFromToday } from './format';
import { useLiveRecost } from './use-live-recost';
import { QuickCostDialog, type QuickCostResult } from './quick-cost-dialog';
import { TradeDialog } from './trade-dialog';
import { AttachmentsPanel } from '@/components/platform/attachments-panel';
import { QuoteProofsPanel } from '@/components/quotes/quote-proofs-panel';
import { QuoteDielinesCard } from '@/components/dielines/quote-dielines-card';
import { ActivityTimeline } from '@/components/platform/activity-timeline';
import { useQuoteSalesOrder } from '@/hooks/use-sales-orders';
import { useQuoteDepositDefault } from '@/hooks/use-online-payments';
import { QuoteDepositStatus } from './quote-deposit-status';
import { useQuoteDeposit } from '@/hooks/use-online-payments';
import { quoteNextStep } from '@/lib/next-step';
import { NextStepCard } from '@/components/documents/next-step-card';
import { QuoteCustomerPanel, type CustomerDialog } from './quote-customer-panel';

/** A field to focus once the line it belongs to is on screen. */
interface FocusTarget {
  lineId: string;
  field: 'description' | 'quantity';
}

const LEAVE_WARNING = 'Leave without saving? Your changes to this quote will be lost.';

/** What a quote saved with no customer is stored under. */
const NO_CUSTOMER_NAME = 'General Customer';

/** Until the organisation's own floors are in, only what holds without any: a line sold at a loss is one. */
const NO_FLOORS = { ...DEFAULT_COSTING_POLICY, minMarginPct: 0, maxDiscountPct: 100 };

interface QuoteEditorPageProps {
  quoteId?: string;
  initialQuote?: QuoteDto;
  onBack?: () => void;
}

interface EditableParts {
  headerData: QuoteHeaderFormData;
  items: QuoteLineItem[];
  termsAndConditions: string | null;
  notes: string | null;
  billingSchedule: BillingStage[] | null;
}

/**
 * The parts of a quote a person edits, compared against the last save to know
 * what is unsaved. The number is left out: the server assigns it.
 */
function editableSnapshot({ headerData, ...rest }: EditableParts): string {
  return JSON.stringify({ header: { ...headerData, quoteNumber: undefined }, ...rest });
}

/** Whether anything on the quote is an amount, which a new currency would mislabel. */
const hasMoney = (items: QuoteLineItem[], schedule: BillingStage[] | null) =>
  items.some((item) => Number(item.unitPrice) > 0 || Boolean(item.cost)) ||
  Boolean(schedule?.some((stage) => stage.amount));

/**
 * A quote just saved for the first time gets its own address, so reloading
 * opens it instead of an empty new one. Replaced in place: a navigation would
 * reload the page someone is working on.
 */
const showQuoteAddress = (id: string) => {
  if (window.location.pathname === '/quotes/new') window.history.replaceState(null, '', `/quotes/${id}`);
};

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

const newProductLine = (): QuoteLineItem => ({
  id: `line_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
  type: 'product',
  description: '',
  quantity: 1,
  uom: DEFAULT_UNIT,
  unitPrice: 0,
  discount: 0,
  taxRate: 0,
  subtotal: 0,
});

export function QuoteEditorPage({
  quoteId,
  initialQuote,
  onBack,
}: QuoteEditorPageProps) {
  const router = useRouter();
  const isPhone = useMediaQuery('(max-width: 767.98px)');
  const { check } = useSession();
  const canSeeCost = check({ permission: PERMISSIONS.QUOTE_VIEW_COST });
  const canApprove = check({ permission: PERMISSIONS.QUOTE_APPROVE });
  const canCreate = check({ permission: PERMISSIONS.QUOTE_CREATE });
  const canUpdate = check({ permission: PERMISSIONS.QUOTE_UPDATE });
  const canReadOrders = check({ permission: PERMISSIONS.SALES_ORDER_READ });
  const canReadInvoices = check({ permission: PERMISSIONS.INVOICE_READ });

  // Loading & Saving States
  const [isLoading, setIsLoading] = useState(!initialQuote && Boolean(quoteId));
  const [isSaving, setIsSaving] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSignaling, setIsSignaling] = useState<'APPROVE' | 'REJECT' | null>(null);
  const [isReverting, setIsReverting] = useState(false);

  // Modals & Drawers
  const [isAiDrawerOpen, setIsAiDrawerOpen] = useState(false);
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [isAddLineOpen, setIsAddLineOpen] = useState(false);
  const [decision, setDecision] = useState<'APPROVE' | 'REJECT' | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const openDecision = (next: 'APPROVE' | 'REJECT' | null) => {
    setDecisionError(null);
    setDecision(next);
  };

  // Quote State
  const [id, setId] = useState<string | undefined>(initialQuote?.id || quoteId);
  const [status, setStatus] = useState<QuoteStatus>(initialQuote?.status || 'DRAFT');
  const [createdBy, setCreatedBy] = useState<QuoteCreatedBy>(initialQuote?.createdBy || 'HUMAN');
  const [prompt, setPrompt] = useState<string | null>(initialQuote?.prompt || null);
  // The quote's issue date on the printed document; unset until it is first saved.
  const [createdAt, setCreatedAt] = useState<string | null>(initialQuote?.createdAt ?? null);

  const [headerData, setHeaderData] = useState<QuoteHeaderFormData>({
    title: initialQuote?.title || '',
    quoteNumber: initialQuote?.quoteNumber || '',
    customerId: initialQuote?.customerId || null,
    customerName: initialQuote?.customerName || '',
    customerEmail: initialQuote?.customerEmail || null,
    // A new quote is good for thirty days, matching the default terms.
    validUntil: initialQuote?.validUntil || (quoteId ? null : thirtyDaysFromToday()),
    paymentTerms: initialQuote?.paymentTerms || 'immediate',
    leadTime: initialQuote?.leadTime || null,
    // Empty until chosen: a new quote is in the organisation's own currency.
    currency: initialQuote?.currency || '',
  });

  // The rates offered on a line come from the organisation's own sales tax
  // codes, so a code configured under Finance → Tax actually reaches a quote.
  const { data: taxCodes } = useTaxCodes();
  const { data: organization } = useOrganization();
  const baseCurrency = organization?.baseCurrency || 'AED';
  const currency = headerData.currency || baseCurrency;
  const salesTaxCodes = useMemo(
    () =>
      (taxCodes ?? [])
        .filter((code) => code.isActive && code.kind !== 'PURCHASE')
        .map((code) => ({
          id: code.id,
          code: code.code,
          name: code.name,
          rate: code.rate,
        })),
    [taxCodes],
  );

  // The lines as typed. `items` below is these at the tax a save will give them.
  const [typedItems, setItems] = useState<QuoteLineItem[]>(initialQuote?.items || [
    {
      id: 'line-1',
      type: 'product',
      description: '',
      quantity: 1,
      uom: DEFAULT_UNIT,
      unitPrice: 0,
      discount: 0,
      taxRate: 0,
      subtotal: 0,
    },
  ]);

  const [termsAndConditions, setTermsAndConditions] = useState<string | null>(
    initialQuote?.termsAndConditions ||
      '1. Prices are for the quantity quoted. Overs and unders of up to 10% are charged at the unit price.\n2. Lead time runs from artwork approval.\n3. This quote is valid for 30 days from the issue date.',
  );
  const [notes, setNotes] = useState<string | null>(initialQuote?.notes || null);
  // Written by the AI when it drafted the quote, for whoever checks it. Never printed.
  const [reviewNotes, setReviewNotes] = useState<string | null>(initialQuote?.reviewNotes ?? null);
  const [billingSchedule, setBillingSchedule] = useState<BillingStage[] | null>(
    initialQuote?.billingSchedule ?? null,
  );
  const [acceptance, setAcceptance] = useState({
    orderRetryAt: initialQuote?.orderRetryAt ?? null,
    acceptedAt: initialQuote?.acceptedAt ?? null,
    acceptedByName: initialQuote?.acceptedByName ?? null,
    supersededAt: initialQuote?.supersededAt ?? null,
    version: initialQuote?.version ?? 1,
  });
  const [sentExpiresAt, setSentExpiresAt] = useState<string | null>(initialQuote?.acceptanceExpiresAt ?? null);
  // Shared with the customer panel, which fetches the same order.
  const { data: orderResult } = useQuoteSalesOrder(id, status === 'APPROVED' || Boolean(acceptance.acceptedAt));
  const existingOrder = orderResult?.order ?? null;
  const { data: deposit = null } = useQuoteDeposit(id ?? null, Boolean(acceptance.acceptedAt));
  // A new quote starts with the deposit set in payment settings.
  const { data: depositDefault } = useQuoteDepositDefault(!id && canCreate);
  const defaultDepositPercent = depositDefault?.defaultDepositPercent ?? 0;
  const [seededDeposit, setSeededDeposit] = useState(false);
  // Or with the billing schedule the organisation set for new quotes, which
  // wins over the deposit percentage when it is not "in full".
  const { policy: billingPolicy, isLoading: billingPolicyLoading } = useCostingPolicy();
  const presetStages = billingPresetStages(billingPolicy?.defaultBillingPreset);
  if (!id && !initialQuote && !seededDeposit && !billingPolicyLoading && (presetStages || defaultDepositPercent > 0)) {
    setSeededDeposit(true);
    if (billingSchedule === null) setBillingSchedule(presetStages ?? depositSchedule({ percent: defaultDepositPercent }));
  }
  const [customerDialog, setCustomerDialog] = useState<CustomerDialog>(null);

  // A superseded version is history; edit the revision instead. Someone who
  // may only read quotes sees them read-only too, not a form that fails on save.
  const isReadOnly =
    status === 'APPROVED' || Boolean(acceptance.supersededAt) || !(id ? canUpdate : canCreate);

  // Tax comes from the rules when a quote is saved. Shown while it is written,
  // or the total would jump by the VAT on the first save.
  const salesTax = useSalesTaxPreview(headerData.customerId ?? null, typedItems, !isReadOnly && !isLoading);
  const items = useMemo(() => applySalesTax(typedItems, salesTax), [typedItems, salesTax]);

  /*
   * Unsaved changes: the editable parts as they stood at the last load or
   * save, against what is on screen now. A save re-prices lines on the
   * server, so the baseline takes the lines the server sent back, not the
   * ones that were sent.
   */
  const current: EditableParts = { headerData, items: typedItems, termsAndConditions, notes, billingSchedule };
  const snapshot = editableSnapshot(current);
  const [baseline, setBaseline] = useState<string | null>(() =>
    quoteId && !initialQuote ? null : editableSnapshot(current),
  );
  const markSaved = (saved: Partial<EditableParts> = {}) =>
    setBaseline(editableSnapshot({ ...current, ...saved }));
  const hasUnsavedChanges = baseline !== null && snapshot !== baseline;

  const [selection, setSelection] = useState<string[]>([]);
  const [feedbackVersion, setFeedbackVersion] = useState(0);
  const savedParts = useMemo(() => baseline && createdBy === 'AI'
    ? JSON.parse(baseline) as { header: QuoteHeaderFormData; items: QuoteLineItem[] }
    : null, [baseline, createdBy]);
  const eligible = id && status === 'DRAFT' && canUpdate && check({ permission: PERMISSIONS.QUOTE_READ }) &&
    savedParts && (headerData.customerId || headerData.customerEmail?.trim()) &&
    savedParts.header.customerId === headerData.customerId &&
    savedParts.header.customerEmail === headerData.customerEmail && savedParts.header.currency === headerData.currency;
  const edits = eligible && savedParts ? quoteCorrections(savedParts.items, items).filter(edit =>
    edit.field === 'quantity' || items.find(i => i.id === edit.lineId)?.quantity ===
      savedParts.items.find(i => i.id === edit.lineId)?.quantity) : [];
  const selected = edits.map(correctionKey).filter(key => selection.includes(key));
  const corrections = edits.filter(edit => selected.includes(correctionKey(edit)));
  const feedback = corrections.length ? { corrections } : {};

  // Fetch initial quote or next quote number on mount
  useEffect(() => {
    let ignore = false;

    if (quoteId && !initialQuote) {
      setIsLoading(true);
      api.quotes
        .get(quoteId)
        .then((q) => {
          if (!ignore && q) {
            setId(q.id);
            setStatus(q.status);
            setCreatedBy(q.createdBy);
            setCreatedAt(q.createdAt ?? null);
            setPrompt(q.prompt || null);
            const loaded: EditableParts = {
              headerData: {
                title: q.title || '',
                quoteNumber: q.quoteNumber || '',
                customerId: q.customerId || null,
                customerName: q.customerName || '',
                customerEmail: q.customerEmail || null,
                validUntil: q.validUntil || null,
                paymentTerms: q.paymentTerms || 'immediate',
                leadTime: q.leadTime || null,
                // Empty falls back to the organisation's own currency below.
                currency: q.currency || '',
              },
              items: q.items?.length ? q.items : [],
              termsAndConditions: q.termsAndConditions || null,
              notes: q.notes || null,
              billingSchedule: q.billingSchedule ?? null,
            };
            setHeaderData(loaded.headerData);
            setItems(loaded.items);
            setTermsAndConditions(loaded.termsAndConditions);
            setNotes(loaded.notes);
            setReviewNotes(q.reviewNotes ?? null);
            setBillingSchedule(loaded.billingSchedule);
            setBaseline(editableSnapshot(loaded));
            setAcceptance({
              orderRetryAt: q.orderRetryAt ?? null,
              acceptedAt: q.acceptedAt ?? null,
              acceptedByName: q.acceptedByName ?? null,
              supersededAt: q.supersededAt ?? null,
              version: q.version ?? 1,
            });
            setSentExpiresAt(q.acceptanceExpiresAt ?? null);
          }
        })
        .catch((err) => {
          if (!ignore) {
            toast.error(err instanceof Error ? err.message : 'Failed to load quote');
          }
        })
        .finally(() => {
          if (!ignore) setIsLoading(false);
        });
    } else if (!quoteId && !initialQuote) {
      // Create mode: fetch next quote number
      api.quotes
        .getNextNumber()
        .then((res) => {
          if (!ignore && res?.nextNumber) {
            setHeaderData((prev) => ({ ...prev, quoteNumber: res.nextNumber }));
          }
        })
        .catch(() => {
          // fallback
        });
    }

    return () => {
      ignore = true;
    };
  }, [quoteId, initialQuote]);

  // Live Totals Calculation
  const totals = useMemo(() => calculateQuoteTotals(items), [items]);

  /**
   * Live guardrail check, using the same pure function the API enforces with.
   * This is a courtesy so the rep sees the problem while they can still fix
   * it — the server re-costs from the catalog and re-checks on approval, and
   * that copy is the one that decides.
   */
  const { policy } = useCostingPolicy();
  const recost = useLiveRecost(setItems, currency);
  const { dropOffer, recosting } = recost;
  const violations = useMemo<GuardrailViolation[]>(() => {
    // A line being re-costed still carries the cost of its old quantity.
    const settled = items.map((item) => (recosting.has(item.id) ? { ...item, cost: null } : item));
    return evaluateGuardrails(settled, calculateQuoteTotals(settled), policy ?? NO_FLOORS);
  }, [items, policy, recosting]);
  // Nobody can sign off a line whose supplier price was never typed.
  const cannotApprove = unwaivableQuoteViolations(violations).length > 0;
  const uncostedLines = linesWithoutCost(items);
  const margin = marginStatus(totals, policy, uncostedLines, recost.recosting.size);
  const marginFloor = marginFloorOf(policy);

  // An edit in the table, with each changed quantity's cost brought into line.
  const handleLinesChange = (next: QuoteLineItem[]) => setItems(recost.apply(items, next));

  /*
   * After a line is added or removed, focus goes where the work continues: the
   * new line's quantity or description, or the line that took a removed one's
   * place. Without this it fell to the page body and Tab started from the top.
   */
  const focusTarget = useRef<FocusTarget | null>(null);
  useEffect(() => {
    const target = focusTarget.current;
    if (!target) return;
    const field = document.querySelector<HTMLElement>(
      `[data-line-id="${target.lineId}"] [data-line-field="${target.field}"]`,
    );
    if (field) {
      focusTarget.current = null;
      field.focus();
    }
  });

  const handleAddTypedLine = (line: QuoteLineItem) => {
    focusTarget.current = { lineId: line.id, field: 'description' };
    setItems((prev) => [...prev, line]);
  };

  // Removing a line is instant, so it can be taken back.
  const handleRemoveLine = (lineId: string) => {
    const index = items.findIndex((item) => item.id === lineId);
    if (index < 0) return;
    const removed = items[index];
    const neighbour = items[index + 1] ?? items[index - 1];
    if (neighbour) focusTarget.current = { lineId: neighbour.id, field: 'description' };
    recost.forget([lineId]);
    setItems((prev) => prev.filter((item) => item.id !== lineId));
    toast(removed.description ? `Removed "${removed.description}"` : 'Line removed', {
      action: {
        label: 'Undo',
        onClick: () =>
          setItems((prev) =>
            prev.some((item) => item.id === lineId)
              ? prev
              : [...prev.slice(0, index), removed, ...prev.slice(index)],
          ),
      },
    });
  };

  // ⌘K / Ctrl-K opens the catalog picker, the way every other palette works,
  // and ⌘S / Ctrl-S saves instead of saving the web page.
  const saveRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (isReadOnly) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === 'k') {
        event.preventDefault();
        setIsAddLineOpen(true);
      } else if (key === 's') {
        event.preventDefault();
        saveRef.current();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isReadOnly]);

  // Closing the tab, reloading or following a link with unsaved edits asks first.
  useLeaveGuard(hasUnsavedChanges, LEAVE_WARNING);

  // The typed line a catalog pick will replace, when the picker was opened from one.
  const [replacingLineId, setReplacingLineId] = useState<string | null>(null);
  // The typed line whose quick costing is open.
  const [quickCostLineId, setQuickCostLineId] = useState<string | null>(null);

  // Goods bought and resold: a new line, or the one being changed.
  const [tradeLine, setTradeLine] = useState<QuoteLineItem | null>(null);
  const openTrade = () =>
    setTradeLine({
      ...(items.find((item) => item.id === replacingLineId) ?? newProductLine()),
    });
  const openCosting = (lineId: string) => {
    const line = items.find((item) => item.id === lineId);
    if (line?.quickCost?.trade) setTradeLine(line);
    else setQuickCostLineId(lineId);
  };
  const handleSaveTrade = (line: QuoteLineItem) => {
    dropOffer(line.id);
    recost.forget([line.id]);
    if (items.some((item) => item.id === line.id)) {
      setItems((prev) => prev.map((item) => (item.id === line.id ? line : item)));
    } else {
      handleAddLines([line]);
    }
    setReplacingLineId(null);
    setTradeLine(null);
  };

  // The template line whose size and options are open.
  const [resizingLineId, setResizingLineId] = useState<string | null>(null);

  /** Takes a template line's material from a die line, or from the template again. */
  const handleLinkDieline = (lineId: string, dielineId: string | null) => {
    const line = items.find((item) => item.id === lineId);
    if (!line) return;
    const next = { ...line, dielineId };
    setItems((prev) => prev.map((item) => (item.id === lineId ? { ...item, dielineId } : item)));
    recost.recost(next);
  };
  const handleUsePrice = (lineId: string, unitPrice: number) =>
    setItems((prev) =>
      prev.map((item) => (item.id === lineId ? { ...item, unitPrice, subtotal: quoteLineSubtotal({ ...item, unitPrice }) } : item)),
    );

  const handleApplyQuickCost = useCallback((lineId: string, result: QuickCostResult) => {
    dropOffer(lineId);
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== lineId) return item;
        const next: QuoteLineItem = { ...item, quickCost: result.quickCost, cost: result.cost };
        if (result.unitPrice !== undefined) {
          next.unitPrice = result.unitPrice;
          next.subtotal = quoteLineSubtotal(next);
        }
        return next;
      }),
    );
    setQuickCostLineId(null);
  }, [dropOffer]);

  const handleAddLines = useCallback(
    (lines: QuoteLineItem[]) => {
      // A line from the picker arrives at quantity 1; the quantity is next.
      const firstProduct = lines.find((line) => line.type === 'product');
      if (firstProduct) focusTarget.current = { lineId: firstProduct.id, field: 'quantity' };
      setItems((prev) => {
        const target = replacingLineId ? prev.find((item) => item.id === replacingLineId) : undefined;
        if (target && lines.length > 0) {
          // Keep the quantity that was typed; the cost scales with it.
          const quantity = Number(target.quantity) || Number(lines[0].quantity) || 1;
          const [first, ...rest] = lines;
          const unitCost = first.cost ? Number(first.cost.unitCost) : undefined;
          const replacement: QuoteLineItem = {
            ...first,
            quantity,
            subtotal: Number(((Number(first.unitPrice) || 0) * quantity * (1 - (Number(first.discount) || 0) / 100)).toFixed(2)),
            ...(first.cost && unitCost !== undefined
              ? { cost: { ...first.cost, totalCost: Number((unitCost * quantity).toFixed(2)) } }
              : {}),
          };
          return prev.flatMap((item) => (item.id === target.id ? [replacement, ...rest] : [item]));
        }
        // Drop the empty starter row the editor seeds a new quote with.
        const meaningful = prev.filter(
          (item) => item.type !== 'product' || item.description.trim() || (item.unitPrice ?? 0) > 0,
        );
        return [...meaningful, ...lines];
      });
      setReplacingLineId(null);
    },
    [replacingLineId],
  );

  // Handle header data updates
  const handleHeaderChange = (patch: Partial<QuoteHeaderFormData>) => {
    const { currency: next, ...rest } = patch;
    if (next && next !== currency && hasMoney(typedItems, billingSchedule)) {
      setHeaderData((prev) => ({ ...prev, ...rest }));
      void changeCurrency(currency, next);
      return;
    }
    // Overtakes a conversion still on its way, e.g. back to the first currency.
    if (next) currencyRequest.current += 1;
    setHeaderData((prev) => ({ ...prev, ...patch }));
  };

  /**
   * Restates the prices when the currency changes, whether chosen or brought
   * in by picking a customer. Only the label used to change, so AED 9.35
   * became USD 9.35. The label and the figures change together.
   */
  const currencyRequest = useRef(0);
  const changeCurrency = async (from: string, to: string) => {
    const request = ++currencyRequest.current;
    const factor = await api.quotes
      .currencyFactor(from, to)
      .then((answer) => answer.factor)
      .catch(() => null);
    if (request !== currencyRequest.current) return;
    // A cost still being worked out was asked for in the old currency.
    const pending = recost.recosting;
    recost.forget([...pending]);
    setItems((prev) =>
      prev.map((item) => {
        const known = pending.has(item.id) ? { ...item, cost: null } : item;
        if (factor !== null) return convertQuoteLine(known, factor);
        return known.cost ? { ...known, cost: null } : known;
      }),
    );
    setHeaderData((prev) => ({ ...prev, currency: to }));
    if (factor === null) {
      toast.warning(
        `Prices were not converted: there is no ${from} to ${to} rate. Check every price, or add the rate under Finance → Currencies.`,
      );
      return;
    }
    setBillingSchedule(
      (prev) =>
        prev?.map((stage) =>
          stage.amount ? { ...stage, amount: Math.round(stage.amount * factor * 100) / 100 } : stage,
        ) ?? prev,
    );
    toast.success(`Prices converted from ${from} to ${to} at ${Number(factor.toPrecision(6))}.`);
  };

  /**
   * Lines read from an enquiry are added to what is already on the quote —
   * never in place of it, which used to throw away costed catalog lines — and
   * fill in the title and payment terms only where nothing was set.
   */
  const handleApplyAiDraft = useCallback(
    (draft: GeneratedQuoteDraft) => {
      setHeaderData((prev) => ({
        ...prev,
        title: prev.title.trim() ? prev.title : draft.title || prev.title,
        paymentTerms: id ? prev.paymentTerms : draft.paymentTerms || prev.paymentTerms,
      }));
      handleAddLines(draft.items);
      if (draft.prompt && !prompt) setPrompt(draft.prompt);
    },
    [handleAddLines, id, prompt],
  );

  const basePayload = () => ({
    title: headerData.title.trim(),
    quoteNumber: headerData.quoteNumber,
    customerId: headerData.customerId,
    customerName: headerData.customerName || NO_CUSTOMER_NAME,
    customerEmail: headerData.customerEmail,
    validUntil: headerData.validUntil,
    paymentTerms: headerData.paymentTerms,
    leadTime: headerData.leadTime?.trim() || null,
    currency,
    items,
    subtotalAmount: totals.subtotalAmount,
    discountAmount: totals.discountAmount,
    taxAmount: totals.taxAmount,
    totalAmount: totals.totalAmount,
    termsAndConditions,
    billingSchedule,
    notes,
    prompt,
  });

  // Save Draft
  const handleSaveDraft = async (): Promise<string | null> => {
    if (!headerData.title.trim()) {
      toast.error('Give the quote a title before saving it.');
      return null;
    }

    setIsSaving(true);
    try {
      if (id) {
        const payload: UpdateQuotePayload = { ...basePayload(), createdBy, ...feedback };
        const updated = await api.quotes.update(id, payload);
        setSelection([]);
        setFeedbackVersion(n => n + 1);
        setId(updated.id);
        // The server re-prices and re-taxes lines from the customer's address;
        // show what was stored, not what was typed.
        if (updated.items) setItems(updated.items);
        setStatus(updated.status);
        markSaved({ items: updated.items ?? items });
        toast.success('Quote saved');
        return updated.id;
      } else {
        const payload: CreateQuotePayload = { ...basePayload(), createdBy };
        const created = await api.quotes.create(payload);
        setId(created.id);
        setCreatedAt(created.createdAt ?? null);
        setStatus(created.status);
        if (created.items) setItems(created.items);
        markSaved({ items: created.items ?? items });
        showQuoteAddress(created.id);
        toast.success('Quote created');
        return created.id;
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save quotation');
      return null;
    } finally {
      setIsSaving(false);
    }
  };
  useEffect(() => {
    saveRef.current = () => {
      if (!isSaving) void handleSaveDraft();
    };
  });

  /** What a quote needs before anyone is asked to sign it off. */
  const readyToSubmit = (doing: 'submitting' | 'approving') => {
    if (!headerData.title.trim()) {
      toast.error(`Give the quote a title before ${doing} it.`);
      return false;
    }
    const customerName = headerData.customerName?.trim();
    if (!headerData.customerId && (!customerName || customerName === NO_CUSTOMER_NAME)) {
      toast.error(`Choose a customer, or type a name, before ${doing} the quote.`);
      return false;
    }
    if (!(totals.subtotalAmount > 0)) {
      toast.error(`Price at least one line before ${doing} the quote.`);
      return false;
    }
    return true;
  };

  /** Saves what is on screen and puts the quote up for approval. Returns it as the server stored it. */
  const saveAndSubmit = async () => {
    let saved: QuoteDto;
    let quoteId = id;
    if (!id) {
      const payload: CreateQuotePayload = { ...basePayload(), createdBy };
      const created = await api.quotes.create(payload);
      setId(created.id);
      setCreatedAt(created.createdAt ?? null);
      setStatus(created.status);
      showQuoteAddress(created.id);
      quoteId = created.id;
      // Creating always makes a draft; submitting is a change of status.
      saved = { ...created, ...(await api.quotes.update(created.id, { status: 'AWAITING_APPROVAL' })) };
    } else {
      saved = await api.quotes.update(id, { ...basePayload(), ...feedback, status: 'AWAITING_APPROVAL' });
      setSelection([]);
      setFeedbackVersion((n) => n + 1);
    }
    setStatus('AWAITING_APPROVAL');
    // The server re-prices and re-taxes the lines; show what was stored.
    if (saved.items) setItems(saved.items);
    markSaved({ items: saved.items ?? items });
    return { ...saved, id: quoteId ?? saved.id };
  };

  // Submit for Approval
  const handleSubmitForApproval = async () => {
    if (!readyToSubmit('submitting')) return;

    setIsSubmitting(true);
    try {
      await saveAndSubmit();
      toast.success('Submitted for approval');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to submit quotation');
    } finally {
      setIsSubmitting(false);
    }
  };

  /**
   * Approve from the dialog, and email the quote straight after if asked.
   *
   * Someone who can approve does not have to submit a quote to themselves
   * first: a draft is saved and submitted here on the way. Nothing about the
   * decision is skipped. The server re-costs the quote and applies the
   * margin rules on the approval itself, whichever way it was reached.
   */
  const handleApprove = async (thenSend: boolean) => {
    setIsSignaling('APPROVE');
    setDecisionError(null);
    try {
      let quoteId = id;
      if (!quoteId || status !== 'AWAITING_APPROVAL' || (hasUnsavedChanges && canUpdate)) {
        const saved = await saveAndSubmit();
        quoteId = saved.id;
        // The approval is for the figures that were read. If saving changed
        // them (a new price, another tax), they are read again first.
        const stored = calculateQuoteTotals(saved.items ?? items);
        const moved =
          Math.abs(stored.totalAmount - totals.totalAmount) >= 0.01 ||
          (canSeeCost && Math.abs(stored.marginPct - totals.marginPct) >= 0.0005);
        if (moved) {
          setDecisionError(
            'The figures changed when the quote was saved, so it is not approved yet. Check them above, then approve again.',
          );
          return;
        }
      }
      const updated = await api.quotes.signal(quoteId, { action: 'APPROVE' });
      setStatus(updated.status);
      setDecision(null);
      if (!thenSend) {
        toast.success('Quote approved');
        return;
      }
      try {
        const sent = await api.quoteAcceptance.send(quoteId);
        setSentExpiresAt(sent.expiresAt);
        toast.success(`Quote approved and sent to ${sent.sentTo}`);
      } catch (err) {
        toast.error(
          `The quote is approved but was not sent. ${err instanceof Error ? err.message : ''} Use Send to customer to try again.`.replace(/\s+/g, ' '),
        );
      }
    } catch (err) {
      setDecisionError(err instanceof Error ? err.message : 'Could not approve the quote');
    } finally {
      setIsSignaling(null);
    }
  };

  // Rejection, confirmed in a dialog first
  const handleReject = async () => {
    if (!id) return;
    setIsSignaling('REJECT');
    setDecisionError(null);
    try {
      const reason = rejectReason.trim();
      const updated = await api.quotes.signal(
        id,
        reason ? { action: 'REJECT', payload: { reason } } : { action: 'REJECT' },
      );
      setStatus(updated.status);
      setDecision(null);
      setRejectReason('');
      toast.success('Quote sent back for changes');
    } catch (err) {
      // Said inside the dialog: a toast would sit behind it, unseen.
      setDecisionError(err instanceof Error ? err.message : 'Could not reject the quote');
    } finally {
      setIsSignaling(null);
    }
  };

  // Revert / Withdraw to Draft
  const handleRevertToDraft = async () => {
    if (!id) return;
    setIsReverting(true);
    try {
      const payload: UpdateQuotePayload = { ...basePayload(), createdBy, status: 'DRAFT' };
      const updated = await api.quotes.update(id, payload);
      setId(updated.id);
      if (updated.items) setItems(updated.items);
      setStatus(updated.status);
      markSaved({ items: updated.items ?? items });
      toast.success('Quote returned to draft');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to return quotation to draft');
    } finally {
      setIsReverting(false);
    }
  };

  const goBack = () => {
    if (hasUnsavedChanges && !window.confirm(LEAVE_WARNING)) {
      return;
    }
    if (onBack) onBack();
    else router.push('/quotes');
  };

  if (isLoading) {
    return (
      <div className="flex h-96 flex-col items-center justify-center gap-3">
        <Loader2 className="size-8 animate-spin text-ink-subtle" aria-hidden />
        <p className="text-sm font-medium text-ink-muted">Loading the quote…</p>
      </div>
    );
  }

  const busy = isSaving || isSubmitting || Boolean(isSignaling) || isReverting;
  // An approved quote waiting on its customer: Send is its next step.
  const awaitingCustomer =
    status === 'APPROVED' && !acceptance.acceptedAt && !acceptance.supersededAt && !existingOrder && canUpdate;
  const awaiting = status === 'AWAITING_APPROVAL';
  // Someone who can sign this quote off approves it from here, rather than
  // submitting it to themselves. A quote below the floor still goes the long
  // way round for anyone who may not sign that off.
  const canSignOffDraft =
    !awaiting &&
    !isReadOnly &&
    canApprove &&
    canUpdate &&
    !cannotApprove &&
    (blockingQuoteViolations(violations).length === 0 ||
      check({ permission: PERMISSIONS.QUOTE_APPROVE_BELOW_MARGIN }));
  const canDecide = canApprove && (awaiting || canSignOffDraft);
  const canSendAfterApproval = canUpdate && Boolean(headerData.customerEmail?.trim());
  const submitLabel = status === 'REJECTED' ? 'Resubmit for approval' : 'Submit for approval';
  const lineCount = items.filter((i) => i.type === 'product').length;
  const sectionCount = items.filter((i) => i.type === 'section').length;
  const shortcut = isMac() ? '⌘K' : 'Ctrl K';

  // The one primary action for where the quote is in its life. Approved
  // quotes hand the primary to "Send to customer" in the panel below, and on
  // a phone to the bottom bar.
  const sendButton = awaitingCustomer && (
    <Button
      type="button"
      variant="primary"
      size="lg"
      disabled={busy}
      onClick={() => setCustomerDialog('send')}
    >
      <Send className="size-4" aria-hidden />
      <span>{sentExpiresAt ? 'Send again' : 'Send to customer'}</span>
    </Button>
  );
  const primary = isReadOnly ? null : awaiting || canSignOffDraft ? (
    canDecide ? (
      <Button
        type="button"
        variant="primary"
        size={isPhone ? 'lg' : 'md'}
        loading={isSignaling === 'APPROVE'}
        disabled={busy}
        onClick={() => {
          if (awaiting || readyToSubmit('approving')) openDecision('APPROVE');
        }}
      >
        <CheckCircle2 className="size-4" aria-hidden />
        <span>Approve quote</span>
      </Button>
    ) : null
  ) : (
    <Button
      type="button"
      variant="primary"
      size={isPhone ? 'lg' : 'md'}
      loading={isSubmitting}
      disabled={busy}
      onClick={handleSubmitForApproval}
    >
      <Send className="size-4" aria-hidden />
      <span>{submitLabel}</span>
    </Button>
  );

  const saveLabel = status === 'DRAFT' ? 'Save draft' : 'Save changes';
  const saveButton = !isReadOnly && (
    <Button
      type="button"
      variant="outline"
      size={isPhone ? 'lg' : 'md'}
      loading={isSaving}
      disabled={busy}
      onClick={handleSaveDraft}
      title={`Save (${isMac() ? '⌘S' : 'Ctrl S'})`}
    >
      <Save className="size-4 text-ink-subtle" aria-hidden />
      <span>{saveLabel}</span>
    </Button>
  );

  const rejectButton = awaiting && canApprove && !isReadOnly && (
    <Button
      type="button"
      variant="outline"
      size={isPhone ? 'lg' : 'md'}
      loading={isSignaling === 'REJECT'}
      disabled={busy}
      onClick={() => openDecision('REJECT')}
      className="text-danger"
    >
      <XCircle className="size-4" aria-hidden />
      <span>Reject</span>
    </Button>
  );

  const menuActions: QuoteMenuAction[] = [
    ...(!isReadOnly
      ? [{ key: 'draft', label: 'Draft lines from an enquiry', icon: ClipboardList, onSelect: () => setIsAiDrawerOpen(true) }]
      : []),
    // For a second pair of eyes, when the person writing it could approve it.
    ...(canSignOffDraft
      ? [{ key: 'submit', label: submitLabel, icon: Send, onSelect: () => void handleSubmitForApproval(), disabled: busy }]
      : []),
    { key: 'print', label: 'Preview / Print', icon: Printer, onSelect: () => setIsPrintModalOpen(true) },
    // An approver on a phone has Approve in the bar; Save goes in the menu.
    ...(!isReadOnly && isPhone && awaiting && canApprove
      ? [{ key: 'save', label: saveLabel, icon: Save, onSelect: () => void handleSaveDraft(), disabled: busy }]
      : []),
    ...(awaiting && !isReadOnly
      ? [{ key: 'revert', label: 'Revert to draft', icon: Undo2, onSelect: handleRevertToDraft, disabled: busy }]
      : []),
    ...(awaiting && canApprove && !isReadOnly && isPhone
      ? [{ key: 'reject', label: 'Reject', icon: XCircle, onSelect: () => openDecision('REJECT'), disabled: busy, tone: 'danger' as const }]
      : []),
  ];

  const summary = (
    <div className="flex items-center gap-3">
      <div className="text-end leading-tight">
        <p className="text-xs text-ink-muted">Total</p>
        <p className="text-sm font-semibold tabular-nums text-ink">
          {formatCurrency(totals.totalAmount, currency)}
        </p>
      </div>
      {canSeeCost && <MarginBadge totals={totals} status={margin} />}
    </div>
  );

  return (
    <div className="space-y-6 pb-36 md:pb-16">
      {/*
        Under the app header: what the quote is, what it is worth and what to do
        next, with where it stands on the line below. Two fixed rows, so the
        buttons never wrap into a ragged second row when the sidebar is open.
        On a phone it scrolls away; the bottom bar carries the total and the
        next step, and the screen keeps its height for the lines.
      */}
      <div className="z-20 -mx-4 -mt-6 space-y-2.5 border-b border-border bg-surface/95 px-4 py-3 backdrop-blur md:sticky md:top-14 lg:-mx-8 lg:-mt-8 lg:px-8 print:hidden">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <button
              type="button"
              onClick={goBack}
              className="grid size-10 shrink-0 place-items-center rounded-full border border-border bg-surface text-ink-muted hover:bg-surface-muted hover:text-ink transition-colors cursor-pointer"
              aria-label="Back to Quotes"
            >
              <ArrowLeft className="size-4" aria-hidden />
            </button>

            <div className="min-w-0 flex-1">
              <h1 className="truncate text-xl font-bold tracking-tight text-ink">
                {headerData.title || 'New quote'}
              </h1>
              <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-ink-muted">
                <span className="tabular-nums">{headerData.quoteNumber || 'Not saved yet'}</span>
                {headerData.customerName && <span>· {headerData.customerName}</span>}
                {hasUnsavedChanges && !isReadOnly && (
                  <span className="inline-flex items-center gap-1 font-medium text-warning" role="status">
                    <span className="size-1.5 rounded-full bg-warning" aria-hidden />
                    Unsaved changes
                  </span>
                )}
              </p>
            </div>
          </div>

          {!isPhone && (
            <div className="flex shrink-0 items-center gap-2">
              <span className="hidden lg:contents">
                {summary}
                <span className="mx-1 h-8 w-px bg-border" aria-hidden />
              </span>
              {saveButton}
              {rejectButton}
              {primary}
              <QuoteActionMenu actions={menuActions} />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <QuoteStatusPipeline
            status={status}
            sent={Boolean(sentExpiresAt)}
            accepted={Boolean(acceptance.acceptedAt)}
          />
          {/* Below a laptop the total and margin move down here, beside the progress. */}
          {!isPhone && <span className="lg:hidden">{summary}</span>}
        </div>
      </div>

      {/* Anything that will block approval, stated before the button is pressed.
          With the policy not enforced the same problems show as a warning. */}
      {violations.length > 0 && !isReadOnly && (() => {
        const blocks = blockingQuoteViolations(violations).length > 0;
        return (
          <div
            className={cn(
              'flex items-start gap-3 rounded-2xl border px-4 py-3 shadow-2xs',
              blocks ? 'border-danger/25 bg-danger-soft' : 'border-warning/25 bg-warning-soft',
            )}
            role={blocks ? 'alert' : 'status'}
          >
            <AlertCircle className={cn('mt-0.5 size-5 shrink-0', blocks ? 'text-danger' : 'text-warning')} aria-hidden />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink">
                {blocks
                  ? `This quote breaks ${violations.length === 1 ? 'a commercial rule' : `${violations.length} commercial rules`}`
                  : `This quote is outside ${violations.length === 1 ? 'a commercial rule' : `${violations.length} commercial rules`}`}
              </p>
              <ul className="mt-1 space-y-0.5">
                {violations.map((violation) => (
                  <li
                    key={`${violation.code}-${violation.lineId ?? 'quote'}`}
                    className="text-xs text-ink-muted"
                  >
                    {violation.message}
                  </li>
                ))}
              </ul>
              <p className="mt-1.5 text-xs text-ink-muted">
                {cannotApprove
                  ? 'It can still be saved, but nobody can approve it until the supplier price is in.'
                  : blocks
                    ? 'It can still be saved and submitted, but only someone who can sign off below the floor can approve it.'
                    : 'Your rules are not enforced, so this is a warning: check it before you approve or send.'}
              </p>
            </div>
          </div>
        );
      })()}

      {id && (() => {
        const step = quoteNextStep({
          status,
          sent: Boolean(sentExpiresAt),
          sentExpiresAt,
          acceptedAt: acceptance.acceptedAt,
          supersededAt: acceptance.supersededAt,
          order: existingOrder,
          deposit,
          canApprove: canDecide,
        });
        const action = step.action;
        // Until the customer accepts, the progress bar above already shows these
        // same steps. After that the card adds the deposit and the order.
        const shownStep = acceptance.acceptedAt || existingOrder ? step : { ...step, trail: [] };
        return (
          <NextStepCard
            step={shownStep}
            allowed={action?.kind === 'toolbar' ? canUpdate : undefined}
            action={
              action?.kind === 'openOrder' && canReadOrders ? (
                <Link
                  href={`/orders/${action.orderId}`}
                  className="inline-flex h-9 items-center gap-2 rounded-full bg-brand px-4 text-sm font-semibold text-on-brand shadow-xs hover:bg-brand-hover"
                >
                  Open {action.orderNumber}
                </Link>
              ) : action?.kind === 'openInvoice' && canReadInvoices ? (
                <Link
                  href={`/invoices/${action.invoiceId}`}
                  className="inline-flex h-9 items-center gap-2 rounded-full bg-brand px-4 text-sm font-semibold text-on-brand shadow-xs hover:bg-brand-hover"
                >
                  Open {action.invoiceNumber}
                </Link>
              ) : null
            }
          />
        );
      })()}

      {/* Approved, accepted or ordered: the customer panel says which, once. */}
      {id && (
        <QuoteCustomerPanel
          quoteId={id}
          status={status}
          orderRetryAt={acceptance.orderRetryAt}
          acceptedAt={acceptance.acceptedAt}
          acceptedByName={acceptance.acceptedByName}
          supersededAt={acceptance.supersededAt}
          version={acceptance.version}
          hasUnsavedChanges={hasUnsavedChanges}
          onAccepted={(acceptedAt, acceptedByName, orderRetryAt) =>
            setAcceptance((prev) => ({ ...prev, acceptedAt, acceptedByName, orderRetryAt }))
          }
          dialog={customerDialog}
          onDialogChange={setCustomerDialog}
          hideSendButton={isPhone}
          sentExpiresAt={sentExpiresAt}
          onSent={setSentExpiresAt}
          summary={{
            quoteNumber: headerData.quoteNumber ?? '',
            customerName: headerData.customerName ?? '',
            customerEmail: headerData.customerEmail ?? null,
            validUntil: headerData.validUntil ?? null,
            currency: currency,
            totals,
            margin,
            lineCount,
          }}
        />
      )}

      {/* Section 1: Customer Header & Meta Form */}
      <QuoteHeaderForm
        data={{ ...headerData, currency }}
        onChange={handleHeaderChange}
        readOnly={isReadOnly}
        longestLeadDays={Math.max(0, ...items.map((item) => Number(item.leadTimeDays) || 0))}
        canCreateCustomer={check({ permission: PERMISSIONS.CUSTOMER_CREATE })}
      />

      {!isReadOnly && headerData.customerId && check({ permission: PERMISSIONS.CUSTOMER_READ }) && (
        <CustomerMemoryPanel
          key={headerData.customerId}
          customerId={headerData.customerId}
          currency={currency}
          total={totals.totalAmount}
          canEdit={check({ permission: PERMISSIONS.CUSTOMER_UPDATE })}
        />
      )}

      {!isReadOnly && check({ permission: PERMISSIONS.QUOTE_READ }) && (
        <QuoteHistory key={id ?? "new"} excludeQuoteId={id} canUseAi={check({ permission: PERMISSIONS.AI_USE })} />
      )}

      {/* Section 2: The lines, costed from the catalog or typed */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-ink">Lines</h2>
          <span className="text-xs text-ink-muted tabular-nums">
            {lineCount} {lineCount === 1 ? 'line' : 'lines'}
            {sectionCount > 0 && ` · ${sectionCount} ${sectionCount === 1 ? 'section' : 'sections'}`}
          </span>
        </div>

        {!isReadOnly && eligible && id && savedParts && (
          <QuoteCorrections
            key={id + ':' + feedbackVersion}
            id={id}
            currency={currency}
            original={savedParts.items}
            items={items}
            edits={edits}
            selected={selected}
            select={setSelection}
            onChange={handleLinesChange}
          />
        )}

        <QuoteLinesTable
          items={items}
          onChange={handleLinesChange}
          onRemoveLine={handleRemoveLine}
          onAddTypedLine={handleAddTypedLine}
          canSeeCost={canSeeCost}
          marginFloor={marginFloor}
          recostingIds={recost.recosting}
          priceOffers={recost.priceOffers}
          onKeepPrice={recost.dropOffer}
          currency={currency}
          readOnly={isReadOnly}
          taxCodes={salesTaxCodes}
          salesTax={salesTax}
          onAddFromCatalog={() => {
            setReplacingLineId(null);
            setIsAddLineOpen(true);
          }}
          onFindInCatalog={(lineId) => {
            setReplacingLineId(lineId);
            setIsAddLineOpen(true);
          }}
          onQuickCost={canSeeCost ? openCosting : undefined}
          onTrade={
            canSeeCost
              ? () => {
                  setReplacingLineId(null);
                  setTradeLine(newProductLine());
                }
              : undefined
          }
          onChangeSize={setResizingLineId}
          catalogShortcut={shortcut}
        />
      </div>

      {id && canSeeCost && !acceptance.acceptedAt && !acceptance.supersededAt && (
        <QuoteCostChangeBanner
          quoteId={id}
          hasUnsavedChanges={hasUnsavedChanges}
          onRecosted={(q) => {
            const recosted = q.items ?? [];
            setItems(recosted);
            markSaved({ items: recosted });
          }}
        />
      )}

      {canSeeCost && reviewNotes && <QuoteReviewNotes notes={reviewNotes} />}

      {/* Section 3: Totals, with margin and policy checks alongside */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <QuoteTotalsCard totals={totals} currency={currency} />
        <QuoteMarginCard
          totals={totals}
          violations={violations}
          status={margin}
          currency={currency}
        />
      </div>

      <QuoteBillingCard
        defaultDepositPercent={defaultDepositPercent}
        schedule={billingSchedule}
        onChange={setBillingSchedule}
        totals={totals}
        currency={currency}
        readOnly={isReadOnly}
      />

      {id && acceptance.acceptedAt && <QuoteDepositStatus quoteId={id} currency={currency} />}

      {items.some((item) => item.taxReverseCharge) && (
        <p className="rounded-2xl border border-border bg-surface-muted px-4 py-3 text-sm text-ink-muted">
          <strong className="text-ink">Reverse charge.</strong> This customer&apos;s address and tax number put
          these lines at 0%; the invoice will say the customer accounts for the tax.
        </p>
      )}

      {id && (
        <QuoteProofsPanel
          quoteId={id}
          canEdit={canUpdate && !acceptance.supersededAt}
          accepted={Boolean(acceptance.acceptedAt)}
          customerName={headerData.customerName || null}
        />
      )}

      {id && (
        <QuoteDielinesCard
          quoteId={id}
          lines={items}
          unsaved={hasUnsavedChanges}
          currency={currency}
          costing={
            canSeeCost && !isReadOnly
              ? { link: handleLinkDieline, usePrice: handleUsePrice, recosting: recost.recosting, templatePrices: recost.templatePrices }
              : undefined
          }
        />
      )}

      {/* Files and history, once the quote exists to hang them off */}
      {id && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 [&>*]:min-w-0">
          <AttachmentsPanel ownerType="QUOTE" ownerId={id} canEdit={!isReadOnly} />
          <ActivityTimeline subjectType="QUOTE" subjectId={id} />
        </div>
      )}

      {/* Section 4: Terms & Internal Notes Tabs */}
      <QuoteTabsSection
        termsAndConditions={termsAndConditions}
        notes={notes}
        onChangeTerms={setTermsAndConditions}
        onChangeNotes={setNotes}
        readOnly={isReadOnly}
      />

      {/* On a phone the total, the margin and the next step sit under the thumb */}
      {isPhone && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-4px_20px_rgba(0,0,0,0.05)] print:hidden">
          <div className="mb-2.5 flex items-center justify-between gap-3">
            <p className="text-base font-semibold tabular-nums text-ink">
              <span className="me-1.5 text-xs font-medium text-ink-muted">Total</span>
              {formatCurrency(totals.totalAmount, currency)}
            </p>
            {canSeeCost && <MarginBadge totals={totals} status={margin} />}
          </div>
          <div className="flex items-center gap-2">
            {/* A draft keeps Save beside Submit; an approver's Save is in the menu. */}
            {primary && !isReadOnly && !(awaiting && canApprove) && (
              <Button
                type="button"
                variant="outline"
                size="lg"
                loading={isSaving}
                disabled={busy}
                onClick={handleSaveDraft}
                className="px-4"
              >
                <Save className="size-4 text-ink-subtle" aria-hidden />
                <span>Save</span>
              </Button>
            )}
            <div className="min-w-0 flex-1 [&>button]:w-full">
              {primary ?? sendButton ?? (!isReadOnly ? saveButton : null)}
            </div>
            <QuoteActionMenu actions={menuActions} placement="up" />
          </div>
        </div>
      )}

      {/* Approve and reject are decisions; each gets a look at what is being decided */}
      {canDecide && (
        <>
          <Dialog
            open={decision === 'APPROVE'}
            // Once confirmed it runs to the end; closing would look like a cancel.
            onClose={() => {
              if (!isSignaling) setDecision(null);
            }}
            title={`Approve ${headerData.quoteNumber || 'this quote'}?`}
            description={
              canSendAfterApproval
                ? `Approving signs off the price. "Approve and send" also emails the quote to ${headerData.customerEmail?.trim()} straight away.`
                : 'Approving signs off the price so the quote can go to the customer. The sales order is raised when they accept.'
            }
            size="sm"
            footer={
              <>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setDecision(null)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant={canSendAfterApproval ? 'outline' : 'primary'}
                  loading={isSignaling === 'APPROVE'}
                  disabled={cannotApprove || busy}
                  onClick={() => handleApprove(false)}
                >
                  <CheckCircle2 className="size-4" aria-hidden />
                  {canSendAfterApproval ? 'Approve only' : 'Approve'}
                </Button>
                {canSendAfterApproval && (
                  <Button
                    type="button"
                    variant="primary"
                    loading={isSignaling === 'APPROVE'}
                    disabled={cannotApprove || busy}
                    onClick={() => handleApprove(true)}
                  >
                    <Send className="size-4" aria-hidden />
                    Approve and send
                  </Button>
                )}
              </>
            }
          >
            <dl className="space-y-2.5 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-ink-muted">Customer</dt>
                <dd className="text-end font-medium text-ink">{headerData.customerName || '—'}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-muted">Total</dt>
                <dd className="font-semibold tabular-nums text-ink">
                  {formatCurrency(totals.totalAmount, currency)}
                </dd>
              </div>
              {canSeeCost && (
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-ink-muted">Margin</dt>
                  <dd>
                    <MarginBadge totals={totals} status={margin} />
                  </dd>
                </div>
              )}
            </dl>
            <ul className="mt-4 divide-y divide-border/60 rounded-xl border border-border/60 text-sm">
              {items
                .filter((item) => item.type === 'product')
                .map((item, index) => {
                  // Which line pulls the margin down, not only the total.
                  const line = canSeeCost ? lineMargin(item, marginFloor) : null;
                  return (
                    <li key={item.id} className="flex items-start justify-between gap-3 px-3 py-2">
                      <span className="min-w-0">
                        <span className="block truncate text-ink">{item.description || `Line ${index + 1}`}</span>
                        <span className="text-xs tabular-nums text-ink-muted">
                          {Number(item.quantity || 0).toLocaleString('en-GB')} {item.uom} ×{' '}
                          {formatUnitPrice(Number(item.unitPrice) || 0, currency)}
                          {Number(item.discount) > 0 && ` · ${item.discount}% off`}
                        </span>
                      </span>
                      <span className="shrink-0 text-end">
                        <span className="block tabular-nums font-medium text-ink">
                          {formatCurrency(Number(item.subtotal) || 0, currency)}
                        </span>
                        {canSeeCost && (
                          <span
                            className={cn(
                              'block text-xs tabular-nums',
                              !line ? 'text-warning' : line.tone === 'danger' ? 'text-danger' : 'text-ink-muted',
                            )}
                          >
                            {!line
                              ? 'No cost'
                              : line.marginPct === null
                                ? 'Not priced'
                                : `${(line.marginPct * 100).toFixed(1).replace('-', '−')}% ${line.marginPct < 0 ? 'loss' : 'margin'}`}
                          </span>
                        )}
                      </span>
                    </li>
                  );
                })}
            </ul>
            {violations.length > 0 && (
              <div className="mt-4 rounded-xl border border-danger/25 bg-danger-soft px-3 py-2 text-xs text-ink">
                <p className="font-semibold">
                  You are approving a quote that breaks {violations.length === 1 ? 'a rule' : `${violations.length} rules`}:
                </p>
                <ul className="mt-1 list-disc space-y-0.5 ps-4">
                  {violations.map((violation) => (
                    <li key={`${violation.code}-${violation.lineId ?? 'quote'}`}>{violation.message}</li>
                  ))}
                </ul>
              </div>
            )}
            {decisionError && decision === 'APPROVE' && (
              <p role="alert" className="mt-4 rounded-xl border border-danger/25 bg-danger-soft px-3 py-2 text-sm text-ink">
                {decisionError}
              </p>
            )}
          </Dialog>

          <Dialog
            open={decision === 'REJECT'}
            onClose={() => setDecision(null)}
            title={`Send ${headerData.quoteNumber || 'this quote'} back for changes?`}
            description="It returns to the person who wrote it, with your note."
            size="sm"
            footer={
              <>
                <Button type="button" variant="outline" onClick={() => setDecision(null)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  loading={isSignaling === 'REJECT'}
                  onClick={handleReject}
                >
                  <XCircle className="size-4" aria-hidden />
                  Reject
                </Button>
              </>
            }
          >
            <Textarea
              label="What needs to change?"
              hint="Optional, but it saves a phone call."
              value={rejectReason}
              onChange={(event) => setRejectReason(event.target.value)}
              rows={3}
            />
            {decisionError && decision === 'REJECT' && (
              <p role="alert" className="mt-4 rounded-xl border border-danger/25 bg-danger-soft px-3 py-2 text-sm text-ink">
                {decisionError}
              </p>
            )}
          </Dialog>
        </>
      )}

      {/* Catalog picker → template configurator → resolved line */}
      <AddLineFlow
        open={isAddLineOpen}
        onClose={() => setIsAddLineOpen(false)}
        onAddLines={handleAddLines}
        currency={currency}
        baseCurrency={baseCurrency}
        customerId={headerData.customerId}
        onTrade={canSeeCost ? openTrade : undefined}
        quoteLines={items}
      />

      <TradeDialog
        line={tradeLine}
        currency={currency}
        baseCurrency={baseCurrency}
        onClose={() => setTradeLine(null)}
        onSave={handleSaveTrade}
      />

      <EditTemplateLine
        line={resizingLineId ? (items.find((item) => item.id === resizingLineId) ?? null) : null}
        currency={currency}
        baseCurrency={baseCurrency}
        customerId={headerData.customerId}
        onClose={() => setResizingLineId(null)}
        onSave={(line) => {
          recost.forget([line.id]);
          setItems((prev) => prev.map((item) => (item.id === line.id ? line : item)));
        }}
      />

      {/* What a typed, one-off line costs, without building a template */}
      <QuickCostDialog
        line={quickCostLineId ? (items.find((item) => item.id === quickCostLineId) ?? null) : null}
        currency={currency}
        baseCurrency={baseCurrency}
        onClose={() => setQuickCostLineId(null)}
        onApply={handleApplyQuickCost}
      />

      {/* Lines read from a pasted or typed enquiry */}
      <QuoteAiDrawer
        open={isAiDrawerOpen}
        canReadDocuments={canCreate && check({ permission: PERMISSIONS.AI_USE })}
        onClose={() => setIsAiDrawerOpen(false)}
        onApply={handleApplyAiDraft}
        currentCurrency={currency}
      />

      {/* Print & PDF Modal */}
      <QuotePrintModal
        open={isPrintModalOpen}
        onClose={() => setIsPrintModalOpen(false)}
        quoteId={id}
        issuedAt={createdAt}
        onSaveBeforeDownload={handleSaveDraft}
        headerData={headerData}
        items={items}
        totals={totals}
        termsAndConditions={termsAndConditions}
        status={status}
      />
    </div>
  );
}
