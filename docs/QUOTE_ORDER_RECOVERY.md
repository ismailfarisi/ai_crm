# Recovering accepted quotes

Apply migration 1792500000000 before rolling out the API. The scheduler runs in the API process. New staff and customer acceptances store a retry deadline in the same update as the signature. The immediate provisioning attempt clears that deadline in the order and invoice transaction.

Each minute an API instance claims up to 25 due quotes with row locks. Failed or interrupted claims become eligible again after 2, 4, 8, 16, 32 and then 60 minutes. The scheduler only processes approved, accepted, current quotes. The normal provisioning transaction locks and rechecks the quote before creating any records.

## Staff checks

Open the quote to check for **Order pending**. While the editor is open it checks for a new order every 30 seconds. After resolving any underlying issue, an approver can use the existing manual order action. There is no need to accept again.

Monitor API logs for repeated recovery failures. Check for stalled scheduling if deadlines remain overdue. The following read-only query uses the current tenant's database permissions. Review historical gaps and acceptances from older API instances during rollout individually before taking action.

```sql
SELECT q.quote_number, q.id, q.accepted_at, q.order_retry_at, q.order_retry_count
FROM quotes q
WHERE q.accepted_at IS NOT NULL AND q.status = 'APPROVED'
  AND q.superseded_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM sales_orders o
    WHERE o.tenant_id = q.tenant_id AND o.quote_id = q.id
  )
ORDER BY q.accepted_at;
```

A missing retry deadline on a listed quote requires manual review. Rolling the API back stops scheduled recovery. Keep the additive columns until pending work has been reconciled. Dropping them discards retry state.
