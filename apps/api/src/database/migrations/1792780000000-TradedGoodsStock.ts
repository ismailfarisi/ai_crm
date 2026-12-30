import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Goods bought and resold come from stock: an order line names the stock item
 * its goods are received into and delivered from. Lines on orders made before
 * this keep none, and deliver as they did.
 */
export class TradedGoodsStock1792780000000 implements MigrationInterface {
  name = 'TradedGoodsStock1792780000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "sales_order_lines" ADD "stock_material_id" uuid`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "sales_order_lines" DROP COLUMN "stock_material_id"`,
    );
  }
}
