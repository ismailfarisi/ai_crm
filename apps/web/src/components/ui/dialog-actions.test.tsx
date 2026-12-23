import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FinanceNav } from '@/components/finance/finance-nav';
import { Dialog, DialogActions } from './dialog';
import { SaveButton } from './save-button';

vi.mock('next/navigation', () => ({ usePathname: () => '/finance/tax' }));

const SRC = join(process.cwd(), 'src');
const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((path) => path.endsWith('.tsx') && !/\.(test|spec)\.tsx$/.test(path))
  .map((path) => ({ path: path.replaceAll('\\', '/'), code: readFileSync(join(SRC, path), 'utf8') }))
  .filter(({ code }) => /<Dialog\b/.test(code));

describe('dialog buttons', () => {
  it('keeps the buttons of a long form in view while it scrolls', () => {
    render(
      <Dialog open onClose={vi.fn()} title="Add employee">
        <form>
          <DialogActions>
            <button type="submit">Add</button>
          </DialogActions>
        </form>
      </Dialog>,
    );
    expect(screen.getByText('Add').parentElement).toHaveClass('sticky', '-bottom-5', '-mb-5');
  });

  it('pins the Cancel row of every dialog, in the footer or in DialogActions', () => {
    const loose = sources
      .filter(({ code }) => /<div className="[^"]*justify-(?:end|between)[^"]*">\s*<Button\b(?:(?!<\/Button>)[\s\S])*>\s*Cancel\s*<\/Button>/.test(code))
      .map(({ path }) => path);
    expect(loose).toEqual([]);
    // A dialog with a `footer` has its row already.
    expect(sources.filter(({ code }) => /footer=\{\s*<DialogActions/.test(code))).toEqual([]);
  });

  it('draws the way out of a dialog the same everywhere', () => {
    const odd = sources.flatMap(({ path, code }) =>
      [...code.matchAll(/<Button\b((?:(?!<\/Button>)[\s\S])*)>\s*(Cancel|Close|Not yet|Not now|Keep [a-z]+)\s*<\/Button>/g)]
        // Buttons that cancel the record itself are actions, not a way out.
        .filter(([, props]) => !/setCancelling\(true\)|action: 'cancel'|size="sm" onClick=\{onCancel\}/.test(props))
        .filter(([, props]) => !props.includes('variant="outline"'))
        .map(([, , label]) => `${path}: ${label}`),
    );
    expect(odd).toEqual([]);
  });
});

describe('SaveButton', () => {
  it('turns amber only when there is something to save', () => {
    const { rerender } = render(<SaveButton dirty={false}>Save</SaveButton>);
    expect(screen.getByRole('button')).not.toHaveClass('bg-brand');
    expect(screen.getByRole('button')).toBeEnabled();
    rerender(<SaveButton dirty>Save</SaveButton>);
    expect(screen.getByRole('button')).toHaveClass('bg-brand');
    expect(screen.getByRole('button')).toHaveAttribute('type', 'submit');
  });
});

describe('FinanceNav', () => {
  it('runs its groups together on a phone, with every page still in view', () => {
    render(<FinanceNav />);
    expect(screen.getAllByRole('link')).toHaveLength(10);
    expect(screen.getByRole('link', { name: 'Tax' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('group', { name: 'Books' })).toHaveClass('contents', 'sm:flex');
    expect(screen.getByText('Books')).toHaveClass('hidden', 'sm:inline');
  });
});
