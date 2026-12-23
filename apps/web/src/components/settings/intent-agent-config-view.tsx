'use client';

import { useState } from 'react';
import { MessageCircleQuestion } from 'lucide-react';
import {
  DEFAULT_HANDOVER_MESSAGE,
  PERMISSIONS,
  type IntentAgentConfigDto,
  type UpsertIntentAgentConfigPayload,
} from '@saas/shared';
import { useIntentAgentConfig, useUpdateIntentAgentConfig } from '@/hooks/use-intent-agent-config';
import { Can } from '@/components/auth/can';
import { SaveButton } from '@/components/ui/save-button';
import { Input, Textarea } from '@/components/ui/field';
import { PageHeader, Skeleton } from '@/components/ui/primitives';
import { ModelPicker } from '@/components/settings/ai-models/model-picker';

const PROVIDER_OPTIONS = [
  { value: 'TELEGRAM', label: 'Telegram' },
  { value: 'SLACK', label: 'Slack' },
  { value: 'WHATSAPP_META', label: 'WhatsApp' },
  { value: 'EMAIL_SMTP', label: 'Email (SMTP)' },
  { value: 'EMAIL_RESEND', label: 'Email (Resend)' },
];

export function IntentAgentConfigView() {
  const { data: config, isPending } = useIntentAgentConfig();
  const update = useUpdateIntentAgentConfig();

  const [isEnabled, setIsEnabled] = useState(true);
  const [maxTurns, setMaxTurns] = useState(5);
  const [replyTimeoutMinutes, setReplyTimeoutMinutes] = useState(15);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [model, setModel] = useState('');
  const [aiProvider, setAiProvider] = useState('');
  const [handoverMessage, setHandoverMessage] = useState('');
  const [eligibleProviders, setEligibleProviders] = useState<string[]>([
    'TELEGRAM',
    'WHATSAPP_META',
  ]);

  // Sync the form with server data whenever it changes, same pattern as
  // ai-budget-view.tsx — adjusted during render so no stale draft is painted.
  const [lastSynced, setLastSynced] = useState<IntentAgentConfigDto | null>(null);
  if (config && config !== lastSynced) {
    setLastSynced(config);
    setIsEnabled(config.isEnabled);
    setMaxTurns(config.maxTurns);
    setReplyTimeoutMinutes(config.replyTimeoutMinutes);
    setSystemPrompt(config.systemPrompt ?? '');
    setModel(config.model ?? '');
    setAiProvider(config.provider ?? '');
    setHandoverMessage(config.handoverMessage ?? '');
    setEligibleProviders(config.eligibleProviders);
  }

  const toggleProvider = (value: string) => {
    setEligibleProviders((prev) =>
      prev.includes(value) ? prev.filter((p) => p !== value) : [...prev, value],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await update.mutateAsync({
      isEnabled,
      maxTurns,
      replyTimeoutMinutes,
      systemPrompt: systemPrompt.trim() || null,
      // Blank means "use the default model", which is what null encodes.
      model: model.trim() || null,
      provider: (aiProvider || null) as UpsertIntentAgentConfigPayload['provider'],
      handoverMessage: handoverMessage.trim() || null,
      eligibleProviders:
        eligibleProviders as UpsertIntentAgentConfigPayload['eligibleProviders'],
    });
  };

  const dirty =
    !config ||
    isEnabled !== config.isEnabled ||
    maxTurns !== config.maxTurns ||
    replyTimeoutMinutes !== config.replyTimeoutMinutes ||
    systemPrompt !== (config.systemPrompt ?? '') ||
    model !== (config.model ?? '') ||
    aiProvider !== (config.provider ?? '') ||
    handoverMessage !== (config.handoverMessage ?? '') ||
    [...eligibleProviders].sort().join() !== [...config.eligibleProviders].sort().join();

  if (isPending) {
    return (
      <div className="space-y-6">
        <PageHeader level={2}
          title="4. Customer messages"
          description="How the AI reads customer messages, and when it hands a conversation to a person."
        />
        <Skeleton className="h-64 w-full rounded-2xl" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader level={2}
        title="4. Customer messages"
        description="The AI reads every customer message and works out what they want. When it is not sure, it can ask the customer a question and wait for the answer. If it still cannot help, the conversation goes to a person in the Inbox."
      />

      <Can permission={PERMISSIONS.AI_MANAGE}>
        <form
          onSubmit={handleSubmit}
          className="space-y-4 rounded-2xl border border-border/40 bg-surface/85 p-5 shadow-xs"
        >
          <div className="flex items-center gap-2">
            <input
              id="intent-agent-enabled"
              type="checkbox"
              className="size-4 rounded border-border accent-brand"
              checked={isEnabled}
              onChange={(e) => setIsEnabled(e.target.checked)}
            />
            <label htmlFor="intent-agent-enabled" className="text-sm font-medium text-ink cursor-pointer">
              Let the AI ask customers questions. When this is off, the AI reads each message once and never replies with a question.
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="max-turns" className="block text-xs font-semibold text-ink">
                Questions before handing over to a person
              </label>
              <Input
                id="max-turns"
                type="number"
                min={1}
                max={10}
                value={maxTurns}
                onChange={(e) => setMaxTurns(parseInt(e.target.value, 10) || 1)}
                required
              />
            </div>

            <div>
              <label htmlFor="reply-timeout" className="block text-xs font-semibold text-ink">
                Minutes to wait for the customer&apos;s answer
              </label>
              <Input
                id="reply-timeout"
                type="number"
                min={1}
                max={1440}
                value={replyTimeoutMinutes}
                onChange={(e) => setReplyTimeoutMinutes(parseInt(e.target.value, 10) || 1)}
                required
              />
            </div>
          </div>

          <Textarea
            label="Instructions for the AI (optional)"
            hint="Leave blank to use the built-in instructions. Use this to describe your business or how to tell requests apart."
            placeholder="We make printed packaging. Treat any message with box sizes or quantities as a request for a quote."
            value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)}
          />

          <ModelPicker
            value={{ provider: aiProvider, model }}
            onChange={(choice) => {
              setAiProvider(choice.provider);
              setModel(choice.model);
            }}
            placeholder="Default model"
            hint="Leave blank to use the default model from Models above."
          />

          <Textarea
            label="Handover message"
            hint="Sent to the customer when the AI passes the conversation to a person. Leave blank to use the standard wording."
            placeholder={DEFAULT_HANDOVER_MESSAGE}
            value={handoverMessage}
            onChange={(e) => setHandoverMessage(e.target.value)}
          />

          <fieldset>
            <legend className="mb-2 text-xs font-semibold text-ink">Channels where the AI may ask questions</legend>
            <div className="grid grid-cols-2 gap-2">
              {PROVIDER_OPTIONS.map((provider) => (
                <label
                  key={provider.value}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-ink hover:bg-surface-muted"
                >
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--color-brand)]"
                    checked={eligibleProviders.includes(provider.value)}
                    onChange={() => toggleProvider(provider.value)}
                  />
                  {provider.label}
                </label>
              ))}
            </div>
          </fieldset>

          <div className="flex justify-end border-t border-border/25 pt-3">
            <SaveButton dirty={dirty} loading={update.isPending}>
              <MessageCircleQuestion className="size-4" />
              Save
            </SaveButton>
          </div>
        </form>
      </Can>
    </div>
  );
}
