'use client';

import { useMemo, useState } from 'react';
import { Plus, Search, X } from 'lucide-react';
import type { CustomerDto } from '@saas/shared';
import { useCustomerSearch } from '@/hooks/use-customers';
import { CustomerFormDialog } from '@/components/customers/customer-form-dialog';
import { cn } from '@/lib/utils';

interface QuoteCustomerPickerProps {
  /** For the label's `htmlFor`. */
  inputId: string;
  customerId?: string | null;
  /** The name on the quote: shown for a linked customer, whichever page of customers it is on. */
  customerName?: string;
  onSelect: (customer: CustomerDto | null) => void;
  /** Offers to add a customer from here, so a new one does not mean leaving the quote. */
  canCreate?: boolean;
}

const fieldClass =
  'w-full h-10 rounded-xl border border-border-control bg-surface-muted/40 px-3 text-sm text-ink placeholder:text-ink-subtle focus:bg-surface focus:border-brand-ring focus:ring-1 focus:ring-brand-ring focus:outline-hidden transition-colors';

/**
 * Picks the quote's customer by searching for it.
 *
 * It used to be a select filled once with the first hundred customers, so a
 * customer past the hundredth could not be chosen, and a quote already linked
 * to one showed "Choose a customer". The search runs in the API, and a linked
 * customer is shown from the quote's own name rather than looked up in a list.
 */
export function QuoteCustomerPicker({
  inputId,
  customerId,
  customerName,
  onSelect,
  canCreate = false,
}: QuoteCustomerPickerProps) {
  const [changing, setChanging] = useState(false);
  const [search, setSearch] = useState('');
  const [focused, setFocused] = useState(false);
  const searching = !customerId || changing;
  const showResults = searching && (focused || search.trim() !== '');

  const { data, isPending } = useCustomerSearch(search, { enabled: showResults });
  const customers = data?.items ?? [];
  const [activeIndex, setActiveIndex] = useState(-1);
  const active = customers[activeIndex];
  const optionId = (index: number) => `${inputId}-option-${index}`;

  // The name being added, held steady while the form is open.
  const [adding, setAdding] = useState<string | null>(null);
  const newCustomer = useMemo(() => ({ companyName: adding ?? '' }), [adding]);

  const choose = (customer: CustomerDto | null) => {
    onSelect(customer);
    setChanging(false);
    setSearch('');
    setFocused(false);
    setActiveIndex(-1);
  };

  if (!searching) {
    return (
      <div className="flex h-10 items-center justify-between gap-2 rounded-xl border border-border-control bg-surface-muted/40 px-3">
        <span id={inputId} className="min-w-0 truncate text-sm font-medium text-ink">
          {customerName || 'Linked customer'}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setChanging(true)}
            className="rounded-md px-1.5 py-0.5 text-xs font-medium text-ink-muted hover:bg-surface hover:text-ink"
          >
            Change
          </button>
          <button
            type="button"
            aria-label="Remove the customer"
            onClick={() => choose(null)}
            className="rounded-md p-0.5 text-ink-subtle hover:bg-surface hover:text-ink"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </span>
      </div>
    );
  }

  return (
    <div className="relative">
      <Search
        className="pointer-events-none absolute left-3 top-3 size-4 text-ink-subtle"
        aria-hidden
      />
      <input
        id={inputId}
        type="search"
        role="combobox"
        aria-expanded={showResults}
        aria-controls={`${inputId}-results`}
        aria-autocomplete="list"
        aria-activedescendant={showResults && active ? optionId(activeIndex) : undefined}
        autoComplete="off"
        placeholder="Search customers"
        value={search}
        autoFocus={changing}
        onChange={(e) => {
          setSearch(e.target.value);
          setActiveIndex(-1);
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          if (changing && search.trim() === '') setChanging(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setSearch('');
            setChanging(false);
            setActiveIndex(-1);
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (customers.length === 0) return;
            e.preventDefault();
            const step = e.key === 'ArrowDown' ? 1 : -1;
            setActiveIndex((i) => Math.min(Math.max(i + step, 0), customers.length - 1));
          } else if (e.key === 'Enter' && active) {
            e.preventDefault();
            choose(active);
          }
        }}
        className={`${fieldClass} pl-9`}
      />
      {showResults && (
        <div
          id={`${inputId}-results`}
          role="listbox"
          aria-label="Customers"
          className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-border/60 bg-surface p-1 shadow-lg"
        >
          {customers.map((customer, index) => (
            <button
              key={customer.id}
              id={optionId(index)}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={index === activeIndex}
              // Before the input's blur closes the list under the pointer.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(customer)}
              className={cn(
                'block w-full rounded-lg px-2.5 py-1.5 text-left text-sm text-ink hover:bg-surface-muted',
                index === activeIndex && 'bg-surface-muted',
              )}
            >
              <span className="block truncate">{customer.companyName}</span>
              {(customer.contactName || customer.email) && (
                <span className="block truncate text-xs text-ink-muted">
                  {[customer.contactName, customer.email].filter(Boolean).join(' · ')}
                </span>
              )}
            </button>
          ))}
          {!isPending && customers.length === 0 && (
            <p className="px-2.5 py-1.5 text-xs text-ink-muted">
              {search.trim() ? 'No customer matches that.' : 'No customers yet.'}
            </p>
          )}
          {canCreate && !isPending && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setAdding(search.trim())}
              className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-sm font-medium text-ink hover:bg-surface-muted"
            >
              <Plus className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{search.trim() ? `Add "${search.trim()}" as a new customer` : 'Add a new customer'}</span>
            </button>
          )}
        </div>
      )}
      {adding !== null && (
        <CustomerFormDialog open defaults={newCustomer} onClose={() => setAdding(null)} onSaved={choose} />
      )}
    </div>
  );
}
