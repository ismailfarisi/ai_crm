import { MigrationInterface, QueryRunner } from 'typeorm';

/** The starter materials priced by area, by volume or in money. */
const UNITS = [
  ['M2', `"name" LIKE '% (per m²)'`],
  ['M3', `"name" LIKE '% (per m³)'`],
  ['AMOUNT', `"sku" = 'BOUGHT-IN-AED'`],
] as const;

/** Installed copies of the plain carton starter, as they came: one plate, whatever the colours. */
const CARTONS_WITH_ONE_PLATE = `
  "template_key" ~ '^rsc-carton(-[0-9]+)?$'
  AND jsonb_array_length("tooling") = 1
  AND "tooling"->0->>'key' = 'plate'
  AND "tooling"->0->>'condition' = 'colours > 0'
  AND "is_current"
  AND "derived" @> '[{"key": "colours"}]'`;

/**
 * Units, lead time on a quote, a product list price finer than a cent, a
 * margin and overhead of their own for goods bought and resold, and a plate
 * for each colour on a printed carton. Nothing already quoted changes.
 *
 * Foam and leather are used in part, and a supplier's price is not a thing on
 * a shelf. Sold as "each", they were bought a whole unit at a time: 50 ring
 * boxes paid for a full cubic metre of foam. The price per unit is unchanged.
 */
export class QuoteDetails1792770000000 implements MigrationInterface {
  name = 'QuoteDetails1792770000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [uom, which] of UNITS) {
      // Orders for the same material count in the same unit.
      await queryRunner.query(
        `UPDATE "purchase_order_lines" SET "uom" = '${uom}'
         WHERE "uom" = 'EACH' AND "material_id" IN
           (SELECT "id" FROM "catalog_materials" WHERE "uom" = 'EACH' AND ${which})`,
      );
      await queryRunner.query(
        `UPDATE "catalog_materials" SET "uom" = '${uom}' WHERE "uom" = 'EACH' AND ${which}`,
      );
    }

    await queryRunner.query(
      `ALTER TABLE "quotes" ADD "lead_time" character varying(120)`,
    );
    await queryRunner.query(
      `ALTER TABLE "catalog_items" ALTER COLUMN "list_price" TYPE numeric(14,4)`,
    );

    await queryRunner.query(
      `ALTER TABLE "costing_policies" ADD "trade_margin_pct" numeric(5,4)`,
    );
    await queryRunner.query(
      `ALTER TABLE "costing_policies" ADD "trade_overhead_pct" numeric(5,4)`,
    );
    // Where the shop's rate is only the first starter's placeholder, the
    // trading template was charging it in place of its own 5%. A rate the
    // owner chose is left to apply to everything, as they set it.
    await queryRunner.query(
      `UPDATE "costing_policies" p SET "trade_overhead_pct" = 0.05
       WHERE p."default_overhead_source" = 'STARTER' AND EXISTS (
         SELECT 1 FROM "product_templates" t
         WHERE t."tenant_id" = p."tenant_id" AND t."template_key" ~ '^bought-in-item(-[0-9]+)?$'
       )`,
    );

    await queryRunner.query(
      `UPDATE "product_templates" SET "tooling" = "tooling" || jsonb_build_array(
         ("tooling"->0) || '{"key": "plate_2", "label": "Second printing plate", "condition": "colours > 1"}'::jsonb)
       WHERE ${CARTONS_WITH_ONE_PLATE}`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "product_templates" SET "tooling" = "tooling" - 1
       WHERE "template_key" ~ '^rsc-carton(-[0-9]+)?$' AND "tooling"->1->>'key' = 'plate_2'`,
    );
    await queryRunner.query(
      `ALTER TABLE "costing_policies" DROP COLUMN "trade_overhead_pct"`,
    );
    await queryRunner.query(
      `ALTER TABLE "costing_policies" DROP COLUMN "trade_margin_pct"`,
    );
    await queryRunner.query(
      `ALTER TABLE "catalog_items" ALTER COLUMN "list_price" TYPE numeric(12,2)`,
    );
    await queryRunner.query(`ALTER TABLE "quotes" DROP COLUMN "lead_time"`);
    await queryRunner.query(
      `UPDATE "purchase_order_lines" SET "uom" = 'EACH' WHERE "uom" IN ('M2', 'M3', 'AMOUNT')`,
    );
    await queryRunner.query(
      `UPDATE "catalog_materials" SET "uom" = 'EACH' WHERE "uom" IN ('M2', 'M3', 'AMOUNT')`,
    );
  }
}
