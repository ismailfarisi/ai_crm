import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * How a die line's material is costed, and whether a material's price was
 * confirmed with a supplier. Every price already in the catalog starts as an
 * estimate: nobody has said otherwise.
 */
export class DielineMaterialCost1792740000000 implements MigrationInterface {
  name = 'DielineMaterialCost1792740000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "catalog_materials" ADD COLUMN "cost_confirmed_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "dielines" ADD COLUMN "cost_setup" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "dielines" DROP COLUMN "cost_setup"`);
    await queryRunner.query(
      `ALTER TABLE "catalog_materials" DROP COLUMN "cost_confirmed_at"`,
    );
  }
}
