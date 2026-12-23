/**
 * Approve, reject or reimburse; validated by `signalExpenseClaimSchema`. Who
 * did it is never taken from the body: the controller passes the signed-in
 * user.
 */
export class SignalExpenseDto {
  action: 'APPROVE' | 'REJECT' | 'REIMBURSE';
  reason?: string;
  accountId?: string;
  notes?: string;
}
