import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Notes for whoever checks an AI-drafted quote before it goes out: house
 * rules it breaks, prices below past quotes, cheaper builds and bought-in
 * part costs. Kept apart from `notes`, which prints on the customer's PDF.
 */
export class QuoteReviewNotes1792490000000 implements MigrationInterface {
  name = 'QuoteReviewNotes1792490000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "quotes" ADD "review_notes" text`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "quotes" DROP COLUMN "review_notes"`);
  }
}
