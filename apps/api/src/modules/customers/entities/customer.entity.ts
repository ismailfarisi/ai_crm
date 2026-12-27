import type { CustomerMemoryInput } from '@saas/shared';
import type { DocumentLanguage } from '@saas/shared';
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { TenantSoftDeletableEntity } from '@/common/entities/base.entity';
import type { Emirate, LegalIdType, VatStatus } from '@saas/shared';
import { Organization } from '@/modules/organizations/entities/organization.entity';

/**
 * A company (or person) the organization sells to. Tenant-scoped like every
 * other entity; the combination of tenant + company name is unique. Invoices
 * will hang off this table in a later change.
 */
@Entity('customers')
@Index('idx_customers_tenant_created', ['tenantId', 'createdAt'])
@Index('uq_customers_tenant_company', ['tenantId', 'companyName'], {
  unique: true,
})
export class Customer extends TenantSoftDeletableEntity {
  // Staff-only context. Ordinary customer reads and document exports omit it.
  @Column({
    name: 'customer_memory',
    type: 'jsonb',
    nullable: true,
    select: false,
  })
  memory?: (CustomerMemoryInput & { savedAt: string; savedBy: string }) | null;

  @ManyToOne(() => Organization, (org) => org.customers, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'tenant_id' })
  organization: Organization;

  @Column({ type: 'varchar', length: 120 })
  companyName: string;

  @Column({ type: 'varchar', length: 120, nullable: true })
  contactName: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  email: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  phone: string | null;

  @Column({ type: 'varchar', length: 160, nullable: true })
  addressLine1: string | null;

  @Column({ type: 'varchar', length: 160, nullable: true })
  addressLine2: string | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  city: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  postalCode: string | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  country: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  taxId: string | null;

  /** UAE customers only; the VAT201 splits sales by emirate. CHECK in the migration. */
  @Column({ type: 'varchar', length: 3, nullable: true })
  emirate: Emirate | null;

  /** CHECK in the migration. */
  @Column({ type: 'varchar', length: 16, default: 'NOT_REGISTERED' })
  vatStatus: VatStatus;

  /** What the customer is registered as; a UAE e-invoice must state it. CHECK in the migration. */
  @Column({ type: 'varchar', length: 3, nullable: true })
  legalIdType: LegalIdType | null;

  /** Trade licence or other registration number. */
  @Column({ type: 'varchar', length: 60, nullable: true })
  legalId: string | null;

  /** Who issued it; for a passport, the country code. */
  @Column({ type: 'varchar', length: 120, nullable: true })
  legalIdAuthority: string | null;

  /** ISO 4217 code; null until the first invoice is raised against this customer. */
  @Column({ type: 'char', length: 3, nullable: true })
  currency: string | null;

  @Column({ type: 'int', nullable: true })
  paymentTermsDays: number | null;

  /** Arabic company name and address, printed on Arabic and bilingual documents. */
  @Column({ type: 'varchar', length: 120, nullable: true })
  companyNameAr: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  addressAr: string | null;

  /** 'en' | 'ar' | 'bilingual'. Null: documents use the template's language. */
  @Column({ type: 'varchar', length: 16, nullable: true })
  documentLanguage: DocumentLanguage | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;
}
