'use client';

import { useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  BOUGHT_IN_CURRENCY,
  PERMISSIONS,
  RFQ_PRODUCT_KINDS,
  houseRulesSchema,
  priceBenchmarkSchema,
  quoteReplyTermsSchema,
  updateQuotingPlaybookSchema,
  type HouseRules,
  type PriceBenchmark,
  type QuoteReplyTerms,
  type QuotingPlaybook,
  type RfqProductKind,
  type UpdateQuotingPlaybookPayload,
} from '@saas/shared';
import {
  useBoughtInParts,
  useQuotingPlaybook,
  useUpdateQuotingPlaybook,
} from '@/hooks/use-catalog';
import { useCan } from '@/lib/session-context';
import { formatMoney } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { SaveButton, useChanged } from '@/components/ui/save-button';
import { Input, Select, Textarea } from '@/components/ui/field';
import { Alert, Badge, PageHeader } from '@/components/ui/primitives';

const SECTION = 'space-y-4 rounded-2xl border border-border bg-surface p-4 shadow-2xs';

/** Splits a typed list on commas and new lines, dropping blanks. */
export function splitList(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** The first message zod gives, with the field it is about. */
function firstIssue(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  const issue = error.issues[0];
  if (!issue) return 'Check the values';
  const where = issue.path.filter((p) => typeof p === 'string').join(' ');
  return where ? `${where}: ${issue.message}` : issue.message;
}

/**
 * Reads a playbook file: any of its sections, checked the same way the server
 * checks them. Part costs and past prices are dropped for someone who can't
 * see costs, since the server would refuse the whole save.
 */
export function parsePlaybookFile(
  text: string,
  canSeeCost: boolean,
): { ok: true; payload: UpdateQuotingPlaybookPayload; dropped: string[] } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'The file is not valid JSON.' };
  }
  const parsed = updateQuotingPlaybookSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const payload: UpdateQuotingPlaybookPayload = { ...parsed.data };
  const dropped: string[] = [];
  if (!canSeeCost) {
    if (payload.boughtInParts !== undefined) {
      delete payload.boughtInParts;
      dropped.push('bought-in parts');
    }
    if (payload.benchmarks !== undefined) {
      delete payload.benchmarks;
      dropped.push('past prices');
    }
  }
  if (Object.keys(payload).length === 0) {
    return { ok: false, error: 'The file has no playbook sections you can change.' };
  }
  return { ok: true, payload, dropped };
}

/**
 * The shop's own way of quoting: rules every quote is checked against, the
 * terms every reply carries, which inbox addresses are its own, prices it
 * quoted before the CRM, and the parts it buys in. The AI drafts quotes from
 * this, and the draft notes for whoever reviews them.
 */
export function QuotingPlaybookView() {
  const { playbook, isLoading, error } = useQuotingPlaybook();
  const save = useUpdateQuotingPlaybook();
  const canEdit = useCan({ permission: PERMISSIONS.CATALOG_MANAGE });
  const canSeeCost = useCan({ permission: PERMISSIONS.QUOTE_VIEW_COST });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Quoting playbook"
        description="The rules, terms and prices the AI uses when it drafts a quote, and the notes it leaves for whoever checks it."
        actions={
          playbook ? (
            <ImportExport
              playbook={playbook}
              canEdit={canEdit}
              canSeeCost={canSeeCost}
              saving={save.isPending}
              onImport={(payload) => save.mutate(payload)}
            />
          ) : undefined
        }
      />
      {error ? (
        <Alert>{error instanceof Error ? error.message : 'Could not load the playbook'}</Alert>
      ) : isLoading || !playbook ? (
        <p className="text-ink-muted">Loading…</p>
      ) : (
        <div className="max-w-3xl space-y-6">
          <HouseRulesSection
            key={`rules-${JSON.stringify(playbook.houseRules)}`}
            value={playbook.houseRules}
            canEdit={canEdit}
            saving={save.isPending}
            onSave={(houseRules) => save.mutate({ houseRules })}
          />
          <ReplyTermsSection
            key={`terms-${JSON.stringify(playbook.replyTerms)}`}
            value={playbook.replyTerms}
            canEdit={canEdit}
            saving={save.isPending}
            onSave={(replyTerms) => save.mutate({ replyTerms })}
          />
          <EnquiriesSection
            key={`enq-${JSON.stringify(playbook.enquiries)}`}
            value={playbook.enquiries}
            canEdit={canEdit}
            saving={save.isPending}
            onSave={(enquiries) => save.mutate({ enquiries })}
          />
          {canSeeCost ? (
            <>
              <BenchmarksSection
                value={playbook.benchmarks}
                canEdit={canEdit}
                saving={save.isPending}
                onSave={(benchmarks) => save.mutate({ benchmarks })}
              />
              <BoughtInSection
                playbook={playbook}
                canEdit={canEdit}
                saving={save.isPending}
                onSave={(boughtInParts) => save.mutate({ boughtInParts })}
              />
            </>
          ) : (
            <p className="text-sm text-ink-muted">
              Past prices and bought-in part costs are hidden because you can&apos;t see costs.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function SaveRow({
  canEdit,
  saving,
  dirty,
  error,
}: {
  canEdit: boolean;
  saving: boolean;
  dirty: boolean;
  error?: string;
}) {
  if (!canEdit) return null;
  return (
    <div className="flex items-center gap-3">
      <SaveButton dirty={dirty} loading={saving}>
        Save
      </SaveButton>
      {error && <p className="text-sm text-danger">{error}</p>}
    </div>
  );
}

function Check({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2 text-sm text-ink">
      <input
        type="checkbox"
        className="mt-0.5"
        disabled={disabled}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        {label}
        <span className="block text-xs text-ink-muted">{hint}</span>
      </span>
    </label>
  );
}

function HouseRulesSection({
  value,
  canEdit,
  saving,
  onSave,
}: {
  value: HouseRules;
  canEdit: boolean;
  saving: boolean;
  onSave: (rules: HouseRules) => void;
}) {
  const [mailer, setMailer] = useState(value.noStandaloneMailer);
  const [plastics, setPlastics] = useState(value.flagPlastics);
  const [core, setCore] = useState(value.coreMaterials.join(', '));
  const [wording, setWording] = useState({
    mailer: value.wording.mailer ?? '',
    plastics: value.wording.plastics ?? '',
    core: value.wording.core ?? '',
  });
  const [error, setError] = useState<string>();
  const dirty = useChanged([mailer, plastics, core, wording]);
  const orNull = (text: string) => (text.trim() ? text.trim() : null);

  return (
    <form
      className={SECTION}
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = houseRulesSchema.safeParse({
          noStandaloneMailer: mailer,
          flagPlastics: plastics,
          coreMaterials: splitList(core),
          wording: {
            mailer: orNull(wording.mailer),
            plastics: orNull(wording.plastics),
            core: orNull(wording.core),
          },
        });
        if (!parsed.success) return setError(firstIssue(parsed.error));
        setError(undefined);
        onSave(parsed.data);
      }}
    >
      <SectionTitle
        title="House rules"
        hint="Checked on every drafted quote. A broken rule shows on the quote for the team to see."
      />
      <Check
        label="Don't quote a mailer box on its own"
        hint="Flags a request that is only a mailer box, so someone decides before it goes out."
        checked={mailer}
        disabled={!canEdit}
        onChange={setMailer}
      />
      <Check
        label="Flag plastic parts"
        hint="Flags lines with plastic materials or parts. PU leather does not count as plastic."
        checked={plastics}
        disabled={!canEdit}
        onChange={setPlastics}
      />
      <Input
        label="Materials you focus on"
        hint="Separated by commas, such as PU leather, rigid board. Jobs in these are noted as core work."
        disabled={!canEdit}
        value={core}
        onChange={(e) => setCore(e.target.value)}
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Input
          label="Mailer rule note"
          hint="Leave empty for the standard wording."
          disabled={!canEdit}
          value={wording.mailer}
          onChange={(e) => setWording((w) => ({ ...w, mailer: e.target.value }))}
        />
        <Input
          label="Plastics note"
          hint="Leave empty for the standard wording."
          disabled={!canEdit}
          value={wording.plastics}
          onChange={(e) => setWording((w) => ({ ...w, plastics: e.target.value }))}
        />
        <Input
          label="Core materials note"
          hint="Leave empty for the standard wording."
          disabled={!canEdit}
          value={wording.core}
          onChange={(e) => setWording((w) => ({ ...w, core: e.target.value }))}
        />
      </div>
      <SaveRow canEdit={canEdit} saving={saving} dirty={dirty} error={error} />
    </form>
  );
}

const TERM_FIELDS: { key: Exclude<keyof QuoteReplyTerms, 'validityDays'>; label: string; hint: string }[] = [
  { key: 'sampleLeadTime', label: 'Sample lead time', hint: 'Such as 7 to 10 working days.' },
  { key: 'productionLeadTime', label: 'Production lead time', hint: 'From sample approval.' },
  { key: 'payment', label: 'Payment terms', hint: 'Such as 50% advance, 50% before delivery.' },
  { key: 'taxNote', label: 'Tax note', hint: 'Such as prices exclude 5% VAT.' },
  { key: 'deliveryNote', label: 'Delivery note', hint: 'Such as delivery within Dubai included.' },
];

function ReplyTermsSection({
  value,
  canEdit,
  saving,
  onSave,
}: {
  value: QuoteReplyTerms;
  canEdit: boolean;
  saving: boolean;
  onSave: (terms: QuoteReplyTerms) => void;
}) {
  const [terms, setTerms] = useState({ ...value, validityDays: String(value.validityDays) });
  const [error, setError] = useState<string>();
  const dirty = useChanged(terms);

  return (
    <form
      className={SECTION}
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = quoteReplyTermsSchema.safeParse({
          ...terms,
          validityDays: Number(terms.validityDays),
        });
        if (!parsed.success) return setError(firstIssue(parsed.error));
        setError(undefined);
        onSave(parsed.data);
      }}
    >
      <SectionTitle
        title="Reply terms"
        hint="Every drafted quote and customer reply carries these, so the terms are the same each time."
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {TERM_FIELDS.map((field) => (
          <Input
            key={field.key}
            label={field.label}
            hint={field.hint}
            disabled={!canEdit}
            value={terms[field.key]}
            onChange={(e) => setTerms((t) => ({ ...t, [field.key]: e.target.value }))}
          />
        ))}
        <Input
          label="Quote valid for (days)"
          type="number"
          min={1}
          max={365}
          disabled={!canEdit}
          value={terms.validityDays}
          onChange={(e) => setTerms((t) => ({ ...t, validityDays: e.target.value }))}
        />
      </div>
      <SaveRow canEdit={canEdit} saving={saving} dirty={dirty} error={error} />
    </form>
  );
}

function EnquiriesSection({
  value,
  canEdit,
  saving,
  onSave,
}: {
  value: QuotingPlaybook['enquiries'];
  canEdit: boolean;
  saving: boolean;
  onSave: (enquiries: QuotingPlaybook['enquiries']) => void;
}) {
  const [addresses, setAddresses] = useState(value.ownAddresses.join('\n'));
  const [sla, setSla] = useState(String(value.slaDays));
  const [autoDraft, setAutoDraft] = useState(value.autoDraft ?? true);
  const [error, setError] = useState<string>();
  const dirty = useChanged([addresses, sla, autoDraft]);

  return (
    <form
      className={SECTION}
      onSubmit={(event) => {
        event.preventDefault();
        const slaDays = Number(sla);
        const ownAddresses = splitList(addresses).map((a) => a.toLowerCase());
        if (!Number.isInteger(slaDays) || slaDays < 0 || slaDays > 60) {
          return setError('Reply target: a whole number of days from 0 to 60');
        }
        if (ownAddresses.length > 20) return setError('At most 20 addresses or domains');
        const bad = ownAddresses.find(
          (a) => !/^(@?[a-z0-9.-]+\.[a-z]{2,}|[^\s@]+@[a-z0-9.-]+\.[a-z]{2,})$/.test(a),
        );
        if (bad) return setError(`"${bad}" is not an email address or a domain`);
        setError(undefined);
        onSave({ ownAddresses, slaDays, autoDraft });
      }}
    >
      <SectionTitle
        title="RFQ follow-ups"
        hint="Used to tell your own replies from customer mail, and when an unanswered request counts as overdue."
      />
      <Textarea
        label="Your own addresses or domains"
        hint="One per line, such as sales@example.com or example.com. Connected mailboxes are counted already."
        rows={3}
        disabled={!canEdit}
        value={addresses}
        onChange={(e) => setAddresses(e.target.value)}
      />
      <Input
        label="Reply within (days)"
        type="number"
        min={0}
        max={60}
        containerClassName="max-w-xs"
        disabled={!canEdit}
        value={sla}
        onChange={(e) => setSla(e.target.value)}
      />
      <label className="flex items-start gap-2 text-sm text-ink">
        <input
          type="checkbox"
          className="mt-0.5"
          disabled={!canEdit}
          checked={autoDraft}
          onChange={(e) => setAutoDraft(e.target.checked)}
        />
        <span>
          Draft a quote from each new RFQ email
          <span className="block text-xs text-ink-subtle">
            The AI reads the email and any PDF or photo with it, prices what it can, and leaves the questions for you.
            The draft waits for you to check it; nothing is sent to the customer.
          </span>
        </span>
      </label>
      <SaveRow canEdit={canEdit} saving={saving} dirty={dirty} error={error} />
    </form>
  );
}

const KIND_LABEL = (kind: RfqProductKind) => kind.replace(/[_-]/g, ' ');

function BenchmarksSection({
  value,
  canEdit,
  saving,
  onSave,
}: {
  value: PriceBenchmark[];
  canEdit: boolean;
  saving: boolean;
  onSave: (benchmarks: PriceBenchmark[]) => void;
}) {
  const [adding, setAdding] = useState(false);
  const sorted = [...value].sort((a, b) => b.date.localeCompare(a.date));

  return (
    <section className={SECTION}>
      <SectionTitle
        title="Past prices"
        hint="Prices quoted before the CRM. A new quote that comes out lower than one of these gets a warning. Quotes approved in the CRM are checked too, without being listed here."
      />
      {sorted.length === 0 ? (
        <p className="text-sm text-ink-muted">No past prices yet.</p>
      ) : (
        <ul className="divide-y divide-border/60">
          {sorted.map((b) => (
            <li key={b.id} className="flex items-start justify-between gap-3 py-2 text-sm">
              <div>
                <p className="font-medium text-ink">
                  {b.label}
                  {!b.comparable && (
                    <Badge className="ml-2" tone="neutral">
                      One-off, not compared
                    </Badge>
                  )}
                </p>
                <p className="text-xs text-ink-muted">
                  {KIND_LABEL(b.kind)} · {b.date}
                  {b.customer ? ` · ${b.customer}` : ''} ·{' '}
                  {b.points
                    .map((p) => `${p.quantity.toLocaleString()} at ${formatMoney(p.unitPrice, b.currency)}`)
                    .join(', ')}
                </p>
              </div>
              {canEdit && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={saving}
                  onClick={() => onSave(value.filter((x) => x.id !== b.id))}
                >
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit &&
        (adding ? (
          <AddBenchmarkForm
            saving={saving}
            onCancel={() => setAdding(false)}
            onAdd={(benchmark) => {
              onSave([...value, benchmark]);
              setAdding(false);
            }}
          />
        ) : (
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            Add a past price
          </Button>
        ))}
    </section>
  );
}

function AddBenchmarkForm({
  saving,
  onAdd,
  onCancel,
}: {
  saving: boolean;
  onAdd: (benchmark: PriceBenchmark) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState({
    label: '',
    kind: RFQ_PRODUCT_KINDS[0] as RfqProductKind,
    customer: '',
    date: new Date().toISOString().slice(0, 7),
    currency: 'AED',
    quantity: '',
    unitPrice: '',
    comparable: true,
  });
  const [error, setError] = useState<string>();
  const set = <K extends keyof typeof form>(key: K, v: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: v }));

  const submit = () => {
    const parsed = priceBenchmarkSchema.safeParse({
      id: `bm-${Date.now().toString(36)}`,
      label: form.label,
      kind: form.kind,
      customer: form.customer.trim() || null,
      date: form.date,
      currency: form.currency.trim().toUpperCase(),
      points: [{ quantity: Number(form.quantity), unitPrice: Number(form.unitPrice) }],
      comparable: form.comparable,
      source: 'Added in settings',
    });
    if (!parsed.success) return setError(firstIssue(parsed.error));
    setError(undefined);
    onAdd(parsed.data);
  };

  return (
    <div className="space-y-3 rounded-xl border border-border/60 p-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Input label="What was quoted" value={form.label} onChange={(e) => set('label', e.target.value)} />
        <Select
          label="Kind"
          value={form.kind}
          onChange={(e) => set('kind', e.target.value as RfqProductKind)}
          options={RFQ_PRODUCT_KINDS.map((kind) => ({ value: kind, label: KIND_LABEL(kind) }))}
        />
        <Input
          label="Customer (optional)"
          value={form.customer}
          onChange={(e) => set('customer', e.target.value)}
        />
        <Input
          label="Month"
          type="month"
          value={form.date}
          onChange={(e) => set('date', e.target.value)}
        />
        <Input
          label="Quantity"
          type="number"
          min={1}
          value={form.quantity}
          onChange={(e) => set('quantity', e.target.value)}
        />
        <Input
          label={`Unit price (${form.currency})`}
          type="number"
          min={0}
          step="0.01"
          value={form.unitPrice}
          onChange={(e) => set('unitPrice', e.target.value)}
        />
      </div>
      <Check
        label="Compare new quotes against it"
        hint="Untick for a one-off piece whose price would make normal prices look low."
        checked={form.comparable}
        disabled={false}
        onChange={(v) => set('comparable', v)}
      />
      <div className="flex items-center gap-2">
        <Button size="sm" loading={saving} onClick={submit}>
          Add
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        {error && <p className="text-sm text-danger">{error}</p>}
      </div>
    </div>
  );
}

function BoughtInSection({
  playbook,
  canEdit,
  saving,
  onSave,
}: {
  playbook: QuotingPlaybook;
  canEdit: boolean;
  saving: boolean;
  onSave: (parts: QuotingPlaybook['boughtInParts']) => void;
}) {
  const [quantityText, setQuantityText] = useState('100');
  const quantity = Math.max(0, Math.floor(Number(quantityText) || 0));
  const priced = useBoughtInParts(quantity, true);
  const byKey = new Map((priced.data ?? []).map((p) => [p.key, p]));
  const parts = playbook.boughtInParts;

  return (
    <section className={SECTION}>
      <SectionTitle
        title="Bought-in parts"
        hint="Parts you buy and fit, such as screens, ribbon and closures. Drafted quotes list them for the reviewer; they are not added to the line price. Replace estimates with supplier prices by importing a file."
      />
      <Input
        label="Price at quantity"
        type="number"
        min={1}
        containerClassName="max-w-xs"
        value={quantityText}
        onChange={(e) => setQuantityText(e.target.value)}
      />
      {parts.length === 0 ? (
        <p className="text-sm text-ink-muted">No bought-in parts yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-ink-muted">
              <tr>
                <th className="py-1 pr-3 font-medium">Part</th>
                <th className="py-1 pr-3 font-medium">Each, setup included</th>
                <th className="py-1 pr-3 font-medium">Setup</th>
                <th className="py-1 font-medium" />
              </tr>
            </thead>
            <tbody>
              {parts.map((part) => {
                const price = byKey.get(part.key);
                return (
                  <tr key={part.key} className="border-t border-border/60">
                    <td className="py-2 pr-3">
                      <span className="text-ink">{part.name}</span>
                      <span className="ml-2 inline-flex gap-1">
                        {part.estimate && <Badge tone="warning">Estimate</Badge>}
                        {part.plastic && <Badge tone="info">Plastic</Badge>}
                      </span>
                      <span className="block text-xs text-ink-muted">
                        Per {part.unit} · {part.source}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-ink">
                      {price ? formatMoney(price.unitCostWithSetup, BOUGHT_IN_CURRENCY) : '…'}
                    </td>
                    <td className="py-2 pr-3 text-ink-muted">
                      {part.setupCost > 0 ? formatMoney(part.setupCost, BOUGHT_IN_CURRENCY) : 'None'}
                    </td>
                    <td className="py-2 text-right">
                      {canEdit && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={saving}
                          onClick={() => onSave(parts.filter((p) => p.key !== part.key))}
                        >
                          Remove
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ImportExport({
  playbook,
  canEdit,
  canSeeCost,
  saving,
  onImport,
}: {
  playbook: QuotingPlaybook;
  canEdit: boolean;
  canSeeCost: boolean;
  saving: boolean;
  onImport: (payload: UpdateQuotingPlaybookPayload) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);

  const download = () => {
    const blob = new Blob([JSON.stringify(playbook, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'quoting-playbook.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 1_000_000) return toast.error('The file is over 1 MB.');
    const result = parsePlaybookFile(await file.text(), canSeeCost);
    if (!result.ok) return toast.error(result.error);
    const sections = Object.keys(result.payload).length;
    const ok = window.confirm(
      `Replace ${sections} ${sections === 1 ? 'section' : 'sections'} of the playbook with the file's?` +
        (result.dropped.length ? ` The ${result.dropped.join(' and ')} in it are left out.` : ''),
    );
    if (ok) onImport(result.payload);
  };

  return (
    <>
      <Button variant="outline" size="sm" onClick={download}>
        Download file
      </Button>
      {canEdit && (
        <>
          <Button
            variant="outline"
            size="sm"
            loading={saving}
            onClick={() => fileRef.current?.click()}
          >
            Import file
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => void onFile(e)}
          />
        </>
      )}
    </>
  );
}

function SectionTitle({ title, hint }: { title: string; hint: ReactNode }) {
  return (
    <div>
      <h2 className="text-base font-semibold text-ink">{title}</h2>
      <p className="mt-0.5 text-xs text-ink-muted">{hint}</p>
    </div>
  );
}
