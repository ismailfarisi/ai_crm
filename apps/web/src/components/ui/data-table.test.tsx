import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DataTable } from './data-table';
import { ColumnDef } from '@tanstack/react-table';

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
});
