import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A supplier bill line can carry duty, freight or clearing into the stock of
 * a purchase order's goods (landed cost) instead of an expense account.
 *
 * The line is not an order line itself: a line that bills ordered goods
 * clears GRNI and cannot also be a landed cost (CHECK below). The order is
 * referenced by id only, like `supplier_bills.purchase_order_id`; orders are
 * soft-deleted, so the reference outlives them.
 */
export class BillLineLandedCost1792630001000 implements MigrationInterface {
  name = 'BillLineLandedCost1792630001000';

  async up(db: QueryRunner): Promise<void> {
    await db.query(
      `ALTER TABLE "supplier_bill_lines" ADD "landed_cost_purchase_order_id" uuid`,
    );
    await db.query(
      `ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "CHK_supplier_bill_lines_landed_cost_not_order_line"
       CHECK ("landed_cost_purchase_order_id" IS NULL OR "purchase_order_line_id" IS NULL)`,
    );
    await db.query(
      `CREATE INDEX "idx_supplier_bill_lines_landed_po" ON "supplier_bill_lines" ("landed_cost_purchase_order_id")`,
    );
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(`DROP INDEX "idx_supplier_bill_lines_landed_po"`);
    await db.query(
      `ALTER TABLE "supplier_bill_lines" DROP CONSTRAINT "CHK_supplier_bill_lines_landed_cost_not_order_line"`,
    );
    await db.query(
      `ALTER TABLE "supplier_bill_lines" DROP COLUMN "landed_cost_purchase_order_id"`,
    );
  }
}
