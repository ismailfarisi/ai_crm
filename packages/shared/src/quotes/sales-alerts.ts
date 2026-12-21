export type SalesAlertKind = 'FOLLOW_UP' | 'EXPIRING' | 'PAYMENT_DUE' | 'REORDER';

export interface SalesAlert {
  kind: SalesAlertKind;
  id: string;
  reference: string;
  customer: string;
  date: string;
  balance?: number;
  currency?: string;
  product?: string;
  intervalDays?: number;
  purchaseDates?: string[];
}
