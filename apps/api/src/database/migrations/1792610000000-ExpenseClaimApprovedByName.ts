import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The name of the person who approved an expense claim, as it was when they
 * approved it.
 *
 * `approvedById` used to be whatever the request body said (or the word
 * "manager"), and the claim page showed it as a name. It now holds the
 * signed-in approver's user id, so the name shown beside it is kept here.
 * Claims approved before this have no name (null).
 */
export class ExpenseClaimApprovedByName1792610000000
  implements MigrationInterface
{
  name = 'ExpenseClaimApprovedByName1792610000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "expense_claims" ADD "approvedByName" character varying(255)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "expense_claims" DROP COLUMN "approvedByName"`,
    );
  }
}
