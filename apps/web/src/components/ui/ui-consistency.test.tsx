import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ColumnDef } from '@tanstack/react-table';
import { AccountBalanceGrid } from '@/components/finance/dashboard/account-balance-grid';
import { MessagesSwitcher } from '@/components/layout/messages-switcher';
import { ViewToolbar } from '@/components/views/view-toolbar';
import { Button } from './button';
import { DataTable } from './data-table';
import { DataTableColumnHeader } from './data-table/data-table-column-header';
import { Select } from './field';
import { PageHeader } from './primitives';

vi.mock('next/navigation', () => ({ usePathname: () => '/inbox' }));
vi.mock('@/lib/session-context', () => ({ useSession: () => ({ can: () => true }) }));

interface Row {
  name: string;
}
const columns: ColumnDef<Row>[] = [
  { accessorKey: 'name', header: ({ column }) => <DataTableColumnHeader column={column} title="Name" /> },
];

describe('shared controls', () => {
  it('shows an arrow on a dropdown, so it does not pass for a text box', () => {
    const { container } = render(<Select aria-label="Status" options={[{ value: 'a', label: 'A' }]} />);
    expect(container.querySelector('svg')).toBeInTheDocument();
  });

  it('gives small buttons a thumb-sized height on phones and never wraps a label', () => {
    render(<Button size="sm">Record payment</Button>);
    expect(screen.getByRole('button')).toHaveClass('h-10', 'sm:h-8', 'whitespace-nowrap');
  });

  it('uses a second-level heading for a section of a page', () => {
    render(<PageHeader level={2} title="Spending limit" />);
    expect(screen.getByRole('heading', { level: 2, name: 'Spending limit' })).toBeInTheDocument();
  });
});

describe('tables', () => {
  it('names every toolbar control and says which view is on', () => {
    render(<DataTable columns={columns} data={[{ name: 'Board' }]} searchPlaceholder="Search material…" defaultViewMode="table" />);
    expect(screen.getByRole('textbox', { name: 'Search material…' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Rows per page' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Table view' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Card view' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('shows that a column can be sorted without hovering', () => {
    render(<DataTable columns={columns} data={[{ name: 'Board' }]} defaultViewMode="table" />);
    const icon = screen.getByRole('button', { name: 'Name' }).querySelector('svg');
    expect(icon).not.toHaveClass('opacity-0');
  });

  it('names the view buttons when their text is hidden on a phone', () => {
    render(<ViewToolbar viewType="table" onViewTypeChange={vi.fn()} search="" onSearchChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Table' })).toHaveAttribute('aria-label', 'Table');
    expect(screen.getByRole('button', { name: 'Pipeline' })).toHaveAttribute('aria-label', 'Pipeline');
    expect(screen.getByRole('textbox', { name: 'Search' })).toBeInTheDocument();
  });
});

describe('pages', () => {
  it('gives the message pages a heading', () => {
    render(<MessagesSwitcher />);
    expect(screen.getByRole('heading', { level: 1, name: 'Inbox' })).toBeInTheDocument();
  });

  it('leaves the add and transfer buttons to the page header when asked', () => {
    render(<AccountBalanceGrid accounts={[]} onTransfer={vi.fn()} onNewAccount={vi.fn()} showActions={false} />);
    expect(screen.queryByTestId('transfer-funds-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('new-account-btn')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create First Account' })).toBeInTheDocument();
  });
});
