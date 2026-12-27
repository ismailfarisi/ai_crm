import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  CreditReasonCode,
  EInvoiceDocumentType,
  EInvoiceStatus,
  LegalIdType,
} from '@saas/shared';
import { BaseEntity } from '@/common/entities/base.entity';

/**
 * The e-invoice made from one invoice or credit note. Its id is the document's
 * UUID in the file (BTAE-07). The XML is kept as it was sent: the customer's
 * address changing next year must not change it.
 */
@Entity('e_invoices')
@Index('uq_e_invoices_document', ['tenantId', 'documentType', 'documentId'], {
  unique: true,
})
export class EInvoice extends BaseEntity {
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  /** CHECK in the migration. */
  @Column({ name: 'document_type', type: 'varchar', length: 20 })
  documentType: EInvoiceDocumentType;

  /** An invoice or a credit note, so there is no foreign key. */
  @Column({ name: 'document_id', type: 'uuid' })
  documentId: string;

  @Column({ name: 'document_number', type: 'varchar', length: 60 })
  documentNumber: string;

  /** CHECK in the migration. */
  @Column({ type: 'varchar', length: 20, default: 'READY' })
  status: EInvoiceStatus;

  @Column({
    name: 'credit_reason',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  creditReason: CreditReasonCode | null;

  /** Left out of ordinary reads and of the audit trail: it is only downloaded. */
  @Column({ type: 'text', select: false })
  xml: string;

  @Column({ type: 'varchar', length: 120, nullable: true })
  reference: string | null;

  @Column({ type: 'text', nullable: true })
  message: string | null;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt: Date | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById: string | null;
}

/** How a tenant e-invoices. One row per tenant. */
@Entity('e_invoice_settings')
@Index('uq_e_invoice_settings_tenant', ['tenantId'], { unique: true })
export class EInvoiceSettings {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'legal_id_type', type: 'varchar', length: 3 })
  legalIdType: LegalIdType;

  @Column({
    name: 'legal_id_authority',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  legalIdAuthority: string | null;

  /** 'YYYY-MM-DD'. */
  @Column({ name: 'start_date', type: 'date' })
  startDate: string;

  /** The Accredited Service Provider's name, for the screens. */
  @Column({
    name: 'provider_name',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  providerName: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
