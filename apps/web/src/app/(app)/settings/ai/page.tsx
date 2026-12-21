import { AiControlCenter } from '@/components/settings/ai-control-center';
import type { Metadata } from 'next';
import { PERMISSIONS } from '@saas/shared';
import { PageGuard } from '@/components/auth/page-guard';
import { AiBudgetView } from '@/components/settings/ai-budget-view';
import { AiHowItWorks } from '@/components/settings/ai-how-it-works';
import { AiTryMessage } from '@/components/settings/ai-try-message';
import { AiProvidersView } from '@/components/settings/ai-providers/ai-providers-view';
import { AiModelsView } from '@/components/settings/ai-models/ai-models-view';
import { AgentsView } from '@/components/settings/agents/agents-view';
import { AiAgentsView } from '@/components/settings/ai-agents/ai-agents-view';
import { IntentAgentConfigView } from '@/components/settings/intent-agent-config-view';

export const metadata: Metadata = { title: 'AI control center' };

export default function AiBudgetPage() {
  return (
    <PageGuard permission={PERMISSIONS.AI_MANAGE} title="You can't manage AI settings">
      <div className="space-y-10">
        <AiControlCenter />
        <AiHowItWorks />
        <div id="providers"><AiProvidersView /></div>
        <AiModelsView />
        <div id="agents"><AgentsView /></div>
        <IntentAgentConfigView />
        <AiAgentsView />
        <AiTryMessage />
        <div id="budget"><AiBudgetView /></div>
      </div>
    </PageGuard>
  );
}
