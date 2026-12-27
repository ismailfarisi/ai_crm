import { MigrationInterface, QueryRunner } from 'typeorm';

/** Marks a planned question that a person rewrote or moved. */
export class EditedJobFollowUps1792700000000 implements MigrationInterface {
  name = 'EditedJobFollowUps1792700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "job_follow_ups" ADD "edited" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "job_follow_ups" DROP COLUMN "edited"`,
    );
  }
}
