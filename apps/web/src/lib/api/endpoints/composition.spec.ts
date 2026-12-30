import { describe, it, expect } from 'vitest';
import { api, queryKeys } from './index';
import { authEndpoints, authKeys } from './auth';
import { contactsEndpoints, contactsKeys } from './contacts';
import { customersEndpoints, customersKeys } from './customers';
import { importsEndpoints, importsKeys } from './imports';
import { rbacEndpoints, rbacKeys } from './rbac';
import { salesEndpoints, salesKeys } from './sales';
import { channelsEndpoints, channelsKeys } from './channels';
import { automationsEndpoints, automationsKeys } from './automations';
import { financeEndpoints, financeKeys } from './finance';
import { aiEndpoints, aiKeys } from './ai';
import { purchasingEndpoints, purchasingKeys } from './purchasing';
import { inventoryEndpoints, inventoryKeys } from './inventory';
import { payablesEndpoints, payablesKeys } from './payables';
import { ordersEndpoints, ordersKeys } from './orders';
import { productionEndpoints, productionKeys } from './production';
import { dielinesEndpoints, dielinesKeys } from './dielines';
import { creditsEndpoints, creditsKeys } from './credits';
import { platformEndpoints, platformKeys } from './platform';
import { documentTemplatesEndpoints, documentTemplatesKeys } from './document-templates';
import { savedViewsEndpoints, savedViewsKeys } from './saved-views';
import { customObjectsEndpoints, customObjectsKeys } from './custom-objects';
import { assistantEndpoints, assistantKeys } from './assistant';
import { payrollEndpoints, payrollKeys } from './payroll';
import { timesheetsEndpoints, timesheetsKeys } from './timesheets';
import { booksEndpoints, booksKeys } from './books';
import { emailEndpoints, emailKeys } from './email';
import { eInvoicesEndpoints, eInvoicesKeys } from './e-invoices';
import { adminEndpoints, adminKeys } from './admin';

/**
 * Guards for the composed API surface.
 *
 * `api` and `queryKeys` are spread together from one file per feature area.
 * That removes the merge conflicts a single 477-line module caused, and adds
 * one failure mode in exchange: two slices claiming the same top-level name
 * would silently overwrite each other, and the losing endpoints would simply
 * stop existing. The counts below are the surface as it stood before the
 * split — update them deliberately, never to make a red test green.
 */

const SLICES = [
  ['auth', authEndpoints, authKeys],
  ['contacts', contactsEndpoints, contactsKeys],
  ['customers', customersEndpoints, customersKeys],
  ['imports', importsEndpoints, importsKeys],
  ['rbac', rbacEndpoints, rbacKeys],
  ['sales', salesEndpoints, salesKeys],
  ['channels', channelsEndpoints, channelsKeys],
  ['automations', automationsEndpoints, automationsKeys],
  ['finance', financeEndpoints, financeKeys],
  ['ai', aiEndpoints, aiKeys],
  ['purchasing', purchasingEndpoints, purchasingKeys],
  ['inventory', inventoryEndpoints, inventoryKeys],
  ['payables', payablesEndpoints, payablesKeys],
  ['orders', ordersEndpoints, ordersKeys],
  ['production', productionEndpoints, productionKeys],
  ['dielines', dielinesEndpoints, dielinesKeys],
  ['credits', creditsEndpoints, creditsKeys],
  ['platform', platformEndpoints, platformKeys],
  ['documentTemplates', documentTemplatesEndpoints, documentTemplatesKeys],
  ['savedViews', savedViewsEndpoints, savedViewsKeys],
  ['customObjects', customObjectsEndpoints, customObjectsKeys],
  ['assistant', assistantEndpoints, assistantKeys],
  ['payroll', payrollEndpoints, payrollKeys],
  ['timesheets', timesheetsEndpoints, timesheetsKeys],
  ['books', booksEndpoints, booksKeys],
  ['email', emailEndpoints, emailKeys],
  ['admin', adminEndpoints, adminKeys],
  ['eInvoices', eInvoicesEndpoints, eInvoicesKeys],
] as const;

const API_SECTIONS = [
  'auth', 'contacts', 'customers', 'imports', 'roles', 'users', 'invitations', 'teams',
  'quotes', 'catalog', 'invoices', 'channels', 'channelAgents', 'aiAgents', 'intentAgentConfig',
  'automations', 'finance', 'expenses', 'ai', 'suppliers',
  'purchaseOrders', 'purchasePolicy', 'inventory', 'goodsReceipts', 'bills',
  'salesOrders', 'quoteAcceptance', 'jobFollowUps', 'workOrders', 'board', 'dielines', 'creditNotes', 'deliveryNotes', 'tax', 'eInvoices',
  'notifications', 'billing', 'currencies', 'reports', 'organization', 'branches', 'audit', 'attachments',
  'documentTemplates', 'savedViews', 'customObjects', 'assistant',
  'employees', 'payroll', 'settlements', 'timesheets', 'books', 'email', 'companies',
];

const QUERY_KEYS = [
  'session', 'contacts', 'contact', 'contactStats', 'customers', 'customer', 'customerOverview', 'customerTooling', 'imports',
  'roles', 'role', 'permissionCatalog', 'users', 'teams', 'invitations',
  'quotes', 'quote', 'invoices', 'invoice', 'invoicePayments', 'catalogItems',
  'catalogItemsAll', 'catalogMaterials',
  'materialCosts',
  'quoteSalesTax', 'quoteCostChanges',
  'quoteCostCheck', 'catalogWorkCenters', 'catalogTooling',
  'catalogTemplates', 'catalogTemplate', 'catalogStarterTemplates', 'costingPolicy', 'quickCostOptions', 'quoteGuardrails',
  'quotingPlaybook', 'boughtInParts',
  'channels', 'aiConfigs', 'channelIdentities', 'channelMessages',
  'automations', 'automationSettings', 'automationAgentOptions', 'automation', 'automationExecutions', 'automationExecution', 'automationApprovals', 'automationApprovalCount',
  'financeOverview', 'financeAccounts', 'financeBudgets', 'financeSubscriptions',
  'financeOccurrences', 'financeCashForecast', 'prepaidSchedules',
  'financeJournalEntries', 'expenses', 'expense', 'expenseTaxOptions', 'aiBudget', 'aiUsage',
  'aiAgents', 'intentAgentConfig', 'aiSettings', 'aiModels', 'channelThreads',
  'channelAgents', 'channelAgentTools',
  'suppliers', 'supplier', 'supplierMaterials',
  'purchaseOrders', 'purchaseOrder', 'purchaseOrderGuardrails', 'purchasePolicy',
  'stock', 'stockLocations', 'reorderSuggestions', 'stockReconcile', 'goodsReceipts',
  'bills', 'bill', 'billMatch', 'billPayments', 'billAging', 'billableLines',
  'salesOrders', 'salesOrder', 'salesOrderCosts', 'quoteSalesOrder',
  'jobFollowUps', 'workOrderAssignees', 'workOrders', 'workOrder', 'workOrderVariance', 'boardColumns',
  'dielines', 'dieline', 'dielineMaterialCost', 'quoteDielines',
  'creditNotes', 'creditNoteRefunds', 'deliveryNotes', 'taxCodes', 'uaeVatStatus', 'taxRules', 'taxReport', 'eInvoices', 'eInvoiceSettings', 'eInvoiceDocument',
  'notifications', 'billingPlans', 'subscription', 'currencySettings', 'fxRates', 'financialReport',
  'organization', 'branches', 'audit', 'auditForSubject', 'attachments',
  'documentTemplates', 'documentTemplate', 'resolveTemplate',
  'savedViews', 'savedView', 'customObjects',
  'assistantConversations', 'assistantConversation',
  'employees', 'employee', 'employeePackages', 'employeeAdvances', 'employeeGratuity', 'employeeLeave', 'payrollSettings', 'pensionSchemes',
  'payrollRuns', 'payrollRun', 'payslip', 'openingGratuityPreview', 'openingLeavePreview', 'pensionPeriod',
  'settlements', 'settlement', 'settlementStatement',
  'timesheets', 'crewTimesheets', 'timesheetEmployees', 'timesheetOperations',
  'periodLock', 'journals', 'ledgerAccounts', 'trialBalance', 'reconciliation', 'vatReturn',
  'emailAccounts', 'emailThreads', 'emailThread', 'emailEnquiries',
  'companies', 'company',
];

describe('api surface composition', () => {
  it('exposes exactly the expected endpoint sections', () => {
    expect(Object.keys(api).sort()).toEqual([...API_SECTIONS].sort());
  });

  it('exposes exactly the expected query keys', () => {
    expect(Object.keys(queryKeys).sort()).toEqual([...QUERY_KEYS].sort());
  });

  it('loses nothing to a spread collision', () => {
    const apiNames = SLICES.flatMap(([, endpoints]) => Object.keys(endpoints));
    const keyNames = SLICES.flatMap(([, , keys]) => Object.keys(keys));
    expect(apiNames.length, 'two slices declare the same endpoint section').toBe(Object.keys(api).length);
    expect(keyNames.length, 'two slices declare the same query key').toBe(Object.keys(queryKeys).length);
  });

  it('names each slice uniquely', () => {
    for (const [name, endpoints, keys] of SLICES) {
      const others = SLICES.filter(([n]) => n !== name);
      const otherApi = new Set(others.flatMap(([, e]) => Object.keys(e)));
      const otherKeys = new Set(others.flatMap(([, , k]) => Object.keys(k)));
      const clashA = Object.keys(endpoints).filter((k) => otherApi.has(k));
      const clashK = Object.keys(keys).filter((k) => otherKeys.has(k));
      expect(clashA, `${name} endpoint sections also declared elsewhere`).toEqual([]);
      expect(clashK, `${name} query keys also declared elsewhere`).toEqual([]);
    }
  });

  it('gives every endpoint section at least one callable', () => {
    for (const section of Object.keys(api)) {
      const value = api[section as keyof typeof api];
      expect(Object.keys(value).length, `${section} is empty`).toBeGreaterThan(0);
    }
  });

  it('keeps query keys array-valued or callable', () => {
    for (const [name, value] of Object.entries(queryKeys)) {
      const ok = Array.isArray(value) || typeof value === 'function';
      expect(ok, `${name} is neither a key array nor a key factory`).toBe(true);
    }
  });
});
