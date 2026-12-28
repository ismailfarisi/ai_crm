/**
 * Every endpoint the browser talks to, in one typed surface.
 *
 * Assembled from one file per feature area rather than held in a single
 * module, so that adding endpoints is a new file plus three additive lines
 * here — an import, a spread into `api`, and a spread into `queryKeys`.
 */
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
import { eInvoicesEndpoints, eInvoicesKeys } from './e-invoices';
import { platformEndpoints, platformKeys } from './platform';
import { documentTemplatesEndpoints, documentTemplatesKeys } from './document-templates';
import { savedViewsEndpoints, savedViewsKeys } from './saved-views';
import { customObjectsEndpoints, customObjectsKeys } from './custom-objects';
import { assistantEndpoints, assistantKeys } from './assistant';
import { payrollEndpoints, payrollKeys } from './payroll';
import { timesheetsEndpoints, timesheetsKeys } from './timesheets';
import { booksEndpoints, booksKeys } from './books';
import { emailEndpoints, emailKeys } from './email';
import { adminEndpoints, adminKeys } from './admin';

export * from './auth';
export * from './contacts';
export * from './customers';
export * from './imports';
export * from './rbac';
export * from './sales';
export * from './channels';
export * from './automations';
export * from './finance';
export * from './ai';
export * from './purchasing';
export * from './inventory';
export * from './payables';
export * from './orders';
export * from './production';
export * from './dielines';
export * from './credits';
export * from './e-invoices';
export * from './platform';
export * from './document-templates';
export * from './saved-views';
export * from './custom-objects';
export * from './assistant';
export * from './payroll';
export * from './timesheets';
export * from './books';
export * from './email';
export * from './admin';

export const api = {
  ...authEndpoints,
  ...contactsEndpoints,
  ...customersEndpoints,
  ...importsEndpoints,
  ...rbacEndpoints,
  ...salesEndpoints,
  ...channelsEndpoints,
  ...automationsEndpoints,
  ...financeEndpoints,
  ...aiEndpoints,
  ...purchasingEndpoints,
  ...inventoryEndpoints,
  ...payablesEndpoints,
  ...ordersEndpoints,
  ...productionEndpoints,
  ...dielinesEndpoints,
  ...creditsEndpoints,
  ...eInvoicesEndpoints,
  ...platformEndpoints,
  ...documentTemplatesEndpoints,
  ...savedViewsEndpoints,
  ...customObjectsEndpoints,
  ...assistantEndpoints,
  ...payrollEndpoints,
  ...timesheetsEndpoints,
  ...booksEndpoints,
  ...emailEndpoints,
  ...adminEndpoints,
};

export const queryKeys = {
  ...authKeys,
  ...contactsKeys,
  ...customersKeys,
  ...importsKeys,
  ...rbacKeys,
  ...salesKeys,
  ...channelsKeys,
  ...automationsKeys,
  ...financeKeys,
  ...aiKeys,
  ...purchasingKeys,
  ...inventoryKeys,
  ...payablesKeys,
  ...ordersKeys,
  ...productionKeys,
  ...dielinesKeys,
  ...creditsKeys,
  ...eInvoicesKeys,
  ...platformKeys,
  ...documentTemplatesKeys,
  ...savedViewsKeys,
  ...customObjectsKeys,
  ...assistantKeys,
  ...payrollKeys,
  ...timesheetsKeys,
  ...booksKeys,
  ...emailKeys,
  ...adminKeys,
};
