import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { BillMatchStatus, BillStatus } from '@saas/shared';
import { BaseEntity, SoftDeletableEntity } from '@/common/entities/base.entity';
import { numericTransformer } from '../../finance/entities/finance-account.entity';
import { nullableNumericTransformer } from '../../catalog/entities/numeric.transformer';

/**
 * What a supplier says they are owed.
 *
 * Nothing posts to the ledger until approval. A draft is a claim being
 * checked; an approved bill is a liability.
 */
@Entity('supplier_bills')
@Index('idx_supplier_bills_tenant', ['tenantId'])
@Index('idx_supplier_bills_po', ['purchaseOrderId'])
@Index('idx_supplier_bills_sales_order', ['salesOrderId'])
@Index('uq_supplier_bills_tenant_number', ['tenantId', 'billNumber'], {
  unique: true,
  where: '"deletedAt" IS NULL',
})
// Entering the same supplier invoice twice is the commonest way to pay twice.
@Index(
  'uq_supplier_bills_supplier_invoice',
  ['tenantId', 'supplierId', 'supplierInvoiceNumber'],
  { unique: true, where: '"deletedAt" IS NULL AND "status" <> \'CANCELLED\'' },
)
export class SupplierBill extends SoftDeletableEntity {
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  /** Ours: BILL-2026-0001. */
  @Column({ name: 'bill_number', type: 'varchar', length: 40 })
  billNumber: string;

  /** Theirs, as printed on the invoice. */
  @Column({ name: 'supplier_invoice_number', type: 'varchar', length: 80 })
  supplierInvoiceNumber: string;

  @Column({ name: 'supplier_id', type: 'uuid' })
  supplierId: string;

  @Column({ name: 'supplier_name', type: 'varchar', length: 120 })
  supplierName: string;

  @Column({ name: 'purchase_order_id', type: 'uuid', nullable: true })
  purchaseOrderId: string | null;

  /**
   * The customer order this bill is for, when it has no purchase order. A bill
   * against a purchase order takes the order's job instead.
   */
  @Column({ name: 'sales_order_id', type: 'uuid', nullable: true })
  salesOrderId: string | null;

  @Column({ type: 'varchar', length: 20, default: 'DRAFT' })
  status: BillStatus;

  @Column({
    name: 'match_status',
    type: 'varchar',
    length: 20,
    default: 'UNMATCHED',
  })
  matchStatus: BillMatchStatus;

  @Column({ type: 'char', length: 3, default: 'USD' })
  currency: string;

  @Column({ name: 'bill_date', type: 'timestamptz' })
  billDate: Date;

  @Column({ name: 'due_date', type: 'timestamptz', nullable: true })
  dueDate: Date | null;

  @Column({
    name: 'subtotal_amount',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
    transformer: numericTransformer,
  })
  subtotalAmount: number;

  @Column({
    name: 'tax_amount',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
    transformer: numericTransformer,
  })
  taxAmount: number;

  @Column({
    name: 'total_amount',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
    transformer: numericTransformer,
  })
  totalAmount: number;

  @Column({
    name: 'paid_amount',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
    transformer: numericTransformer,
  })
  paidAmount: number;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  /** How the tax on this bill is reported. Null on bills from before tax codes. */
  @Column({ name: 'tax_code_id', type: 'uuid', nullable: true })
  taxCodeId: string | null;

  /**
   * VAT self-assessed under the reverse charge (or on an import), fixed when
   * the bill is approved. The supplier charged none, so it is not in
   * `taxAmount` or the total.
   */
  @Column({
    name: 'reverse_charge_tax',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
    transformer: numericTransformer,
  })
  reverseChargeTax: number;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById: string | null;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt: Date | null;

  @Column({ name: 'approved_by_id', type: 'uuid', nullable: true })
  approvedById: string | null;

  /** Set when a variance was accepted, so an auditor can see it was a decision. */
  @Column({ name: 'variance_approved', type: 'boolean', default: false })
  varianceApproved: boolean;

  @Column({ name: 'dispute_reason', type: 'text', nullable: true })
  disputeReason: string | null;

  @Column({ name: 'journal_entry_id', type: 'uuid', nullable: true })
  journalEntryId: string | null;

  @OneToMany(() => SupplierBillLine, (line) => line.bill, {
    cascade: ['insert'],
    eager: true,
  })
  lines: SupplierBillLine[];

  /**
   * Base currency per unit of this document's currency, as it was posted.
   * Stays as it was: a report rerun next year must say what it said today.
   */
  @Column({
    name: 'fx_rate',
    type: 'numeric',
    precision: 18,
    scale: 8,
    default: 1,
    transformer: numericTransformer,
  })
  fxRate: number;
}

@Entity('supplier_bill_lines')
@Index('idx_supplier_bill_lines_bill', ['billId'])
@Index('idx_supplier_bill_lines_po_line', ['purchaseOrderLineId'])
@Index('idx_supplier_bill_lines_landed_po', ['landedCostPurchaseOrderId'])
export class SupplierBillLine extends BaseEntity {
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'bill_id', type: 'uuid' })
  billId: string;

  @ManyToOne(() => SupplierBill, (bill) => bill.lines, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'bill_id' })
  bill: SupplierBill;

  @Column({ name: 'purchase_order_line_id', type: 'uuid', nullable: true })
  purchaseOrderLineId: string | null;

  @Column({ type: 'varchar', length: 255 })
  description: string;

  @Column({
    type: 'numeric',
    precision: 14,
    scale: 4,
    transformer: numericTransformer,
  })
  qty: number;

  @Column({
    name: 'unit_cost',
    type: 'numeric',
    precision: 14,
    scale: 4,
    transformer: numericTransformer,
  })
  unitCost: number;

  /** The ordered price at entry — what GRNI was credited at when the goods arrived. */
  @Column({
    name: 'order_unit_cost',
    type: 'numeric',
    precision: 14,
    scale: 4,
    nullable: true,
    transformer: nullableNumericTransformer,
  })
  orderUnitCost: number | null;

  @Column({
    name: 'line_total',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
    transformer: numericTransformer,
  })
  lineTotal: number;

  /** Which account an unordered line posts to. */
  @Column({ type: 'varchar', length: 100, nullable: true })
  category: string | null;

  /**
   * Set on a duty, freight or clearing line for goods received against this
   * purchase order: approval carries it into that order's stock (landed
   * cost) instead of an expense account. Never set on an order line.
   */
  @Column({
    name: 'landed_cost_purchase_order_id',
    type: 'uuid',
    nullable: true,
  })
  landedCostPurchaseOrderId: string | null;

  @Column({ name: 'service_period_start', type: 'date', nullable: true })
  servicePeriodStart: string | null;

  @Column({ name: 'service_period_end', type: 'date', nullable: true })
  servicePeriodEnd: string | null;
}

/**
 * Money out against a bill. Reversal stamps `reversedAt` rather than deleting,
 * so the history of what was paid stays readable.
 */
@Entity('bill_payments')
@Index('idx_bill_payments_bill', ['billId'])
export class BillPayment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'bill_id', type: 'uuid' })
  billId: string;

  @Column({ name: 'finance_account_id', type: 'uuid' })
  financeAccountId: string;

  @Column({
    type: 'numeric',
    precision: 12,
    scale: 2,
    transformer: numericTransformer,
  })
  amount: number;

  @Column({ name: 'paid_at', type: 'timestamptz' })
  paidAt: Date;

  @Column({ type: 'varchar', length: 120, nullable: true })
  reference: string | null;

  @Column({ name: 'recorded_by_id', type: 'uuid', nullable: true })
  recordedById: string | null;

  @Column({ name: 'journal_entry_id', type: 'uuid', nullable: true })
  journalEntryId: string | null;

  @Column({ name: 'reversed_at', type: 'timestamptz', nullable: true })
  reversedAt: Date | null;

  @Column({ name: 'reversed_by_id', type: 'uuid', nullable: true })
  reversedById: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  /**
   * Base currency per unit of this document's currency, as it was posted.
   * Stays as it was: a report rerun next year must say what it said today.
   */
  @Column({
    name: 'fx_rate',
    type: 'numeric',
    precision: 18,
    scale: 8,
    default: 1,
    transformer: numericTransformer,
  })
  fxRate: number;
}
