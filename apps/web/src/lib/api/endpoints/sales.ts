/* One slice of the browser's API surface. Composed in ./index.ts.
 * Split out of a single 477-line module so that two feature branches adding
 * endpoints no longer edit the same two objects. */
import type {
  QuickCostOptionsDto,
  QuickCostPreviewDto,
  QuickCostPreviewPayload,
  SendOnWhatsAppPayload,
  WhatsAppSendResultDto,
  StarterInstallResultDto,
  StarterTemplatePreviewDto,
  QuoteDto,
  CreateQuotePayload,
  UpdateQuotePayload,
  CatalogItemDto,
  CreateCatalogItemPayload,
  UpdateCatalogItemPayload,
  MaterialDto,
  CreateMaterialPayload,
  UpdateMaterialPayload,
  WorkCenterDto,
  CreateWorkCenterPayload,
  UpdateWorkCenterPayload,
  ToolingDto,
  CreateToolingPayload,
  UpdateToolingPayload,
  CreateProductTemplatePayload,
  UpdateProductTemplatePayload,
  ProductTemplateDto,
  CostingPolicy,
  QuotingPlaybook,
  UpdateQuotingPlaybookPayload,
  BoughtInPrice,
  CostingReviewDto,
  MaterialCostBasis,
  MaterialCostReview,
  QuoteCostCheck,
  QuoteRecostMode,
  OverheadSuggestionDto,
  AcceptOverheadSuggestionPayload,
  UpdateCostingPolicyPayload,
  ResolveLinesPayload,
  ResolvedLinesDto,
  PriceBreaksPayload,
  TemplatePriceBreaksDto,
  QuoteGuardrailsDto,
  InvoiceDto,
  InvoicePaymentDto,
  RecordInvoicePaymentPayload,
  VoidInvoicePayload,
  SalesTaxPreviewDto,
} from '@saas/shared';
import { apiFetch, apiFetchBlob } from '../client';
import { API_PUBLIC_URL } from '../config';

export const salesEndpoints = {
  quotes: {
    list: () => apiFetch<QuoteDto[]>('/quotes'),
    get: (id: string) => apiFetch<QuoteDto>(`/quotes/${id}`),
    /** The tax a save will put on the lines, by the organisation's tax rules. */
    salesTax: (customerId: string | null, catalogItemIds: string[]) => {
      const query = new URLSearchParams();
      if (customerId) query.set('customerId', customerId);
      if (catalogItemIds.length) query.set('catalogItemIds', catalogItemIds.join(','));
      return apiFetch<SalesTaxPreviewDto>(`/quotes/sales-tax?${query}`);
    },
    /** What one unit of `from` is worth in `to` today. */
    currencyFactor: (from: string, to: string) =>
      apiFetch<{ factor: number }>(`/quotes/currency-factor?${new URLSearchParams({ from, to })}`),
    getNextNumber: () => apiFetch<{ nextNumber: string }>('/quotes/next-number'),
    create: (payload: CreateQuotePayload) =>
      apiFetch<QuoteDto>('/quotes', { method: 'POST', body: payload }),
    update: (id: string, payload: UpdateQuotePayload) =>
      apiFetch<QuoteDto>(`/quotes/${id}`, { method: 'PATCH', body: payload }),
    signal: (id: string, payload: { action: 'APPROVE' | 'REJECT' | 'OVERRIDE'; payload?: unknown }) =>
      apiFetch<QuoteDto>(`/quotes/${id}/signal`, { method: 'POST', body: payload }),
    guardrails: (id: string) => apiFetch<QuoteGuardrailsDto>(`/quotes/${id}/guardrails`),
    /** Open quotes priced on costs that have since moved. Needs the cost permission. */
    costChanges: () => apiFetch<QuoteCostCheck[]>('/quotes/cost-changes'),
    costCheck: (id: string) => apiFetch<QuoteCostCheck>(`/quotes/${id}/cost-check`),
    /** Costs (and, if asked, template prices) are worked out on the server. */
    recost: (id: string, mode: QuoteRecostMode) =>
      apiFetch<QuoteDto>(`/quotes/${id}/recost`, { method: 'POST', body: { mode } }),
    downloadPdf: (id: string) => apiFetchBlob(`/quotes/${id}/pdf`),
    pdfUrl: (id: string) => `${API_PUBLIC_URL}/quotes/${id}/pdf`,
  },
  catalog: {
    searchItems: (q?: string, limit = 25) =>
      apiFetch<CatalogItemDto[]>('/catalog/items', { query: { q, limit } }),

    /* The maintenance half of the catalog. The API has had full CRUD here
     * since the costing engine landed; only the read calls were ever wired up,
     * so a tenant could not put anything in the catalog the picker reads. */
    /**
     * `limit` is capped at 100 by `catalogSearchSchema`, and this endpoint has
     * no pagination — a catalog longer than that is silently truncated on the
     * maintenance screen. Worth giving its own paged endpoint before anyone
     * has that many products.
     */
    listItems: () =>
      apiFetch<CatalogItemDto[]>('/catalog/items', {
        query: { limit: 100, includeInactive: true },
      }),
    createItem: (payload: CreateCatalogItemPayload) =>
      apiFetch<CatalogItemDto>('/catalog/items', { method: 'POST', body: payload }),
    updateItem: (id: string, payload: UpdateCatalogItemPayload) =>
      apiFetch<CatalogItemDto>(`/catalog/items/${id}`, { method: 'PATCH', body: payload }),
    deleteItem: (id: string) =>
      apiFetch<{ success: true }>(`/catalog/items/${id}`, { method: 'DELETE' }),

    listMaterials: (includeInactive = true) =>
      apiFetch<MaterialDto[]>('/catalog/materials', {
        query: { includeInactive: String(includeInactive) },
      }),
    createMaterial: (payload: CreateMaterialPayload) =>
      apiFetch<MaterialDto>('/catalog/materials', { method: 'POST', body: payload }),
    updateMaterial: (id: string, payload: UpdateMaterialPayload) =>
      apiFetch<MaterialDto>(`/catalog/materials/${id}`, { method: 'PATCH', body: payload }),
    deleteMaterial: (id: string) =>
      apiFetch<{ success: true }>(`/catalog/materials/${id}`, { method: 'DELETE' }),

    listWorkCenters: (includeInactive = true) =>
      apiFetch<WorkCenterDto[]>('/catalog/work-centers', {
        query: { includeInactive: String(includeInactive) },
      }),
    createWorkCenter: (payload: CreateWorkCenterPayload) =>
      apiFetch<WorkCenterDto>('/catalog/work-centers', { method: 'POST', body: payload }),
    updateWorkCenter: (id: string, payload: UpdateWorkCenterPayload) =>
      apiFetch<WorkCenterDto>(`/catalog/work-centers/${id}`, { method: 'PATCH', body: payload }),
    deleteWorkCenter: (id: string) =>
      apiFetch<{ success: true }>(`/catalog/work-centers/${id}`, { method: 'DELETE' }),

    /** What completed jobs say about the catalog's rates. Reads only. */
    costingReview: (days: number) =>
      apiFetch<CostingReviewDto>('/catalog/costing-review', { query: { days } }),

    /** Catalog costs against what the shop pays. Reads only. */
    materialCosts: () => apiFetch<MaterialCostReview>('/catalog/material-costs'),
    /** Sends only which figure; the server works out the amount. */
    updateMaterialCost: (id: string, basis: MaterialCostBasis) =>
      apiFetch<MaterialDto>(`/catalog/materials/${id}/update-cost`, { method: 'POST', body: { basis } }),
    updateItemCost: (id: string, basis: MaterialCostBasis) =>
      apiFetch<CatalogItemDto>(`/catalog/items/${id}/update-cost`, { method: 'POST', body: { basis } }),

    listTooling: (includeInactive = true) =>
      apiFetch<ToolingDto[]>('/catalog/tooling', {
        query: { includeInactive: String(includeInactive) },
      }),
    createTooling: (payload: CreateToolingPayload) =>
      apiFetch<ToolingDto>('/catalog/tooling', { method: 'POST', body: payload }),
    updateTooling: (id: string, payload: UpdateToolingPayload) =>
      apiFetch<ToolingDto>(`/catalog/tooling/${id}`, { method: 'PATCH', body: payload }),
    deleteTooling: (id: string) =>
      apiFetch<{ success: true }>(`/catalog/tooling/${id}`, { method: 'DELETE' }),

    listTemplates: () => apiFetch<ProductTemplateDto[]>('/catalog/templates'),
    getTemplate: (id: string) => apiFetch<ProductTemplateDto>(`/catalog/templates/${id}`),
    listStarterTemplates: () =>
      apiFetch<StarterTemplatePreviewDto[]>('/catalog/starter-templates'),
    installStarterTemplate: (key: string) =>
      apiFetch<StarterInstallResultDto>(
        `/catalog/starter-templates/${encodeURIComponent(key)}/install`,
        { method: 'POST' },
      ),
    /*
     * The write half of the template API, which the client never called — so
     * the parametric cost model the landing page advertises could only be set
     * up by POSTing to the API by hand. Templates are immutable once
     * published: an edit inserts version + 1 and leaves quotes pointing at the
     * old one untouched, which is why there is no `updateTemplate`.
     */
    createTemplate: (payload: CreateProductTemplatePayload) =>
      apiFetch<ProductTemplateDto>('/catalog/templates', { method: 'POST', body: payload }),
    publishTemplateVersion: (id: string, payload: UpdateProductTemplatePayload) =>
      apiFetch<ProductTemplateDto>(`/catalog/templates/${id}/versions`, {
        method: 'POST',
        body: payload,
      }),
    deleteTemplate: (id: string) =>
      apiFetch<{ success: true }>(`/catalog/templates/${id}`, { method: 'DELETE' }),
    /**
     * Prices are decided server-side. The browser sends ids, quantities and
     * template parameters and gets finished lines back — it never computes a
     * price itself.
     */
    resolveLines: (payload: ResolveLinesPayload) =>
      apiFetch<ResolvedLinesDto>('/catalog/resolve-lines', { method: 'POST', body: payload }),
    priceBreaks: (templateId: string, payload: PriceBreaksPayload) =>
      apiFetch<TemplatePriceBreaksDto>(`/catalog/templates/${templateId}/price-breaks`, {
        method: 'POST',
        body: payload,
      }),
    /** Quick costing on a typed line: the server costs the inputs at catalog rates. */
    quickCostOptions: () => apiFetch<QuickCostOptionsDto>('/catalog/quick-cost/options'),
    quickCost: (payload: QuickCostPreviewPayload) =>
      apiFetch<QuickCostPreviewDto>('/catalog/quick-cost', { method: 'POST', body: payload }),
    getPolicy: () => apiFetch<CostingPolicy>('/catalog/policy'),
    updatePolicy: (payload: UpdateCostingPolicyPayload) =>
      apiFetch<CostingPolicy>('/catalog/policy', { method: 'PATCH', body: payload }),
    /** A shop-wide overhead rate worked out from the books. Reads only. */
    overheadSuggestion: (months: number, exclude: string[]) =>
      apiFetch<OverheadSuggestionDto>('/catalog/policy/overhead-suggestion', {
        query: { months, ...(exclude.length ? { exclude: exclude.join(',') } : {}) },
      }),
    /** The server works the rate out again; only the months and unticked accounts go up. */
    acceptOverheadSuggestion: (payload: AcceptOverheadSuggestionPayload) =>
      apiFetch<CostingPolicy>('/catalog/policy/overhead-suggestion/accept', {
        method: 'POST',
        body: payload,
      }),
    /** House rules, past prices, reply terms, bought-in parts and own inbox addresses. */
    getQuotingPlaybook: () => apiFetch<QuotingPlaybook>('/catalog/quoting-playbook'),
    /** Each section sent replaces that section whole. */
    updateQuotingPlaybook: (payload: UpdateQuotingPlaybookPayload) =>
      apiFetch<QuotingPlaybook>('/catalog/quoting-playbook', { method: 'PATCH', body: payload }),
    /** The bought-in parts list priced at a quantity. Needs permission to see costs. */
    boughtInParts: (quantity: number) =>
      apiFetch<BoughtInPrice[]>('/catalog/bought-in-parts', { query: { quantity } }),
  },
  invoices: {
    list: () => apiFetch<InvoiceDto[]>('/invoices'),
    get: (id: string) => apiFetch<InvoiceDto>(`/invoices/${id}`),
    recordPayment: (id: string, payload: RecordInvoicePaymentPayload) =>
      apiFetch<InvoiceDto>(`/invoices/${id}/payments`, {
        method: 'POST',
        body: payload,
      }),
    payments: (id: string) => apiFetch<InvoicePaymentDto[]>(`/invoices/${id}/payments`),
    sendOnWhatsApp: (id: string, body: SendOnWhatsAppPayload) =>
      apiFetch<WhatsAppSendResultDto>(`/invoices/${id}/whatsapp`, { method: 'POST', body }),
    void: (id: string, payload: VoidInvoicePayload) =>
      apiFetch<InvoiceDto>(`/invoices/${id}/void`, { method: 'POST', body: payload }),
    send: (id: string) =>
      apiFetch<InvoiceDto>(`/invoices/${id}/send`, { method: 'POST' }),
    downloadPdf: (id: string) => apiFetchBlob(`/invoices/${id}/pdf`),
    /** Absolute URL, for reference only — never navigate to it directly (cookie auth). */
    pdfUrl: (id: string) => `${API_PUBLIC_URL}/invoices/${id}/pdf`,
  },
};

export const salesKeys = {
  quotes: ['quotes'] as const,  quote: (id: string) => ['quotes', id] as const,  invoices: ['invoices'] as const,  invoice: (id: string) => ['invoices', id] as const,  invoicePayments: (id: string) => ['invoices', id, 'payments'] as const,  catalogItems: (q?: string) => ['catalog', 'items', q ?? ''] as const,  catalogItemsAll: ['catalog', 'items', 'all'] as const,
  catalogMaterials: ['catalog', 'materials'] as const,
  materialCosts: ['catalog', 'material-costs'] as const,
  quoteSalesTax: (customerId: string | null, itemIds: string[]) => ['quotes', 'sales-tax', customerId, itemIds] as const,
  quoteCostChanges: ['quotes', 'cost-changes'] as const,
  quoteCostCheck: (id: string) => ['quotes', id, 'cost-check'] as const,
  catalogWorkCenters: ['catalog', 'work-centers'] as const,
  catalogTooling: ['catalog', 'tooling'] as const,
  catalogTemplates: ['catalog', 'templates'] as const,  catalogTemplate: (id: string) => ['catalog', 'templates', id] as const,  catalogStarterTemplates: ['catalog', 'starter-templates'] as const,  costingPolicy: ['catalog', 'policy'] as const,  quickCostOptions: ['catalog', 'quick-cost', 'options'] as const,  quoteGuardrails: (id: string) => ['quotes', id, 'guardrails'] as const,
  quotingPlaybook: ['catalog', 'quoting-playbook'] as const,
  boughtInParts: (quantity: number) => ['catalog', 'bought-in-parts', quantity] as const,
};
