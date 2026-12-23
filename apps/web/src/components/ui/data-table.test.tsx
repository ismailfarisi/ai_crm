import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DataTable } from './data-table';
import { DataTableColumnHeader } from './data-table/data-table-column-header';
import { ColumnDef } from '@tanstack/react-table';

const exportMocks = vi.hoisted(() => ({ exportToCSV: vi.fn(), exportToJSON: vi.fn() }));
vi.mock('./data-table/data-table-export', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./data-table/data-table-export')>()),
  ...exportMocks,
}));

interface User {
  id: string;
  name: string;
  email: string;
}

const columns: ColumnDef<User, any>[] = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'email', header: 'Email' },
];

const data: User[] = [
  { id: '1', name: 'Alice Smith', email: 'alice@example.com' },
  { id: '2', name: 'Bob Jones', email: 'bob@example.com' },
];

describe('DataTable', () => {
  it('renders table headers and data correctly in table view', () => {
    render(<DataTable columns={columns} data={data} defaultViewMode="table" />);
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    expect(screen.getByText('bob@example.com')).toBeInTheDocument();
  });

  it('renders custom empty state when data is empty', () => {
    render(<DataTable columns={columns} data={[]} emptyTitle="No users found" />);
    expect(screen.getByText('No users found')).toBeInTheDocument();
  });

  /*
   * Lists the API pages used to load the first hundred rows and page and
   * search those in the browser, so row 101 onwards was out of reach.
   */
  describe('paged by the API', () => {
    const serverPagination = (over = {}) => ({
      page: 2,
      pageSize: 25,
      total: 240,
      onPageChange: vi.fn(),
      onPageSizeChange: vi.fn(),
      ...over,
    });

    it("shows the API's total and the page it is on", () => {
      render(
        <DataTable columns={columns} data={data} defaultViewMode="table" serverPagination={serverPagination()} />,
      );
      expect(screen.getByText('26-50 of 240')).toBeInTheDocument();
      expect(screen.getByText('Page 2 of 10')).toBeInTheDocument();
      // `data` is the page itself, not something to slice again.
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    it('asks for the next page and a new page size', () => {
      const paging = serverPagination();
      render(<DataTable columns={columns} data={data} defaultViewMode="table" serverPagination={paging} />);

      fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
      expect(paging.onPageChange).toHaveBeenCalledWith(3);

      fireEvent.change(screen.getByDisplayValue('25'), { target: { value: '50' } });
      expect(paging.onPageSizeChange).toHaveBeenCalledWith(50);
    });

    it('cannot go past the last page', () => {
      render(
        <DataTable
          columns={columns}
          data={data}
          defaultViewMode="table"
          serverPagination={serverPagination({ page: 10 })}
        />,
      );
      expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    });

    it('hands the search to the API instead of filtering the page', () => {
      const onChange = vi.fn();
      render(
        <DataTable
          columns={columns}
          data={data}
          defaultViewMode="table"
          serverSearch={{ value: 'zzz', onChange }}
          searchPlaceholder="Search people"
        />,
      );
      // 'zzz' matches nothing on this page, but the API already searched.
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();

      fireEvent.change(screen.getByPlaceholderText('Search people'), { target: { value: 'bob' } });
      expect(onChange).toHaveBeenCalledWith('bob');
    });
  });

  /*
   * Sorting and exporting a list the API pages covered only the rows on
   * screen: the sort reordered 25 rows, and the export wrote those 25.
   */
  describe('sorted and exported by the API', () => {
    const sortableColumns: ColumnDef<User, unknown>[] = [
      { accessorKey: 'name', header: ({ column }) => <DataTableColumnHeader column={column} title="Name" /> },
      { accessorKey: 'email', header: ({ column }) => <DataTableColumnHeader column={column} title="Email" /> },
    ];
    const paging = { page: 1, pageSize: 25, total: 240, onPageChange: vi.fn() };
    // Deliberately not in name order: the API decides the order.
    const page: User[] = [
      { id: '2', name: 'Zed Last', email: 'z@example.com' },
      { id: '1', name: 'Amy First', email: 'a@example.com' },
    ];

    beforeEach(() => {
      exportMocks.exportToCSV.mockClear();
      exportMocks.exportToJSON.mockClear();
    });

    it('lets only the columns the API sorts be sorted, and asks the API', () => {
      const onSortingChange = vi.fn();
      render(
        <DataTable
          columns={sortableColumns}
          data={page}
          defaultViewMode="table"
          serverPagination={paging}
          serverSorting={{ sorting: [], onSortingChange, sortableColumnIds: ['name'] }}
        />,
      );
      expect(screen.queryByRole('button', { name: /Email/ })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /Name/ }));
      expect(onSortingChange).toHaveBeenCalledWith([{ id: 'name', desc: false }]);
    });

    it('shows the rows in the order the API sent them, not re-sorted', () => {
      render(
        <DataTable
          columns={sortableColumns}
          data={page}
          defaultViewMode="table"
          serverPagination={paging}
          serverSorting={{ sorting: [{ id: 'name', desc: false }], onSortingChange: vi.fn(), sortableColumnIds: ['name'] }}
        />,
      );
      const cells = screen.getAllByRole('cell').map((c) => c.textContent);
      expect(cells.indexOf('Zed Last')).toBeLessThan(cells.indexOf('Amy First'));
    });

    it('sorts nothing on a paged list the API cannot sort', () => {
      render(
        <DataTable columns={sortableColumns} data={page} defaultViewMode="table" serverPagination={paging} />,
      );
      expect(screen.queryByRole('button', { name: /Name/ })).toBeNull();
    });

    it('exports every matching row, not just the page', async () => {
      const everything = Array.from({ length: 240 }, (_, i) => ({ id: `${i}`, name: `N${i}`, email: `${i}@x` }));
      const serverExport = vi.fn(async () => ({ rows: everything, total: 240, capped: false }));
      render(
        <DataTable
          columns={sortableColumns}
          data={page}
          defaultViewMode="table"
          serverPagination={paging}
          serverExport={serverExport}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /Export/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Export as CSV' }));

      await waitFor(() => expect(exportMocks.exportToCSV).toHaveBeenCalledWith(everything));
      expect(serverExport).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('says so when the export stopped at the cap', async () => {
      const serverExport = vi.fn(async () => ({ rows: page, total: 12_345, capped: true }));
      render(
        <DataTable
          columns={sortableColumns}
          data={page}
          defaultViewMode="table"
          serverPagination={paging}
          serverExport={serverExport}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /Export/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Export as JSON' }));

      await waitFor(() => expect(exportMocks.exportToJSON).toHaveBeenCalledWith(page));
      expect(screen.getByRole('status')).toHaveTextContent(/first 2 of 12,345 rows/);
    });

    it('says so when the export fails, and writes nothing', async () => {
      const serverExport = vi.fn(async () => {
        throw new Error('Network down');
      });
      render(
        <DataTable
          columns={sortableColumns}
          data={page}
          defaultViewMode="table"
          serverPagination={paging}
          serverExport={serverExport}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /Export/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Export as CSV' }));

      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Export failed: Network down'));
      expect(exportMocks.exportToCSV).not.toHaveBeenCalled();
    });
  });
});
