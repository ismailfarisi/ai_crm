import type { DielineListItemDto } from '@saas/shared';
import { Badge } from '@/components/ui/primitives';

export function DielineStatusBadge({ dieline }: { dieline: Pick<DielineListItemDto, 'status' | 'ready'> }) {
  if (dieline.status === 'APPROVED') return <Badge tone="success">Approved for cutting</Badge>;
  return dieline.ready ? <Badge tone="warning">Draft</Badge> : <Badge tone="danger">Needs a fix</Badge>;
}
